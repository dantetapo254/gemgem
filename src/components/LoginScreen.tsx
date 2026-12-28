import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Fingerprint, Lock, LogIn, RefreshCw } from 'lucide-react';
import type { AuthSessionUser } from '../../shared/types.ts';
import { signInWithGoogle } from '../firebase.ts';
import {
  claimAdminAccount,
  completeBiometricLogin,
  completeBiometricRegister,
  fetchAuthStatus,
  loginAdminGoogle,
  loginAdminPasscode,
  loginTraderCredentials,
  setAuthToken,
  startBiometricLogin,
  startBiometricRegister,
} from '../lib/api.ts';
import {
  createPlatformBiometricCredential,
  getPlatformBiometricAssertion,
  isPlatformBiometricAvailable,
} from '../lib/biometric.ts';
import { getDeviceLabel, getOrCreateDeviceId } from '../lib/device.ts';
import { FaceVerifyStep } from './FaceVerifyStep.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';

interface LoginScreenProps {
  onAuthenticated: (token: string, user: AuthSessionUser) => void;
}

export function LoginScreen({ onAuthenticated }: LoginScreenProps) {
  const [deviceId] = useState(() => getOrCreateDeviceId());
  const [deviceLabel] = useState(() => getDeviceLabel());

  const [needsClaim, setNeedsClaim] = useState(false);
  const [boundTraderId, setBoundTraderId] = useState<string | null>(null);
  const [boundDisplayName, setBoundDisplayName] = useState<string | null>(null);
  const [boundHasBiometric, setBoundHasBiometric] = useState(false);
  const [biometricSupported, setBiometricSupported] = useState(false);
  const [showPasswordForm, setShowPasswordForm] = useState(true);

  const [traderId, setTraderId] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [challenge, setChallenge] = useState<{
    token: string;
    mode: 'enroll' | 'verify';
    displayName: string;
  } | null>(null);

  const [biometricSetup, setBiometricSetup] = useState<{
    token: string;
    user: AuthSessionUser;
  } | null>(null);

  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);

  const cancelLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => cancelLongPress();
  }, []);

  useEffect(() => {
    void isPlatformBiometricAvailable().then(setBiometricSupported);
    void fetchAuthStatus(deviceId)
      .then((res) => {
        setNeedsClaim(res.needsFirstRunAdminClaim);
        if (res.deviceLock.bound && res.deviceLock.traderId) {
          setBoundTraderId(res.deviceLock.traderId);
          setBoundDisplayName(res.deviceLock.displayName ?? null);
          setTraderId(res.deviceLock.traderId);
          if (res.deviceLock.biometricEnrolled) {
            setBoundHasBiometric(true);
            setShowPasswordForm(false);
          }
        }
      })
      .catch(() => undefined);
  }, [deviceId]);

  const normalizedId = traderId.trim().toUpperCase();
  const isAdminFlow = normalizedId === '' || normalizedId === 'ADMIN';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (isAdminFlow) {
        if (needsClaim) {
          if (password.length < 8) {
            setError('Admin password must be at least 8 characters.');
            setBusy(false);
            return;
          }
          if (password !== confirmPassword) {
            setError('Passwords do not match.');
            setBusy(false);
            return;
          }
          const res = await claimAdminAccount(password);
          onAuthenticated(res.token, res.user);
        } else {
          const res = await loginAdminPasscode(password);
          onAuthenticated(res.token, res.user);
        }
        return;
      }

      const res = await loginTraderCredentials({
        traderId: normalizedId,
        password,
        deviceId,
        deviceLabel,
      });
      setChallenge({
        token: res.challengeToken,
        mode: res.faceMode,
        displayName: res.displayName,
      });
      setPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleBiometricSignIn = async () => {
    setError(null);
    setBusy(true);
    try {
      const opts = await startBiometricLogin({
        deviceId,
        ...(boundTraderId ? { traderId: boundTraderId } : {}),
      });
      const assertion = await getPlatformBiometricAssertion({
        challenge: opts.challenge,
        rpId: opts.rpId,
        credentialId: opts.credentialId,
      });
      const verified = await completeBiometricLogin({
        challenge: opts.challenge,
        credentialId: assertion.credentialId,
        authenticatorData: assertion.authenticatorData,
        clientDataJSON: assertion.clientDataJSON,
        signature: assertion.signature,
        deviceId,
      });
      onAuthenticated(verified.token, verified.user);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Biometric sign-in cancelled or failed. Try again or use your password.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleFaceSuccess = (token: string, user: AuthSessionUser, needsBiometricEnroll?: boolean) => {
    // Only prompt biometric enrollment right after Face ID when the account does not yet have a biometric passkey
    if (user.role === 'trader' && needsBiometricEnroll && biometricSupported) {
      setAuthToken(token);
      setChallenge(null);
      setBiometricSetup({ token, user });
      return;
    }
    onAuthenticated(token, user);
  };

  const handleEnrollBiometric = async () => {
    if (!biometricSetup) return;
    setError(null);
    setBusy(true);
    try {
      const opts = await startBiometricRegister();
      const cred = await createPlatformBiometricCredential({
        challenge: opts.challenge,
        rpId: opts.rpId,
        userId: opts.userId,
        traderId: opts.traderId,
        displayName: opts.displayName,
      });
      const res = await completeBiometricRegister({
        challenge: opts.challenge,
        credentialId: cred.credentialId,
        publicKeySpki: cred.publicKeySpki,
        clientDataJSON: cred.clientDataJSON,
        authenticatorData: cred.authenticatorData,
      });
      onAuthenticated(biometricSetup.token, res.user);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to register biometric passkey. You can try again or continue to the desk.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleAdminGoogle = async () => {
    setError(null);
    setBusy(true);
    try {
      const fbUser = await signInWithGoogle();
      if (!fbUser) {
        setError('Google sign-in cancelled.');
        setBusy(false);
        return;
      }
      const idToken = await fbUser.getIdToken();
      const res = await loginAdminGoogle(idToken);
      onAuthenticated(res.token, res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google admin sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#0B0F16] flex flex-col items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-md space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              Kestrel Desk
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Invite-only algorithmic trading terminal
            </p>
          </div>
          <PWAInstallButton compact />
        </div>

        <div className="rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 p-6 space-y-5">
          {biometricSetup ? (
            <div className="space-y-5 text-center">
              <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-blue-600/10 text-blue-600 dark:text-blue-400 mx-auto">
                <Fingerprint className="w-8 h-8" />
              </div>
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                  Final Step · Bind Biometric
                </p>
                <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                  Enable Biometric Sign-In
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Bind your fingerprint, Touch ID, Face ID, or device biometric to{' '}
                  <strong className="font-mono text-slate-900 dark:text-slate-100">
                    {biometricSetup.user.traderId}
                  </strong>{' '}
                  so you can unlock your account with one touch next time.
                </p>
              </div>

              {error && (
                <p className="text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2 text-left">
                  {error}
                </p>
              )}

              <div className="space-y-2.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleEnrollBiometric()}
                  className="w-full inline-flex items-center justify-center gap-2 py-2.5 text-sm font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-60"
                >
                  {busy ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <Fingerprint className="w-4 h-4" />
                  )}
                  {busy ? 'Waiting for Biometric...' : 'Register Device Biometric'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onAuthenticated(biometricSetup.token, biometricSetup.user)}
                  className="w-full py-2 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer disabled:opacity-50"
                >
                  Skip for now &amp; enter desk
                </button>
              </div>
            </div>
          ) : challenge ? (
            <FaceVerifyStep
              challengeToken={challenge.token}
              mode={challenge.mode}
              displayName={challenge.displayName}
              onSuccess={handleFaceSuccess}
              onCancel={() => {
                setChallenge(null);
                setError(null);
              }}
            />
          ) : boundHasBiometric && biometricSupported && !showPasswordForm ? (
            <div className="space-y-5 text-center">
              <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 mx-auto">
                <Fingerprint className="w-9 h-9" />
              </div>
              <div className="space-y-1">
                <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                  {boundDisplayName ? `Welcome back, ${boundDisplayName}` : 'Welcome back'}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                  Account bound: {boundTraderId}
                </p>
              </div>

              {error && (
                <p className="text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2 text-left">
                  {error}
                </p>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleBiometricSignIn()}
                className="w-full inline-flex items-center justify-center gap-2 py-3 text-sm font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-60"
              >
                {busy ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <Fingerprint className="w-4 h-4" />
                )}
                {busy ? 'Verifying Biometric...' : 'Sign In with Biometric'}
              </button>

              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setShowPasswordForm(true);
                }}
                className="w-full py-1.5 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
              >
                Use password instead
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
              <div className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                {needsClaim && isAdminFlow
                  ? 'Set your password to initialize the workspace, or enter your Trader ID to set up Face ID and biometric login.'
                  : 'Enter your password to sign in, or include your Trader ID to continue with Face ID & biometric login.'}
              </div>

              {boundTraderId && !isAdminFlow && (
                <div className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2">
                  <Lock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                  <span>
                    Device locked to <strong className="font-mono">{boundTraderId}</strong>
                  </span>
                </div>
              )}

              {boundHasBiometric && biometricSupported && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleBiometricSignIn()}
                  className="w-full inline-flex items-center justify-center gap-2 py-2.5 text-xs font-semibold rounded-lg border border-blue-500/40 bg-blue-600/10 text-blue-700 dark:text-blue-300 hover:bg-blue-600/20 transition-colors cursor-pointer disabled:opacity-60"
                >
                  <Fingerprint className="w-4 h-4" />
                  Sign In with Biometric ({boundTraderId})
                </button>
              )}

              <div className="space-y-1.5">
                <label
                  htmlFor="login-trader-id"
                  className="text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  Trader ID <span className="text-slate-400 font-normal">(optional)</span>
                </label>
                <input
                  id="login-trader-id"
                  type="text"
                  value={traderId}
                  onChange={(e) => {
                    setTraderId(e.target.value.toUpperCase());
                    setError(null);
                  }}
                  placeholder="KD-XXXXXX"
                  autoComplete="username"
                  className="w-full px-3.5 py-2.5 text-sm font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="login-password"
                  className="text-xs font-medium text-slate-700 dark:text-slate-300"
                >
                  {needsClaim && isAdminFlow ? 'Create Password' : 'Password'}
                </label>
                <div className="relative">
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={needsClaim && isAdminFlow ? 'Min. 8 characters' : 'Enter password'}
                    autoComplete="current-password"
                    required
                    className="w-full pl-3.5 pr-10 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((p) => !p)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {needsClaim && isAdminFlow && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="login-confirm-password"
                    className="text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Confirm Password
                  </label>
                  <input
                    id="login-confirm-password"
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    required
                    className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40"
                  />
                </div>
              )}

              {error && (
                <p className="text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={busy}
                onPointerDown={() => {
                  if (busy) return;
                  longPressTriggeredRef.current = false;
                  cancelLongPress();
                  longPressTimerRef.current = window.setTimeout(() => {
                    longPressTriggeredRef.current = true;
                    longPressTimerRef.current = null;
                    void handleAdminGoogle();
                  }, 650);
                }}
                onPointerUp={cancelLongPress}
                onPointerLeave={cancelLongPress}
                onPointerCancel={cancelLongPress}
                onContextMenu={(e) => e.preventDefault()}
                onClick={(e) => {
                  if (longPressTriggeredRef.current) {
                    e.preventDefault();
                    longPressTriggeredRef.current = false;
                  }
                }}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 text-sm font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-60 select-none [-webkit-touch-callout:none]"
              >
                <LogIn className="w-4 h-4" />
                {busy ? 'Checking...' : 'Continue'}
              </button>
            </form>
          )}
        </div>

        <p className="text-[11px] text-center text-slate-500 dark:text-slate-500 font-mono">
          {deviceLabel} · ID {deviceId.slice(0, 12)}…
        </p>
      </div>
    </div>
  );
}
