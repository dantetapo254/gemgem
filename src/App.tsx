import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  BookOpen,
  Cable,
  LogOut,
  Menu,
  Moon,
  Palette,
  Pause,
  Play,
  Shield,
  Sliders,
  Sun,
  Users,
  X,
} from 'lucide-react';
import type {
  AuthSessionUser,
  BotStatePayload,
  BrokerId,
  ClosedTrade,
  LinkedBrokerAccountSummary,
  RiskConfig,
  StrategyId,
  StrategyParameters,
  Timeframe,
} from '../shared/types.ts';
import {
  archiveClosedTrade,
  auth,
  deleteBotPreset,
  loadArchivedTrades,
  loadSavedPresets,
  saveBotPreset,
  signInWithGoogle,
  signOutAccount,
  type SavedBotPreset,
} from './firebase.ts';
import {
  activateLinkedAccount,
  addLinkedAccount,
  closePosition,
  fetchBotState,
  fetchCurrentSession,
  fetchLinkedAccounts,
  flattenAllPositions,
  logoutSession,
  pauseBot,
  placeManualOrder,
  reconnectLinkedAccount,
  removeLinkedAccount,
  resetPaperAccount,
  resetRiskHalt,
  setActiveBroker,
  setAuthToken,
  setUnauthorizedHandler,
  startBot,
  updateRiskConfig,
  updateStrategyConfig,
} from './lib/api.ts';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { LoginScreen } from './components/LoginScreen.tsx';
import { AdminView } from './components/AdminView.tsx';
import { BrokerSetupGate } from './components/BrokerSetupGate.tsx';
import { ConnectAccountModal } from './components/ConnectAccountModal.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { OverviewView } from './components/OverviewView.tsx';
import { StrategiesView } from './components/StrategiesView.tsx';
import { BacktestView } from './components/BacktestView.tsx';
import { RiskView } from './components/RiskView.tsx';
import { BrokeragesView } from './components/BrokeragesView.tsx';
import { LedgerView } from './components/LedgerView.tsx';
import { useOnlineStatus } from './hooks/useOnlineStatus.ts';
import { brokerLabel } from './lib/format.ts';

type NavTab = 'overview' | 'strategies' | 'backtest' | 'risk' | 'brokerages' | 'ledger' | 'admin';

const BASE_NAV_ITEMS: { id: NavTab; label: string; icon: typeof Activity; adminOnly?: boolean }[] = [
  { id: 'overview', label: 'Overview', icon: Activity },
  { id: 'strategies', label: 'Strategies', icon: Sliders },
  { id: 'backtest', label: 'Backtest', icon: BarChart3 },
  { id: 'risk', label: 'Risk', icon: Shield },
  { id: 'brokerages', label: 'Brokerages', icon: Cable },
  { id: 'ledger', label: 'Ledger', icon: BookOpen },
  { id: 'admin', label: 'Users & Access', icon: Users, adminOnly: true },
];

export default function App() {
  return (
    <ErrorBoundary>
      <AuthGate />
    </ErrorBoundary>
  );
}

function AuthGate() {
  const [sessionUser, setSessionUser] = useState<AuthSessionUser | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const isOnline = useOnlineStatus();

  useEffect(() => {
    let active = true;
    void fetchCurrentSession()
      .then((res) => {
        if (active && res.user) {
          setSessionUser(res.user);
        }
      })
      .catch(() => {
        // No active session cookie — show login screen
      })
      .finally(() => {
        if (active) setCheckingSession(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleLogout = useCallback(async () => {
    await logoutSession().catch(() => undefined);
    setAuthToken(null);
    setSessionUser(null);
    if (auth.currentUser) {
      await signOutAccount().catch(() => undefined);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthToken(null);
      setSessionUser(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const handleAuthenticated = (token: string, user: AuthSessionUser) => {
    setAuthToken(token);
    setSessionUser(user);
  };

  if (checkingSession) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-[#0B0F16] flex items-center justify-center">
        <div className="w-6 h-6 rounded-full border-2 border-blue-600 border-t-transparent animate-spin" />
      </div>
    );
  }

  return (
    <>
      {sessionUser ? (
        <WorkspaceShell sessionUser={sessionUser} onLogout={() => void handleLogout()} />
      ) : (
        <LoginScreen onAuthenticated={handleAuthenticated} />
      )}

      {!isOnline && (
        <div className="fixed bottom-4 left-4 z-50 px-3.5 py-2 rounded-lg bg-amber-600 text-white text-xs font-medium shadow-lg">
          Offline Mode — Reconnecting to trading desk when network returns.
        </div>
      )}
    </>
  );
}

interface WorkspaceShellProps {
  sessionUser: AuthSessionUser;
  onLogout: () => void;
}

function WorkspaceShell({ sessionUser, onLogout }: WorkspaceShellProps) {
  const navItems = BASE_NAV_ITEMS.filter((item) => !item.adminOnly || sessionUser.role === 'admin');
  const [activeTab, setActiveTab] = useState<NavTab>(sessionUser.role === 'admin' ? 'admin' : 'overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [theme, setTheme] = useState<'midnight' | 'obsidian' | 'emerald' | 'light'>(() => {
    const saved = localStorage.getItem('kestrel_theme');
    if (saved === 'midnight' || saved === 'obsidian' || saved === 'emerald' || saved === 'light') {
      return saved;
    }
    return 'midnight';
  });
  const isDark = theme !== 'light';
  const [state, setState] = useState<BotStatePayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const [savedPresets, setSavedPresets] = useState<SavedBotPreset[]>([]);
  const [archivedTrades, setArchivedTrades] = useState<ClosedTrade[]>([]);
  const [linkedAccounts, setLinkedAccounts] = useState<LinkedBrokerAccountSummary[]>([]);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [setupActive, setSetupActive] = useState(false);
  const [connectModalOpen, setConnectModalOpen] = useState(false);
  const [connectInitialBroker, setConnectInitialBroker] = useState<BrokerId>('exness');
  const [reconnectTarget, setReconnectTarget] = useState<LinkedBrokerAccountSummary | null>(null);
  const archivedIdsRef = useRef<Set<string>>(new Set());
  const fbUser = auth.currentUser;

  const showToast = useCallback((kind: 'ok' | 'error', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => {
      setToast((curr) => (curr?.text === text ? null : curr));
    }, 3600);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    localStorage.setItem('kestrel_theme', theme);
    if (isDark) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [theme, isDark]);

  // Load Firestore cloud presets/trades only when Firebase user is verified
  useEffect(() => {
    if (!fbUser || !fbUser.emailVerified) return;
    void Promise.all([loadSavedPresets(fbUser.uid), loadArchivedTrades(fbUser.uid)])
      .then(([presets, trades]) => {
        setSavedPresets(presets);
        setArchivedTrades(trades);
        archivedIdsRef.current = new Set(trades.map((t) => t.id));
      })
      .catch(() => undefined);
  }, [fbUser]);

  const refreshState = useCallback(async () => {
    try {
      const next = await fetchBotState();
      setState(next);
      setLoadError(null);

      if (fbUser && fbUser.emailVerified && next.trades.length > 0) {
        for (const t of next.trades) {
          if (!archivedIdsRef.current.has(t.id)) {
            archivedIdsRef.current.add(t.id);
            void archiveClosedTrade(fbUser.uid, t)
              .then(() => {
                setArchivedTrades((prev) =>
                  prev.some((x) => x.id === t.id) ? prev : [t, ...prev],
                );
              })
              .catch(() => {
                archivedIdsRef.current.delete(t.id);
              });
          }
        }
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to reach trading server.');
    }
  }, [fbUser]);

  const refreshAccounts = useCallback(async () => {
    try {
      const res = await fetchLinkedAccounts();
      setLinkedAccounts(res.accounts);
      if (sessionUser.role === 'trader' && !res.activeAccount) {
        setSetupActive(true);
      }
    } catch {
      // Transient fetch error keeps current list
    } finally {
      setAccountsLoaded(true);
    }
  }, [sessionUser.role]);

  useEffect(() => {
    void refreshState();
    void refreshAccounts();
    const timer = setInterval(() => void refreshState(), 4000);
    return () => clearInterval(timer);
  }, [refreshState, refreshAccounts]);

  const openConnectModal = (broker?: BrokerId) => {
    setReconnectTarget(null);
    setConnectInitialBroker(broker && broker !== 'paper' ? broker : 'exness');
    setConnectModalOpen(true);
  };

  const openReconnectModal = (account: LinkedBrokerAccountSummary) => {
    setReconnectTarget(account);
    setConnectInitialBroker(account.broker);
    setConnectModalOpen(true);
  };

  const handleAddAccount = async (
    payload: { broker: BrokerId; login: string; server?: string; password?: string },
    startAfterConnect = false,
  ): Promise<LinkedBrokerAccountSummary> => {
    setBusyAction('connect-account');
    try {
      const res = await addLinkedAccount(payload);
      setLinkedAccounts(res.accounts);
      let nextState = res.state;
      if (startAfterConnect) {
        nextState = await startBot();
        setSetupActive(false);
        setActiveTab('overview');
        showToast('ok', `Connected ${brokerLabel(res.account.broker)} and started bot.`);
      } else {
        showToast('ok', `Connected ${brokerLabel(res.account.broker)} (${res.account.loginMasked}).`);
      }
      setState(nextState);
      return res.account;
    } finally {
      setBusyAction(null);
    }
  };

  const handleReconnectAccount = async (
    accountId: string,
    password: string,
    startAfterConnect = false,
  ): Promise<LinkedBrokerAccountSummary> => {
    setBusyAction('connect-account');
    try {
      const res = await reconnectLinkedAccount(accountId, password);
      setLinkedAccounts(res.accounts);
      let nextState = res.state;
      if (startAfterConnect) {
        nextState = await startBot();
        setSetupActive(false);
        setActiveTab('overview');
        showToast('ok', `Reconnected ${brokerLabel(res.account.broker)} and started bot.`);
      } else {
        showToast('ok', `Reconnected ${brokerLabel(res.account.broker)} (${res.account.loginMasked}).`);
      }
      setState(nextState);
      return res.account;
    } finally {
      setBusyAction(null);
    }
  };

  const handleLaunchBotFromGate = async () => {
    setBusyAction('toggle-bot');
    try {
      const next = await startBot();
      setState(next);
      setSetupActive(false);
      setActiveTab('overview');
      showToast(
        'ok',
        next.activeTradingAccount
          ? `Bot started on ${brokerLabel(next.activeTradingAccount.broker)} (${next.activeTradingAccount.loginMasked}).`
          : 'Automated trading active.',
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleActivateAccount = async (accountId: string) => {
    setBusyAction(`activate-${accountId}`);
    try {
      const res = await activateLinkedAccount(accountId);
      setLinkedAccounts(res.accounts);
      setState(res.state);
      showToast('ok', `Bot switched to ${brokerLabel(res.account.broker)} (${res.account.loginMasked}).`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Unable to switch account.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemoveAccount = async (accountId: string) => {
    setBusyAction(`remove-${accountId}`);
    try {
      const res = await removeLinkedAccount(accountId);
      setLinkedAccounts(res.accounts);
      setState(res.state);
      showToast('ok', 'Trading account removed.');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Unable to remove account.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleBot = async () => {
    if (!state) return;
    if (state.status !== 'running') {
      const active = state.activeTradingAccount;
      if (!active) {
        showToast('error', 'Connect a trading account first.');
        openConnectModal('exness');
        return;
      }
    }
    setBusyAction('toggle-bot');
    try {
      const next = state.status === 'running' ? await pauseBot() : await startBot();
      setState(next);
      showToast('ok', next.status === 'running' ? 'Automated trading active.' : 'Automated trading paused.');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleManualOrder = async (
    symbol: string,
    side: 'LONG' | 'SHORT',
    options?: { quantity?: number; riskPct?: number; stopLoss?: number; takeProfit?: number },
  ) => {
    setBusyAction('manual');
    try {
      const res = await placeManualOrder(symbol, side, options);
      setState(res.state);
      showToast('ok', `Opened ${side} ${symbol}.`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Order rejected.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleClosePosition = async (id: string) => {
    setBusyAction(`close-${id}`);
    try {
      const res = await closePosition(id);
      setState(res.state);
      showToast('ok', res.message);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Unable to close position.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleFlattenAll = async () => {
    setBusyAction('flatten');
    try {
      const res = await flattenAllPositions();
      setState(res.state);
      showToast('ok', `Closed ${res.closedCount} position${res.closedCount === 1 ? '' : 's'} and paused engine.`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Flatten failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleResetHalt = async () => {
    setBusyAction('reset-halt');
    try {
      const next = await resetRiskHalt();
      setState(next);
      showToast('ok', 'Risk circuit breaker cleared.');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to reset halt.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleUpdateStrategy = async (payload: {
    activeStrategy?: StrategyId;
    timeframe?: Timeframe;
    watchlist?: string[];
    params?: Partial<{ [K in StrategyId]: Partial<StrategyParameters[K]> }>;
  }) => {
    try {
      const next = await updateStrategyConfig(payload);
      setState(next);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to update strategy.');
    }
  };

  const handleUpdateRisk = async (patch: Partial<RiskConfig>) => {
    try {
      const next = await updateRiskConfig(patch);
      setState(next);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to update risk rules.');
    }
  };

  const handleResetAccount = async (startingBalance: number) => {
    setBusyAction('reset-account');
    try {
      const next = await resetPaperAccount(startingBalance);
      setState(next);
      showToast('ok', `Paper desk reset to $${startingBalance.toLocaleString()}.`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to reset account.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSavePreset = async (name: string) => {
    if (!fbUser || !state) return;
    setBusyAction('save-preset');
    try {
      const created = await saveBotPreset(fbUser.uid, {
        name,
        strategyId: state.activeStrategy,
        broker: state.activeBroker,
        symbols: state.watchlist,
        timeframe: state.timeframe,
        risk: state.risk,
        status: state.status === 'running' ? 'active' : state.status === 'halted' ? 'halted' : 'paused',
      });
      setSavedPresets((prev) => [created, ...prev]);
      showToast('ok', `Saved preset "${created.name}".`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Unable to save preset.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleLoadPreset = async (preset: SavedBotPreset) => {
    try {
      await updateStrategyConfig({
        activeStrategy: preset.strategyId,
        timeframe: preset.timeframe,
        watchlist: preset.symbols,
      });
      const next = await updateRiskConfig({
        riskPerTradePct: preset.riskPerTradePct,
        rewardToRisk: preset.rewardToRisk,
        maxDailyLossPct: preset.maxDailyLossPct,
        maxDrawdownPct: preset.maxDrawdownPct,
        maxOpenPositions: preset.maxOpenPositions,
        atrStopMultiplier: preset.atrStopMultiplier,
        trailingStopEnabled: preset.trailingStopEnabled,
      });
      if (linkedAccounts.some((a) => a.broker === preset.broker)) {
        const switched = await setActiveBroker(preset.broker);
        setState(switched);
      } else {
        setState(next);
      }
      showToast('ok', `Applied preset "${preset.name}".`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to apply preset.');
    }
  };

  const handleDeletePreset = async (presetId: string) => {
    try {
      await deleteBotPreset(presetId);
      setSavedPresets((prev) => prev.filter((p) => p.id !== presetId));
      showToast('ok', 'Preset removed.');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to delete preset.');
    }
  };

  const handleCloudSignIn = async () => {
    try {
      await signInWithGoogle();
      showToast('ok', 'Cloud preset sync enabled.');
    } catch {
      showToast('error', 'Google sign-in cancelled.');
    }
  };

  const activeNavMeta = navItems.find((n) => n.id === activeTab) ?? navItems[0];

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900 dark:bg-[#0B0F16] dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-60 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E131D]">
        <div className="h-16 px-5 flex items-center border-b border-slate-200 dark:border-slate-800">
          <span className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
            Kestrel Desk
          </span>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-blue-600/10 text-blue-700 dark:text-blue-400'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
          <PWAInstallButton fullWidth compact />

          <div className="px-2 py-2 rounded-lg bg-slate-100/70 dark:bg-slate-800/40 space-y-2">
            <div className="flex items-center gap-1.5 px-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
              <Palette className="w-3.5 h-3.5" />
              <span>Theme</span>
            </div>
            <div className="grid grid-cols-4 gap-1">
              {(
                [
                  { id: 'midnight', label: 'Navy', dot: 'bg-[#1D4ED8]' },
                  { id: 'obsidian', label: 'Black', dot: 'bg-zinc-900 ring-1 ring-zinc-600' },
                  { id: 'emerald', label: 'Green', dot: 'bg-emerald-600' },
                  { id: 'light', label: 'Light', dot: 'bg-white ring-1 ring-slate-300' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTheme(t.id)}
                  title={t.label}
                  className={`flex flex-col items-center gap-1 py-1.5 rounded-md text-[10px] font-medium transition-colors cursor-pointer ${
                    theme === t.id
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 ring-1 ring-blue-500/70'
                      : 'text-slate-500 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-700/50'
                  }`}
                >
                  <span className={`w-3.5 h-3.5 rounded-full ${t.dot}`} />
                  <span>{t.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="px-3 py-2 rounded-lg bg-slate-100/80 dark:bg-slate-800/50 space-y-2">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                {sessionUser.displayName}
              </p>
              <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                {sessionUser.traderId} · {sessionUser.role === 'admin' ? 'Admin' : 'Bound Device'}
              </p>
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Log Out
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-950/60" onClick={() => setMobileMenuOpen(false)} />
          <aside className="relative w-64 max-w-[80vw] bg-white dark:bg-[#0E131D] border-r border-slate-200 dark:border-slate-800 flex flex-col z-50">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
              <span className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100">
                Kestrel Desk
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation"
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 px-3 py-4 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg cursor-pointer ${
                      active
                        ? 'bg-blue-600/10 text-blue-700 dark:text-blue-400'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <PWAInstallButton fullWidth compact />
              <div className="grid grid-cols-4 gap-1 px-1 py-1">
                {(
                  [
                    { id: 'midnight', label: 'Navy', dot: 'bg-[#1D4ED8]' },
                    { id: 'obsidian', label: 'Black', dot: 'bg-zinc-900 ring-1 ring-zinc-600' },
                    { id: 'emerald', label: 'Green', dot: 'bg-emerald-600' },
                    { id: 'light', label: 'Light', dot: 'bg-white ring-1 ring-slate-300' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTheme(t.id)}
                    className={`flex flex-col items-center gap-1 py-1.5 rounded-md text-[10px] font-medium cursor-pointer ${
                      theme === t.id
                        ? 'bg-slate-100 dark:bg-slate-900 text-slate-900 dark:text-slate-100 ring-1 ring-blue-500/70'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    <span className={`w-3.5 h-3.5 rounded-full ${t.dot}`} />
                    <span>{t.label}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={onLogout}
                className="w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium text-rose-600 dark:text-rose-400 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                Log Out ({sessionUser.traderId})
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 px-4 sm:px-6 lg:px-8 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E131D] flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="lg:hidden p-2 -ml-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0 truncate">
              <span className="text-slate-400 dark:text-slate-500 hidden sm:inline whitespace-nowrap">
                Workspace
              </span>
              <span className="text-slate-400 dark:text-slate-600 hidden sm:inline">/</span>
              <h1 className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {activeNavMeta.label}
              </h1>
              {state && (
                <span className="hidden md:inline text-xs text-slate-500 dark:text-slate-400 ml-2 whitespace-nowrap">
                  · {state.activeTradingAccount
                    ? `${brokerLabel(state.activeTradingAccount.broker)} ${state.activeTradingAccount.loginMasked}`
                    : 'No Account'}
                  {' · '}
                  Engine {state.status === 'running' ? 'Active' : state.status === 'halted' ? 'Halted' : 'Paused'}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {state && (
              <button
                type="button"
                onClick={() => void handleToggleBot()}
                disabled={busyAction === 'toggle-bot' || state.status === 'halted'}
                className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                  state.status === 'running'
                    ? 'border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800'
                    : 'bg-blue-600 text-white hover:bg-blue-700'
                }`}
              >
                {state.status === 'running' ? (
                  <>
                    <Pause className="w-3.5 h-3.5" />
                    Pause Bot
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" />
                    Start Bot
                  </>
                )}
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 pb-24 lg:pb-6 max-w-[1440px] w-full mx-auto">
          {activeTab === 'admin' && sessionUser.role === 'admin' ? (
            <AdminView />
          ) : loadError && !state ? (
            <div className="rounded-xl bg-white dark:bg-[#111827] border border-rose-500/40 p-6 text-sm text-rose-700 dark:text-rose-300">
              {loadError}
            </div>
          ) : !state || !accountsLoaded ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-28 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 animate-pulse"
                />
              ))}
            </div>
          ) : setupActive ? (
            <BrokerSetupGate
              brokers={state.brokers}
              existingAccount={state.activeTradingAccount}
              activeStrategy={state.activeStrategy}
              busy={busyAction === 'connect-account' || busyAction === 'toggle-bot'}
              onSaveAccount={(payload) => handleAddAccount(payload, false)}
              onReconnectAccount={(id, pw) => handleReconnectAccount(id, pw, false)}
              onSelectStrategy={async (strategyId) => {
                await handleUpdateStrategy({ activeStrategy: strategyId });
              }}
              onStartBot={handleLaunchBotFromGate}
              onBrowseDashboard={() => setSetupActive(false)}
            />
          ) : activeTab === 'overview' ? (
            <OverviewView
              state={state}
              isDark={isDark}
              busyAction={busyAction}
              onToggleBot={() => void handleToggleBot()}
              onManualOrder={(symbol, side, options) => void handleManualOrder(symbol, side, options)}
              onClosePosition={(id) => void handleClosePosition(id)}
              onFlattenAll={() => void handleFlattenAll()}
              onResetHalt={() => void handleResetHalt()}
              onChangeTimeframe={(tf) => void handleUpdateStrategy({ timeframe: tf })}
              onOpenConnect={() => openConnectModal('exness')}
              onReconfigureBroker={() => {
                setSetupActive(true);
              }}
              onUpdateRisk={(patch) => void handleUpdateRisk(patch)}
            />
          ) : activeTab === 'strategies' ? (
            <StrategiesView
              state={state}
              savedPresets={savedPresets}
              signedIn={Boolean(fbUser)}
              busyAction={busyAction}
              onUpdateStrategy={(patch) => void handleUpdateStrategy(patch)}
              onSavePreset={(name) => void handleSavePreset(name)}
              onLoadPreset={(preset) => void handleLoadPreset(preset)}
              onDeletePreset={(id) => void handleDeletePreset(id)}
              onSignIn={() => void handleCloudSignIn()}
            />
          ) : activeTab === 'backtest' ? (
            <BacktestView state={state} isDark={isDark} />
          ) : activeTab === 'risk' ? (
            <RiskView
              state={state}
              isAdmin={sessionUser.role === 'admin'}
              busyAction={busyAction}
              onUpdateRisk={(patch) => void handleUpdateRisk(patch)}
              onResetHalt={() => void handleResetHalt()}
              onFlattenAll={() => void handleFlattenAll()}
              onResetAccount={(bal) => void handleResetAccount(bal)}
            />
          ) : activeTab === 'brokerages' ? (
            <BrokeragesView
              state={state}
              isAdmin={sessionUser.role === 'admin'}
              accounts={linkedAccounts}
              busyAction={busyAction}
              onOpenConnect={openConnectModal}
              onOpenReconnect={openReconnectModal}
              onActivateAccount={(id) => void handleActivateAccount(id)}
              onRemoveAccount={(id) => void handleRemoveAccount(id)}
            />
          ) : (
            <LedgerView
              liveTrades={state.trades}
              archivedTrades={archivedTrades}
              signedIn={Boolean(fbUser)}
            />
          )}
        </main>

        {/* Thumb-friendly Mobile Bottom Navigation */}
        <nav
          aria-label="Mobile navigation"
          className="lg:hidden fixed bottom-0 left-0 right-0 z-30 h-16 bg-white/95 dark:bg-[#0A101D]/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 grid grid-cols-4 items-center px-1"
        >
          {(
            [
              { id: 'overview' as NavTab, label: 'Bot', icon: Activity },
              { id: 'strategies' as NavTab, label: 'Strategy', icon: Sliders },
              { id: 'brokerages' as NavTab, label: 'Broker', icon: Cable },
              { id: 'ledger' as NavTab, label: 'Trades', icon: BookOpen },
            ]
          ).map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSetupActive(false);
                  setActiveTab(item.id);
                }}
                className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-lg transition-colors cursor-pointer ${
                  active
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] font-semibold tracking-tight">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      <ConnectAccountModal
        open={connectModalOpen}
        initialBroker={connectInitialBroker}
        reconnectTarget={reconnectTarget}
        busy={busyAction === 'connect-account'}
        onClose={() => {
          setConnectModalOpen(false);
          setReconnectTarget(null);
        }}
        onSubmitAdd={async (payload, startAfterConnect) => {
          await handleAddAccount(payload, startAfterConnect);
        }}
        onSubmitReconnect={async (id, pw, startAfterConnect) => {
          await handleReconnectAccount(id, pw, startAfterConnect);
        }}
      />

      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-lg border text-xs font-medium shadow-lg transition-all ${
            toast.kind === 'ok'
              ? 'bg-white dark:bg-[#111827] border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
              : 'bg-white dark:bg-[#111827] border-rose-500/40 text-rose-700 dark:text-rose-300'
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
