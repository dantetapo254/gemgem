import { useEffect, useRef, useState } from 'react';
import { Camera, RefreshCw, ShieldCheck } from 'lucide-react';
import type { AuthSessionUser } from '../../shared/types.ts';
import { verifyTraderFace } from '../lib/api.ts';

interface FaceVerifyStepProps {
  challengeToken: string;
  mode: 'enroll' | 'verify';
  displayName: string;
  onSuccess: (token: string, user: AuthSessionUser, needsBiometricEnroll?: boolean) => void;
  onCancel: () => void;
}

function captureDescriptorFromVideo(video: HTMLVideoElement): { vector: number[]; brightness: number; variance: number } | null {
  if (video.videoWidth < 64 || video.videoHeight < 64) return null;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Crop centered square portrait region (mirrored horizontally for natural UX)
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const crop = Math.min(vw, vh) * 0.72;
  const sx = (vw - crop) / 2;
  const sy = (vh - crop) / 2;

  ctx.translate(size, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, sx, sy, crop, crop, 0, 0, size, size);

  const img = ctx.getImageData(0, 0, size, size).data;
  const grid = 8;
  const cell = size / grid;
  const vector: number[] = [];
  let totalLuma = 0;

  for (let gy = 0; gy < grid; gy++) {
    for (let gx = 0; gx < grid; gx++) {
      let sum = 0;
      let count = 0;
      for (let y = gy * cell; y < (gy + 1) * cell; y++) {
        for (let x = gx * cell; x < (gx + 1) * cell; x++) {
          const i = (y * size + x) * 4;
          const luma = 0.299 * img[i] + 0.587 * img[i + 1] + 0.114 * img[i + 2];
          sum += luma / 255;
          count++;
        }
      }
      const avg = sum / count;
      vector.push(avg);
      totalLuma += avg;
    }
  }

  const mean = totalLuma / vector.length;
  const variance = vector.reduce((s, v) => s + (v - mean) * (v - mean), 0) / vector.length;
  return { vector, brightness: mean, variance };
}

function averageVectors(vectors: number[][]): number[] {
  const out = new Array<number>(64).fill(0);
  for (const vec of vectors) {
    for (let i = 0; i < 64; i++) out[i] += vec[i] / vectors.length;
  }
  return out;
}

export function FaceVerifyStep({
  challengeToken,
  mode,
  displayName,
  onSuccess,
  onCancel,
}: FaceVerifyStepProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>(
    mode === 'enroll'
      ? 'Center your face inside the oval to enroll your biometric profile (3 samples).'
      : 'Center your face inside the oval to verify your identity.',
  );
  const [progress, setProgress] = useState(0);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const startCamera = async () => {
      try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          setCameraError('Camera access is not supported in this browser.');
          return;
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 360 } },
          audio: false,
        });
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
        setCameraReady(true);
      } catch {
        setCameraError('Camera permission denied or no webcam found. Allow camera access to complete facial verification.');
      }
    };
    void startCamera();

    return () => {
      active = false;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, []);

  const handleCapture = async () => {
    const video = videoRef.current;
    if (!video || !cameraReady) return;
    setError(null);
    setVerifying(true);
    setProgress(10);

    try {
      // Optional Chromium FaceDetector check when available
      const FaceDetectorCtor = (window as unknown as {
        FaceDetector?: new (opts?: { fastMode?: boolean; maxDetectedFaces?: number }) => {
          detect: (el: HTMLVideoElement) => Promise<unknown[]>;
        };
      }).FaceDetector;
      if (FaceDetectorCtor) {
        try {
          const detector = new FaceDetectorCtor({ fastMode: true, maxDetectedFaces: 1 });
          const faces = await detector.detect(video);
          if (faces.length === 0) {
            setError('No face detected inside the frame. Move closer and face the camera directly.');
            setVerifying(false);
            setProgress(0);
            return;
          }
        } catch {
          // Proceed with descriptor quality checks if FaceDetector throws in sandboxed browser
        }
      }

      const samplesNeeded = mode === 'enroll' ? 3 : 1;
      const samples: number[][] = [];

      for (let i = 0; i < samplesNeeded; i++) {
        setStatusMessage(
          mode === 'enroll'
            ? `Capturing biometric sample ${i + 1} of ${samplesNeeded}...`
            : 'Scanning facial geometry...',
        );
        const snap = captureDescriptorFromVideo(video);
        if (!snap) {
          setError('Camera stream not ready yet. Please try again.');
          setVerifying(false);
          setProgress(0);
          return;
        }
        if (snap.brightness < 0.08 || snap.brightness > 0.96 || snap.variance < 0.0025) {
          setError('Image is too dark, washed out, or obstructed. Face a light source and try again.');
          setVerifying(false);
          setProgress(0);
          return;
        }
        samples.push(snap.vector);
        setProgress(Math.round(((i + 1) / samplesNeeded) * 80));
        if (i < samplesNeeded - 1) {
          await new Promise((resolve) => setTimeout(resolve, 420));
        }
      }

      const descriptor = samplesNeeded > 1 ? averageVectors(samples) : samples[0];
      setStatusMessage('Verifying against account template...');
      const res = await verifyTraderFace({ challengeToken, descriptor });
      setProgress(100);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      onSuccess(res.token, res.user, res.needsBiometricEnroll);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Facial verification failed.');
      setProgress(0);
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <div className="flex items-center gap-2 text-xs font-medium text-blue-600 dark:text-blue-400">
          <ShieldCheck className="w-4 h-4" />
          <span>Step 2 of 2 · {mode === 'enroll' ? 'Face Enrollment' : 'Facial Verification'}</span>
        </div>
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
          Welcome, {displayName}
        </h2>
        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
          {statusMessage}
        </p>
      </div>

      <div className="relative aspect-[4/3] w-full overflow-hidden rounded-xl bg-slate-950 border border-slate-300 dark:border-slate-700 flex items-center justify-center">
        {cameraError ? (
          <div className="p-6 text-center space-y-2 max-w-xs">
            <Camera className="w-7 h-7 text-amber-400 mx-auto" />
            <p className="text-xs text-slate-200 leading-relaxed">{cameraError}</p>
          </div>
        ) : (
          <>
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="w-full h-full object-cover scale-x-[-1]"
            />
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div
                className={`w-44 h-56 rounded-full border-2 transition-colors ${
                  verifying ? 'border-emerald-400' : 'border-white/70'
                }`}
              />
            </div>
            {!cameraReady && (
              <div className="absolute inset-0 bg-slate-950/75 flex items-center justify-center gap-2 text-xs text-slate-300">
                <RefreshCw className="w-4 h-4 animate-spin" />
                Starting camera...
              </div>
            )}
          </>
        )}
      </div>

      {progress > 0 && (
        <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
          <div
            className="h-full bg-blue-600 transition-all duration-300"
            style={{ width: `${progress}%` }}
          />
        </div>
      )}

      {error && (
        <p className="text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
          {error}
        </p>
      )}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={verifying}
          className="px-4 py-2.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
        >
          Back
        </button>
        <button
          type="button"
          onClick={() => void handleCapture()}
          disabled={!cameraReady || verifying || Boolean(cameraError)}
          className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-50"
        >
          {verifying ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Camera className="w-3.5 h-3.5" />}
          {verifying
            ? 'Verifying...'
            : mode === 'enroll'
              ? 'Enroll Face & Bind Device'
              : 'Verify Face & Enter Desk'}
        </button>
      </div>
    </div>
  );
}
