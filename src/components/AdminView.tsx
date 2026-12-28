import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Ban,
  Camera,
  Check,
  Cloud,
  CloudOff,
  Copy,
  Download,
  Fingerprint,
  KeyRound,
  LogOut,
  Plus,
  RefreshCw,
  Smartphone,
  Trash2,
  Upload,
} from 'lucide-react';
import type { ManagedAccountSnapshot, ManagedTraderSummary } from '../../shared/types.ts';
import {
  auth,
  deleteManagedAccountFromCloud,
  loadManagedAccountsFromCloud,
  saveManagedAccountToCloud,
  signInWithGoogle,
} from '../firebase.ts';
import {
  createManagedUser,
  deleteManagedUser,
  fetchManagedUsers,
  fetchManagedUsersBackup,
  regenerateUserPassword,
  resetUserBiometric,
  resetUserDevice,
  resetUserFace,
  restoreManagedUsersBackup,
  revokeUserSessions,
  setUserStatus,
} from '../lib/api.ts';
import { formatDateTime } from '../lib/format.ts';

const ADMIN_EMAIL = 'tapodee93@gmail.com';

export function AdminView() {
  const [users, setUsers] = useState<ManagedTraderSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [notes, setNotes] = useState('');
  const [creating, setCreating] = useState(false);

  const [issuedCreds, setIssuedCreds] = useState<{
    displayName: string;
    traderId: string;
    password: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [fbUser, setFbUser] = useState<User | null>(auth.currentUser);
  const [cloudStatus, setCloudStatus] = useState<'idle' | 'syncing' | 'synced' | 'error'>('idle');
  const [backupNotice, setBackupNotice] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isCloudAdmin = Boolean(
    fbUser && fbUser.emailVerified && fbUser.email?.toLowerCase() === ADMIN_EMAIL,
  );

  const refresh = useCallback(async () => {
    try {
      const res = await fetchManagedUsers();
      setUsers(res.users);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load users.');
    } finally {
      setLoading(false);
    }
  }, []);

  const syncAllToCloud = useCallback(
    async (userOverride?: User | null) => {
      const targetUser = userOverride ?? fbUser;
      if (!targetUser || !targetUser.emailVerified || targetUser.email?.toLowerCase() !== ADMIN_EMAIL) {
        return;
      }
      setCloudStatus('syncing');
      try {
        const localBackup = await fetchManagedUsersBackup();
        await Promise.all(
          localBackup.accounts.map((acc) => saveManagedAccountToCloud(targetUser.uid, acc)),
        );
        setLastSyncedAt(Date.now());
        setCloudStatus('synced');
      } catch {
        setCloudStatus('error');
      }
    },
    [fbUser],
  );

  const reconcileCloudAndServer = useCallback(async (user: User) => {
    if (!user.emailVerified || user.email?.toLowerCase() !== ADMIN_EMAIL) return;
    setCloudStatus('syncing');
    try {
      const [cloudAccounts, localBackup] = await Promise.all([
        loadManagedAccountsFromCloud(user.uid),
        fetchManagedUsersBackup(),
      ]);

      const localIds = new Set(localBackup.accounts.map((a) => a.id));
      const missingLocally = cloudAccounts.filter((c) => !localIds.has(c.id));

      let currentAccounts: ManagedAccountSnapshot[] = localBackup.accounts;
      if (missingLocally.length > 0) {
        const restored = await restoreManagedUsersBackup(cloudAccounts);
        setUsers(restored.users);
        setBackupNotice(
          `Restored ${restored.importedCount} saved account${restored.importedCount === 1 ? '' : 's'} from cloud backup.`,
        );
        const updatedBackup = await fetchManagedUsersBackup();
        currentAccounts = updatedBackup.accounts;
      }

      const cloudIds = new Set(cloudAccounts.map((c) => c.id));
      const toUpload = currentAccounts.filter((a) => !cloudIds.has(a.id));
      if (toUpload.length > 0) {
        await Promise.all(toUpload.map((acc) => saveManagedAccountToCloud(user.uid, acc)));
      }

      setLastSyncedAt(Date.now());
      setCloudStatus('synced');
    } catch {
      setCloudStatus('error');
    }
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setFbUser(user);
      if (user && user.emailVerified && user.email?.toLowerCase() === ADMIN_EMAIL) {
        void reconcileCloudAndServer(user);
      }
    });
    return () => unsub();
  }, [reconcileCloudAndServer]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 6000);
    return () => clearInterval(timer);
  }, [refresh]);

  const handleEnableCloudSync = async () => {
    setError(null);
    setBackupNotice(null);
    try {
      const user = await signInWithGoogle();
      if (user) {
        if (!user.emailVerified || user.email?.toLowerCase() !== ADMIN_EMAIL) {
          setError(`Sign in with ${ADMIN_EMAIL} to enable cloud account backups.`);
          return;
        }
        setFbUser(user);
        await reconcileCloudAndServer(user);
        await syncAllToCloud(user);
        setBackupNotice('Cloud backup connected. Generated accounts are saved automatically.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to connect Google cloud backup.');
    }
  };

  const handleExportBackup = async () => {
    setError(null);
    try {
      const backup = await fetchManagedUsersBackup();
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `kestrel-accounts-backup-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setBackupNotice(`Exported ${backup.accounts.length} account${backup.accounts.length === 1 ? '' : 's'} to JSON backup.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export backup.');
    }
  };

  const handleImportBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setBackupNotice(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { accounts?: ManagedAccountSnapshot[] } | ManagedAccountSnapshot[];
      const accounts = Array.isArray(parsed) ? parsed : parsed.accounts;
      if (!Array.isArray(accounts) || accounts.length === 0) {
        setError('Backup file contains no accounts to restore.');
        return;
      }
      const res = await restoreManagedUsersBackup(accounts);
      setUsers(res.users);
      setBackupNotice(
        `Restored ${res.importedCount} new and merged ${res.updatedCount} existing account${res.updatedCount === 1 ? '' : 's'}.`,
      );
      if (isCloudAdmin) {
        await syncAllToCloud();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to restore account backup.');
    }
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const res = await createManagedUser({
        displayName: displayName.trim(),
        email: email.trim() || undefined,
        notes: notes.trim() || undefined,
      });
      setUsers((prev) => [res.account, ...prev]);
      setIssuedCreds({
        displayName: res.account.displayName,
        traderId: res.account.traderId,
        password: res.generatedPassword,
      });
      setDisplayName('');
      setEmail('');
      setNotes('');
      if (isCloudAdmin) {
        void syncAllToCloud();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate credentials.');
    } finally {
      setCreating(false);
    }
  };

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((c) => (c === key ? null : c)), 2000);
    } catch {
      // Clipboard blocked in restricted iframe
    }
  };

  const handleRegenPass = async (u: ManagedTraderSummary) => {
    try {
      const res = await regenerateUserPassword(u.id);
      setIssuedCreds({
        displayName: u.displayName,
        traderId: res.traderId,
        password: res.generatedPassword,
      });
      await refresh();
      if (isCloudAdmin) {
        void syncAllToCloud();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to regenerate password.');
    }
  };

  const handleDeleteUser = async (id: string) => {
    try {
      const r = await deleteManagedUser(id);
      setUsers(r.users);
      if (isCloudAdmin) {
        void deleteManagedAccountFromCloud(id).catch(() => setCloudStatus('error'));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete account.');
    }
  };

  const onlineCount = users.filter((u) => u.isOnline).length;
  const boundCount = users.filter((u) => Boolean(u.boundDeviceId)).length;
  const enrolledCount = users.filter((u) => u.faceEnrolled).length;

  return (
    <div className="space-y-6">
      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Active Sessions Now</p>
          <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
            {onlineCount}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Real-time verified traders online
          </p>
        </div>
        <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Provisioned Accounts</p>
          <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {users.length}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Public sign-up disabled
          </p>
        </div>
        <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Bound Devices</p>
          <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {boundCount}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            1 account ↔ 1 device enforced
          </p>
        </div>
        <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Face Biometrics Enrolled</p>
          <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {enrolledCount}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Required after credentials pass
          </p>
        </div>
      </div>

      {/* Credential Generator Form */}
      <div className="p-6 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 space-y-5">
        <div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Generate Trader Credentials
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Creates a unique Trader ID and cryptographically random password. Only the password hash is stored on the server.
          </p>
        </div>

        <form onSubmit={(e) => void handleGenerate(e)} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-4 space-y-1">
            <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Trader Name</label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="e.g. Daniel Okoro"
              required
              maxLength={60}
              className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            />
          </div>
          <div className="md:col-span-3 space-y-1">
            <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Email (optional)</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="trader@domain.com"
              className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            />
          </div>
          <div className="md:col-span-3 space-y-1">
            <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Notes</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Plan / desk note"
              maxLength={140}
              className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            />
          </div>
          <button
            type="submit"
            disabled={creating || !displayName.trim()}
            className="md:col-span-2 inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60"
          >
            <Plus className="w-3.5 h-3.5" />
            {creating ? 'Generating...' : 'Generate'}
          </button>
        </form>

        {/* One-time generated credentials card */}
        {issuedCreds && (
          <div className="p-4 rounded-xl border border-emerald-500/40 bg-emerald-500/10 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-emerald-800 dark:text-emerald-200">
                  Credentials generated for {issuedCreds.displayName} — copy now (shown once)
                </p>
                <p className="text-[11px] text-emerald-700 dark:text-emerald-300 mt-0.5">
                  On first login, the user completes facial enrollment and their device binds permanently.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIssuedCreds(null)}
                className="text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono">
              <div className="flex items-center justify-between bg-white dark:bg-slate-900 px-3 py-2 rounded-lg border border-emerald-500/30">
                <span className="text-slate-900 dark:text-slate-100">ID: {issuedCreds.traderId}</span>
                <button
                  type="button"
                  onClick={() => void copyText('id', issuedCreds.traderId)}
                  className="text-emerald-600 dark:text-emerald-400 cursor-pointer"
                >
                  {copiedKey === 'id' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
              <div className="flex items-center justify-between bg-white dark:bg-slate-900 px-3 py-2 rounded-lg border border-emerald-500/30">
                <span className="text-slate-900 dark:text-slate-100 truncate">PW: {issuedCreds.password}</span>
                <button
                  type="button"
                  onClick={() => void copyText('pw', issuedCreds.password)}
                  className="text-emerald-600 dark:text-emerald-400 cursor-pointer ml-2"
                >
                  {copiedKey === 'pw' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() =>
                void copyText(
                  'bundle',
                  `Kestrel Desk Login\nTrader ID: ${issuedCreds.traderId}\nPassword: ${issuedCreds.password}\nFirst login sets up Face ID and device biometric. After signing in, choose your broker, enter your trading account ID, and start the bot.`,
                )
              }
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300 hover:underline cursor-pointer"
            >
              {copiedKey === 'bundle' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedKey === 'bundle' ? 'Copied invite message' : 'Copy full invite message'}
            </button>
          </div>
        )}

        {backupNotice && (
          <p className="text-xs text-emerald-600 dark:text-emerald-400">{backupNotice}</p>
        )}

        {error && (
          <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>
        )}
      </div>

      {/* Active Users & Device Bindings Table */}
      <div className="rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Active Users &amp; Device Bindings
              </h3>
              {isCloudAdmin ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                  <Cloud className="w-3.5 h-3.5" />
                  {cloudStatus === 'syncing'
                    ? 'Syncing...'
                    : cloudStatus === 'error'
                      ? 'Sync Error'
                      : lastSyncedAt
                        ? 'Cloud Saved'
                        : 'Cloud Ready'}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                  <CloudOff className="w-3.5 h-3.5" />
                  Server File Only
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Generated accounts save with atomic disk backups and optional cloud sync so data is not lost across restarts.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!isCloudAdmin ? (
              <button
                type="button"
                onClick={() => void handleEnableCloudSync()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer"
              >
                <Cloud className="w-3.5 h-3.5" />
                Enable Cloud Save
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void syncAllToCloud()}
                disabled={cloudStatus === 'syncing'}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 cursor-pointer disabled:opacity-50"
              >
                <Cloud className="w-3.5 h-3.5" />
                Sync Now
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleExportBackup()}
              disabled={users.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              Export
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              onChange={(e) => void handleImportBackup(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              Restore
            </button>
            <button
              type="button"
              onClick={() => void refresh()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </div>
        </div>

        {loading && users.length === 0 ? (
          <div className="px-5 py-10 text-center text-xs text-slate-500 dark:text-slate-400">
            Loading accounts...
          </div>
        ) : users.length === 0 ? (
          <div className="px-5 py-12 text-center text-sm text-slate-500 dark:text-slate-400">
            No trader accounts generated yet. Use the form above to issue your first device-locked credential.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="text-left font-medium px-5 py-3">Trader</th>
                  <th className="text-left font-medium px-3 py-3">Status</th>
                  <th className="text-left font-medium px-3 py-3">Bound Device</th>
                  <th className="text-left font-medium px-3 py-3">Face ID</th>
                  <th className="text-left font-medium px-3 py-3">Biometric</th>
                  <th className="text-left font-medium px-3 py-3">Last Active</th>
                  <th className="text-right font-medium px-5 py-3">Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {users.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-5 py-3">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">{u.displayName}</p>
                      <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {u.traderId}{u.email ? ` · ${u.email}` : ''}
                      </p>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span
                        className={`font-semibold ${
                          u.status === 'suspended'
                            ? 'text-rose-600 dark:text-rose-400'
                            : u.isOnline
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {u.status === 'suspended' ? 'Suspended' : u.isOnline ? 'Online' : 'Offline'}
                      </span>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      {u.boundDeviceId ? (
                        <div>
                          <p className="text-slate-800 dark:text-slate-200">{u.boundDeviceLabel || 'Bound'}</p>
                          <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            {u.boundDeviceId.slice(0, 14)}…
                          </p>
                        </div>
                      ) : (
                        <span className="text-slate-400">Unbound (first login)</span>
                      )}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span className={u.faceEnrolled ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-amber-600 dark:text-amber-400'}>
                        {u.faceEnrolled ? 'Enrolled' : 'Pending'}
                      </span>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span className={u.biometricEnrolled ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-slate-400'}>
                        {u.biometricEnrolled ? 'Bound' : 'Pending'}
                      </span>
                    </td>
                    <td className="px-3 py-3 font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {u.lastActiveAt ? formatDateTime(u.lastActiveAt) : 'Never'}
                    </td>
                    <td className="px-5 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          title="Regenerate password"
                          onClick={() => void handleRegenPass(u)}
                          className="p-1.5 rounded-md text-slate-500 hover:text-blue-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <KeyRound className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Reset device binding"
                          onClick={() =>
                            void resetUserDevice(u.id).then((r) => {
                              setUsers(r.users);
                              if (isCloudAdmin) void syncAllToCloud();
                            })
                          }
                          className="p-1.5 rounded-md text-slate-500 hover:text-amber-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <Smartphone className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Reset face enrollment"
                          onClick={() =>
                            void resetUserFace(u.id).then((r) => {
                              setUsers(r.users);
                              if (isCloudAdmin) void syncAllToCloud();
                            })
                          }
                          className="p-1.5 rounded-md text-slate-500 hover:text-amber-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <Camera className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Reset biometric binding"
                          onClick={() =>
                            void resetUserBiometric(u.id).then((r) => {
                              setUsers(r.users);
                              if (isCloudAdmin) void syncAllToCloud();
                            })
                          }
                          className="p-1.5 rounded-md text-slate-500 hover:text-amber-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <Fingerprint className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Force logout active session"
                          onClick={() => void revokeUserSessions(u.id).then((r) => setUsers(r.users))}
                          className="p-1.5 rounded-md text-slate-500 hover:text-rose-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title={u.status === 'active' ? 'Suspend account' : 'Reactivate account'}
                          onClick={() =>
                            void setUserStatus(u.id, u.status === 'active' ? 'suspended' : 'active').then((r) => {
                              setUsers(r.users);
                              if (isCloudAdmin) void syncAllToCloud();
                            })
                          }
                          className="p-1.5 rounded-md text-slate-500 hover:text-rose-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <Ban className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Delete account"
                          onClick={() => void handleDeleteUser(u.id)}
                          className="p-1.5 rounded-md text-slate-500 hover:text-rose-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
