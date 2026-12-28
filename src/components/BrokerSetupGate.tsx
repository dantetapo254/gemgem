import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Laptop,
  Lock,
  Monitor,
  Play,
  Smartphone,
} from 'lucide-react';
import type {
  BrokerId,
  BrokerStatusInfo,
  LinkedBrokerAccountSummary,
  StrategyId,
} from '../../shared/types.ts';
import { STRATEGY_CATALOG } from '../../shared/types.ts';
import { brokerLabel } from '../lib/format.ts';

type RuntimePlatform = 'mt5' | 'mt4' | 'api';
type HostDevice = 'windows' | 'android' | 'ios' | 'macos';

const MT_CAPABLE_BROKERS = new Set<BrokerId>([
  'exness',
  'deriv',
  'mt5',
  'mt4',
  'ic_markets',
  'pepperstone',
  'xm',
  'octafx',
]);

function detectDefaultDevice(): HostDevice {
  if (typeof navigator === 'undefined') return 'android';
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('android')) return 'android';
  if (ua.includes('iphone') || ua.includes('ipad') || ua.includes('ipod')) return 'ios';
  if (ua.includes('mac')) return 'macos';
  return 'windows';
}

function brokerInitials(id: BrokerId): string {
  const map: Partial<Record<BrokerId, string>> = {
    exness: 'ex',
    deriv: 'dv',
    mt5: 'M5',
    mt4: 'M4',
    ic_markets: 'IC',
    pepperstone: 'PP',
    xm: 'XM',
    octafx: 'OX',
    oanda: 'OA',
    binance: 'BN',
    bybit: 'BB',
    okx: 'OK',
    kraken: 'KR',
    coinbase: 'CB',
    interactive_brokers: 'IB',
  };
  return map[id] ?? id.slice(0, 2).toUpperCase();
}

interface BrokerSetupGateProps {
  brokers: BrokerStatusInfo[];
  existingAccount?: LinkedBrokerAccountSummary | null;
  activeStrategy: StrategyId;
  busy: boolean;
  onSaveAccount: (payload: {
    broker: BrokerId;
    login: string;
    server?: string;
    password?: string;
  }) => Promise<LinkedBrokerAccountSummary>;
  onReconnectAccount: (
    accountId: string,
    password: string,
  ) => Promise<LinkedBrokerAccountSummary>;
  onSelectStrategy: (strategyId: StrategyId) => Promise<void>;
  onStartBot: () => Promise<void>;
  onBrowseDashboard: () => void;
}

export function BrokerSetupGate({
  brokers,
  existingAccount,
  activeStrategy,
  busy,
  onSaveAccount,
  onSelectStrategy,
  onStartBot,
  onBrowseDashboard,
}: BrokerSetupGateProps) {
  const needsReconnect = false;
  const [step, setStep] = useState<1 | 2>(1);

  const selectableBrokers = useMemo(
    () => brokers.filter((b) => b.id !== 'paper'),
    [brokers],
  );

  const [selectedBroker, setSelectedBroker] = useState<BrokerId>(
    existingAccount?.broker && existingAccount.broker !== 'paper'
      ? existingAccount.broker
      : 'exness',
  );
  const [platform, setPlatform] = useState<RuntimePlatform>(() => {
    const initial =
      existingAccount?.broker && existingAccount.broker !== 'paper'
        ? existingAccount.broker
        : 'exness';
    if (initial === 'mt4') return 'mt4';
    return MT_CAPABLE_BROKERS.has(initial) ? 'mt5' : 'api';
  });
  const [hostDevice, setHostDevice] = useState<HostDevice>(() => detectDefaultDevice());
  const [login, setLogin] = useState(existingAccount?.loginMasked ?? '');
  const [server, setServer] = useState(existingAccount?.server ?? '');

  const [connectedAccount, setConnectedAccount] = useState<LinkedBrokerAccountSummary | null>(
    existingAccount ?? null,
  );
  const [chosenStrategy, setChosenStrategy] = useState<StrategyId>(activeStrategy);
  const [error, setError] = useState<string | null>(null);

  const handleBrokerChange = (nextBroker: BrokerId) => {
    setSelectedBroker(nextBroker);
    setError(null);
    if (nextBroker === 'mt4') setPlatform('mt4');
    else if (MT_CAPABLE_BROKERS.has(nextBroker)) setPlatform('mt5');
    else setPlatform('api');
  };

  const platformOptions: { id: RuntimePlatform; label: string }[] = useMemo(() => {
    if (MT_CAPABLE_BROKERS.has(selectedBroker)) {
      if (selectedBroker === 'deriv') {
        return [
          { id: 'mt5', label: 'MetaTrader 5 (MT5)' },
          { id: 'api', label: 'Deriv API (Options / Multipliers)' },
        ];
      }
      return [
        { id: 'mt5', label: 'MetaTrader 5 (MT5)' },
        { id: 'mt4', label: 'MetaTrader 4 (MT4)' },
      ];
    }
    return [{ id: 'api', label: 'Direct Exchange / Broker API' }];
  }, [selectedBroker]);

  const showServerField = platform === 'mt5' || platform === 'mt4';

  const handleLinkBroker = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (login.trim().length < 3) {
      setError('Enter your broker account ID or login.');
      return;
    }
    try {
      const saved = await onSaveAccount({
        broker: selectedBroker,
        login: login.trim(),
        ...(showServerField && server.trim() ? { server: server.trim() } : {}),
      });
      setConnectedAccount(saved);
      setStep(2);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to link broker account.');
    }
  };

  const handleActivateBot = async () => {
    setError(null);
    try {
      if (chosenStrategy !== activeStrategy) {
        await onSelectStrategy(chosenStrategy);
      }
      await onStartBot();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to activate bot.');
    }
  };

  const deviceOptions: { id: HostDevice; label: string; icon: typeof Monitor }[] = [
    { id: 'windows', label: 'Windows', icon: Monitor },
    { id: 'android', label: 'Android', icon: Smartphone },
    { id: 'ios', label: 'iOS', icon: Smartphone },
    { id: 'macos', label: 'macOS', icon: Laptop },
  ];

  return (
    <div className="max-w-xl mx-auto py-4 sm:py-8 space-y-5">
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {step === 2 && (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setStep(1);
              }}
              aria-label="Back to Link Broker"
              className="w-10 h-10 rounded-xl border border-slate-300 dark:border-slate-800 flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
          <div className="min-w-0">
            <h2 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100 truncate">
              {step === 1 ? 'Link Your Broker' : 'Activate Bot'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {step === 1
                ? 'Choose your broker, platform, and account details'
                : 'Final step · Confirm setup and start automated trading'}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onBrowseDashboard}
          className="text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 whitespace-nowrap cursor-pointer min-h-[40px] px-2"
        >
          Dashboard
        </button>
      </div>

      {step === 1 ? (
        <form
          onSubmit={(e) => void handleLinkBroker(e)}
          className="rounded-2xl bg-white dark:bg-[#0C1424] border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4"
        >
          {/* Broker Selector */}
          <div className="space-y-1.5">
            <label
              htmlFor="gate-broker"
              className="text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Broker
            </label>
            <div className="relative flex items-center">
              <span
                aria-hidden="true"
                className={`absolute left-3 w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-bold pointer-events-none ${
                  selectedBroker === 'exness'
                    ? 'bg-amber-400 text-slate-950'
                    : 'bg-blue-600/20 text-blue-500 dark:text-blue-400'
                }`}
              >
                {brokerInitials(selectedBroker)}
              </span>
              <select
                id="gate-broker"
                value={selectedBroker}
                disabled={needsReconnect}
                onChange={(e) => handleBrokerChange(e.target.value as BrokerId)}
                className="w-full min-h-[48px] pl-12 pr-4 text-sm font-medium rounded-xl border border-slate-300 dark:border-slate-700/80 bg-slate-50 dark:bg-[#131D31] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40 disabled:opacity-60"
              >
                {selectableBrokers.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Platform Selector */}
          <div className="space-y-1.5">
            <label
              htmlFor="gate-platform"
              className="text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Select your platform
            </label>
            <select
              id="gate-platform"
              value={platform}
              onChange={(e) => setPlatform(e.target.value as RuntimePlatform)}
              className="w-full min-h-[48px] px-4 text-sm font-medium rounded-xl border border-slate-300 dark:border-slate-700/80 bg-slate-50 dark:bg-[#131D31] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40"
            >
              {platformOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {/* 2x2 Device Selection Grid */}
          <div className="space-y-2">
            <span className="text-xs font-medium text-slate-700 dark:text-slate-300 block">
              Where the bot is running
            </span>
            <div className="grid grid-cols-2 gap-3">
              {deviceOptions.map((dev) => {
                const Icon = dev.icon;
                const active = hostDevice === dev.id;
                return (
                  <button
                    key={dev.id}
                    type="button"
                    onClick={() => setHostDevice(dev.id)}
                    className={`min-h-[68px] rounded-xl border flex flex-col items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                      active
                        ? 'border-blue-500 bg-blue-600/15 text-blue-600 dark:text-blue-400'
                        : 'border-slate-200 dark:border-slate-700/80 bg-slate-50 dark:bg-[#131D31] text-slate-600 dark:text-slate-300 hover:border-slate-400 dark:hover:border-slate-600'
                    }`}
                  >
                    <Icon className="w-5 h-5" />
                    <span className="text-xs font-semibold">{dev.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Broker Account ID */}
          <div className="space-y-1.5">
            <label
              htmlFor="gate-login"
              className="text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Broker Account ID
            </label>
            <input
              id="gate-login"
              type="text"
              value={login}
              disabled={needsReconnect}
              onChange={(e) => setLogin(e.target.value)}
              placeholder="e.g. 1112233"
              autoComplete="off"
              required={!needsReconnect}
              className="w-full min-h-[48px] px-4 text-sm font-mono rounded-xl border border-slate-300 dark:border-slate-700/80 bg-slate-50 dark:bg-[#131D31] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40 disabled:opacity-60"
            />
          </div>

          {/* Broker Server Name (shown for MT5 / MT4) */}
          {showServerField && (
            <div className="space-y-1.5">
              <label
                htmlFor="gate-server"
                className="text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Broker Server Name
              </label>
              <input
                id="gate-server"
                type="text"
                value={server}
                disabled={needsReconnect}
                onChange={(e) => setServer(e.target.value)}
                placeholder={
                  selectedBroker === 'deriv'
                    ? 'e.g. Deriv-Server'
                    : selectedBroker === 'exness'
                      ? 'e.g. Exness-MT5Real17'
                      : 'e.g. ICMarketsSC-Live'
                }
                autoComplete="off"
                className="w-full min-h-[48px] px-4 text-sm font-mono rounded-xl border border-slate-300 dark:border-slate-700/80 bg-slate-50 dark:bg-[#131D31] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40 disabled:opacity-60"
              />
            </div>
          )}

          <div className="flex items-start gap-2 rounded-xl bg-slate-100 dark:bg-[#131D31]/70 px-3.5 py-2.5 text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
            <Lock className="w-3.5 h-3.5 text-blue-500 shrink-0 mt-0.5" />
            <span>
              No trading password is required to link your broker account.
            </span>
          </div>

          {error && (
            <p className="text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-xl px-3.5 py-2.5">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full min-h-[48px] text-sm font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-500 active:scale-[0.99] transition-all cursor-pointer disabled:opacity-60"
          >
            {busy ? 'Linking Broker...' : 'Link Broker'}
          </button>
        </form>
      ) : (
        <div className="rounded-2xl bg-white dark:bg-[#0C1424] border border-slate-200 dark:border-slate-800 p-6 space-y-5">
          <div className="text-center space-y-1.5 pb-4 border-b border-slate-200 dark:border-slate-800">
            <h3 className="text-lg font-bold text-slate-900 dark:text-white">
              Final Step: Activate Bot
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {connectedAccount
                ? `${brokerLabel(connectedAccount.broker)} ${connectedAccount.loginMasked}${connectedAccount.server ? ` · ${connectedAccount.server}` : ''} linked successfully.`
                : 'Broker account ready. Start your automated trading engine.'}
            </p>
          </div>

          <ul className="space-y-2.5 text-sm text-slate-700 dark:text-slate-300">
            <li className="flex items-center gap-2.5">
              <Check className="w-4 h-4 text-emerald-500 shrink-0" />
              <span>Real-time Multi-Pair Market Scanning</span>
            </li>
            <li className="flex items-center gap-2.5">
              <Check className="w-4 h-4 text-emerald-500 shrink-0" />
              <span>Automated Risk Engine & Drawdown Circuit Breaker</span>
            </li>
            <li className="flex items-center gap-2.5">
              <Check className="w-4 h-4 text-emerald-500 shrink-0" />
              <span>Hard Stop-Loss & Take-Profit Order Protection</span>
            </li>
          </ul>

          <div className="space-y-1.5 pt-1">
            <label
              htmlFor="gate-strategy"
              className="text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Active Strategy
            </label>
            <select
              id="gate-strategy"
              value={chosenStrategy}
              onChange={(e) => setChosenStrategy(e.target.value as StrategyId)}
              className="w-full min-h-[48px] px-4 text-sm rounded-xl border border-slate-300 dark:border-slate-700/80 bg-slate-50 dark:bg-[#131D31] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40"
            >
              {STRATEGY_CATALOG.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.category})
                </option>
              ))}
            </select>
          </div>

          {error && (
            <p className="text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-xl px-3.5 py-2.5">
              {error}
            </p>
          )}

          <button
            type="button"
            onClick={() => void handleActivateBot()}
            disabled={busy}
            className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 text-sm font-semibold rounded-xl bg-blue-600 text-white hover:bg-blue-500 active:scale-[0.99] transition-all cursor-pointer disabled:opacity-60"
          >
            <Play className="w-4 h-4" />
            {busy ? 'Activating...' : 'Activate Bot'}
          </button>
        </div>
      )}
    </div>
  );
}
