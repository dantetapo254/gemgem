import { useEffect, useState } from 'react';
import { Lock, LogIn, Shield } from 'lucide-react';
import type { AuthSessionUser } from '../../shared/types.ts';
import { signInWithGoogle } from '../firebase.ts';
import {
  claimAdminAccount,
  fetchAuthStatus,
  loginAdminGoogle,
  loginAdminPasscode,
  loginTraderCredentials,
} from '../lib/api.ts';
import { getDeviceLabel, getOrCreateDeviceId } from '../lib/device.ts';
import { FaceVerifyStep } from './FaceVerifyStep.tsx';
import { PWAInstallButton } from './PWAInstallButton.tsx';

interface LoginScreenProps {
  onAuthenticated: (token: string, user: AuthSessionUser) => void;
}

export function LoginScreen({ onAuthenticated }: LoginScreenProps) {
  const [mode, setMode] = useState<'trader' | 'admin'>('trader');
  const [deviceId] = useState(() => getOrCreateDeviceId());
  const [deviceLabel] = useState(() => getDeviceLabel());

  const [needsClaim, setNeedsClaim] = useState(false);
  const [adminEmail, setAdminEmail] = useState('tapodee93@gmail.com');
  const [boundTraderId, setBoundTraderId] = useState<string | null>(null);

  const [traderId, setTraderId] = useState('');
  const [password, setPassword] = useState('');
  const [adminPasscode, setAdminPasscode] = useState('');
  const [claimPassword, setClaimPassword] = useState('');
  const [claimConfirm, setClaimConfirm] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [challenge, setChallenge] = useState<{
    token: string;
    mode: 'enroll' | 'verify';
    displayName: string;
  } | null>(null);

  useEffect(() => {
    void fetchAuthStatus(deviceId)
      .then((res) => {
        setNeedsClaim(res.needsFirstRunAdminClaim);
        setAdminEmail(res.adminEmail);
        if (res.deviceLock.bound && res.deviceLock.traderId) {
          setBoundTraderId(res.deviceLock.traderId);
          setTraderId(res.deviceLock.traderId);
        }
      })
      .catch(() => undefined);
  }, [deviceId]);

  const handleTraderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await loginTraderCredentials({
        traderId,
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
      setError(err instanceof Error ? err.message : 'Login failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleAdminSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (needsClaim) {
        if (claimPassword.length < 8) {
          setError('Admin password must be at least 8 characters.');
          setBusy(false);
          return;
        }
        if (claimPassword !== claimConfirm) {
          setError('Passwords do not match.');
          setBusy(false);
          return;
        }
        const res = await claimAdminAccount(claimPassword);
        onAuthenticated(res.token, res.user);
      } else {
        const res = await loginAdminPasscode(adminPasscode);
        onAuthenticated(res.token, res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Admin authentication failed.');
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
              Invite-only algorithmic trading terminal · Log in to continue
            </p>
          </div>
          <PWAInstallButton compact />
        </div>

        <div className="rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 p-6 space-y-5">
          {challenge ? (
            <FaceVerifyStep
              challengeToken={challenge.token}
              mode={challenge.mode}
              displayName={challenge.displayName}
              onSuccess={(token, user) => onAuthenticated(token, user)}
              onCancel={() => {
                setChallenge(null);
                setError(null);
              }}
            />
          ) : (
            <>
              {/* Mode Switch: Trader vs Admin (strictly NO sign-up option) */}
              <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
                <button
                  type="button"
                  onClick={() => {
                    setMode('trader');
                    setError(null);
                  }}
                  className={`py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                    mode === 'trader'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Trader Login
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('admin');
                    setError(null);
                  }}
                  className={`py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                    mode === 'admin'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  Admin Access
                </button>
              </div>

              {mode === 'trader' ? (
                <form onSubmit={(e) => void handleTraderSubmit(e)} className="space-y-4">
                  <div className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    Enter the Trader ID and password issued by your administrator. Facial recognition verification is required after credentials succeed.
                  </div>

                  {boundTraderId && (
                    <div className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2">
                      <Lock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                      <span>
                        Device locked to <strong className="font-mono">{boundTraderId}</strong>
                      </span>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Trader ID
                    </label>
                    <input
                      type="text"
                      value={traderId}
                      onChange={(e) => setTraderId(e.target.value.toUpperCase())}
                      placeholder="KD-XXXXXX"
                      autoComplete="username"
                      required
                      className="w-full px-3.5 py-2.5 text-sm font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Password
                    </label>
                    <input
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter issued password"
                      autoComplete="current-password"
                      required
                      className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40"
                    />
                  </div>

                  {error && (
                    <p className="text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
                      {error}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full inline-flex items-center justify-center gap-2 py-2.5 text-sm font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-60"
                  >
                    <LogIn className="w-4 h-4" />
                    {busy ? 'Checking credentials...' : 'Continue to Face Verification'}
                  </button>

                  <p className="text-[11px] text-center text-slate-500 dark:text-slate-400">
                    Public registration is disabled. Accounts are issued solely by the administrator and bound 1-to-1 to this device.
                  </p>
                </form>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-start gap-2.5 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    <Shield className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                    <span>
                      {needsClaim
                        ? 'First-run setup: create your administrator password to lock this console and start generating trader credentials.'
                        : `Sign in as administrator to generate credentials, view active sessions, and manage device bindings.`}
                    </span>
                  </div>

                  <form onSubmit={(e) => void handleAdminSubmit(e)} className="space-y-3">
                    {needsClaim ? (
                      <>
                        <div className="space-y-1">
                          <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                            Create Admin Password (min. 8 characters)
                          </label>
                          <input
                            type="password"
                            value={claimPassword}
                            onChange={(e) => setClaimPassword(e.target.value)}
                            required
                            className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                            Confirm Admin Password
                          </label>
                          <input
                            type="password"
                            value={claimConfirm}
                            onChange={(e) => setClaimConfirm(e.target.value)}
                            required
                            className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40"
                          />
                        </div>
                      </>
                    ) : (
                      <div className="space-y-1">
                        <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                          Admin Passcode
                        </label>
                        <input
                          type="password"
                          value={adminPasscode}
                          onChange={(e) => setAdminPasscode(e.target.value)}
                          placeholder="Enter admin password"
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
                      className="w-full py-2.5 text-sm font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-60"
                    >
                      {busy
                        ? 'Authenticating...'
                        : needsClaim
                          ? 'Set Admin Password & Enter'
                          : 'Sign In as Admin'}
                    </button>
                  </form>

                  <div className="relative py-1">
                    <div className="border-t border-slate-200 dark:border-slate-800" />
                    <span className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 bg-white dark:bg-[#111827] px-2 text-[11px] text-slate-400">
                      or
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleAdminGoogle()}
                    disabled={busy}
                    className="w-full py-2.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors cursor-pointer disabled:opacity-60"
                  >
                    Sign In with Google ({adminEmail})
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        <p className="text-[11px] text-center text-slate-500 dark:text-slate-500 font-mono">
          {deviceLabel} · ID {deviceId.slice(0, 12)}…
        </p>
      </div>
    </div>
  );
}
