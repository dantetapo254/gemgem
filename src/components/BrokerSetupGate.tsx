import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  Lock,
  Play,
  Search,
} from 'lucide-react';
import type {
  BrokerId,
  BrokerStatusInfo,
  LinkedBrokerAccountSummary,
  StrategyId,
} from '../../shared/types.ts';
import { STRATEGY_CATALOG } from '../../shared/types.ts';
import { brokerLabel } from '../lib/format.ts';

interface BrokerSetupGateProps {
  brokers: BrokerStatusInfo[];
  existingAccount?: LinkedBrokerAccountSummary | null;
  activeStrategy: StrategyId;
  busy: boolean;
  onSaveAccount: (payload: {
    broker: BrokerId;
    login: string;
    password: string;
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
  onReconnectAccount,
  onSelectStrategy,
  onStartBot,
  onBrowseDashboard,
}: BrokerSetupGateProps) {
  const needsReconnect = Boolean(existingAccount?.needsReconnect);
  const [step, setStep] = useState<1 | 2 | 3>(needsReconnect ? 2 : 1);
  const [selectedBroker, setSelectedBroker] = useState<BrokerId>(
    existingAccount?.broker && existingAccount.broker !== 'paper'
      ? existingAccount.broker
      : 'exness',
  );
  const [assetFilter, setAssetFilter] = useState<'all' | 'forex' | 'crypto' | 'metal'>('all');
  const [search, setSearch] = useState('');

  const [login, setLogin] = useState(existingAccount?.loginMasked ?? '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [connectedAccount, setConnectedAccount] = useState<LinkedBrokerAccountSummary | null>(
    existingAccount && !existingAccount.needsReconnect ? existingAccount : null,
  );
  const [chosenStrategy, setChosenStrategy] = useState<StrategyId>(activeStrategy);
  const [error, setError] = useState<string | null>(null);

  const selectableBrokers = useMemo(
    () => brokers.filter((b) => b.id !== 'paper'),
    [brokers],
  );

  const filteredBrokers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return selectableBrokers.filter((b) => {
      if (assetFilter !== 'all' && !b.supportedClasses.includes(assetFilter)) return false;
      if (q && !`${b.name} ${b.type} ${b.id}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [selectableBrokers, assetFilter, search]);

  const handleChooseBroker = (brokerId: BrokerId) => {
    setSelectedBroker(brokerId);
    setError(null);
    if (!needsReconnect) {
      setLogin('');
      setPassword('');
    }
    setStep(2);
  };

  const handleSaveCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!needsReconnect && login.trim().length < 3) {
      setError('Enter your trading account login ID or username.');
      return;
    }
    if (password.length < 4) {
      setError('Enter your trading account password.');
      return;
    }
    try {
      const saved =
        needsReconnect && existingAccount
          ? await onReconnectAccount(existingAccount.id, password)
          : await onSaveAccount({
              broker: selectedBroker,
              login: login.trim(),
              password,
            });
      setConnectedAccount(saved);
      setPassword('');
      setStep(3);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save account details.');
    }
  };

  const handleLaunchBot = async () => {
    setError(null);
    try {
      if (chosenStrategy !== activeStrategy) {
        await onSelectStrategy(chosenStrategy);
      }
      await onStartBot();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start the bot.');
    }
  };

  const steps = [
    { num: 1 as const, label: 'Choose Broker' },
    { num: 2 as const, label: 'Enter Login Details' },
    { num: 3 as const, label: 'Start Bot' },
  ];

  return (
    <div className="max-w-4xl mx-auto py-4 sm:py-8 space-y-6">
      {/* Header & Step Progress */}
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              {step === 1
                ? 'Choose Your Broker'
                : step === 2
                  ? `Sign In to ${brokerLabel(selectedBroker)}`
                  : 'Ready to Start Bot'}
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
              {step === 1
                ? 'Select the brokerage platform where you want the bot to trade.'
                : step === 2
                  ? 'Enter only your trading account login and password. No API keys required.'
                  : 'Confirm your connected account and strategy, then launch automated trading.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onBrowseDashboard}
            className="text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 whitespace-nowrap self-start sm:self-auto cursor-pointer"
          >
            Preview Dashboard First
          </button>
        </div>

        {/* 3-Step Indicator */}
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          {steps.map((s) => {
            const done = step > s.num;
            const current = step === s.num;
            return (
              <div
                key={s.num}
                className={`px-3.5 py-2.5 rounded-xl border flex items-center gap-2.5 transition-colors ${
                  current
                    ? 'bg-blue-600/10 border-blue-600 dark:border-blue-500 text-blue-700 dark:text-blue-300'
                    : done
                      ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                      : 'bg-white dark:bg-[#111827] border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400'
                }`}
              >
                <span
                  className={`w-5 h-5 rounded-full text-[11px] font-bold flex items-center justify-center shrink-0 ${
                    current
                      ? 'bg-blue-600 text-white'
                      : done
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {done ? <Check className="w-3 h-3" /> : s.num}
                </span>
                <span className="text-xs font-semibold truncate">{s.label}</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Step 1: Broker Picker */}
      {step === 1 && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-0.5 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 w-fit">
              {(
                [
                  { id: 'all', label: `All (${selectableBrokers.length})` },
                  { id: 'forex', label: 'Forex & CFDs' },
                  { id: 'crypto', label: 'Crypto' },
                  { id: 'metal', label: 'Metals' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setAssetFilter(tab.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    assetFilter === tab.id
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search Exness, Deriv, MT5..."
                className="pl-8 pr-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 w-full sm:w-64 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {filteredBrokers.map((broker) => (
              <button
                key={broker.id}
                type="button"
                onClick={() => handleChooseBroker(broker.id)}
                className="group text-left p-4 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 hover:border-blue-600 dark:hover:border-blue-500 hover:bg-blue-600/5 transition-colors flex flex-col justify-between gap-3 cursor-pointer"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {broker.name}
                    </h3>
                    <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors shrink-0" />
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {broker.type}
                  </p>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Markets: {broker.supportedClasses.join(', ')}
                </p>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Step 2: Login & Password Form */}
      {step === 2 && (
        <div className="max-w-lg mx-auto rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 p-6 space-y-5">
          <div className="flex items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Selected Broker</p>
              <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {brokerLabel(selectedBroker)}
              </p>
            </div>
            {!needsReconnect && (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setStep(1);
                }}
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Change Broker
              </button>
            )}
          </div>

          <form onSubmit={(e) => void handleSaveCredentials(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="setup-login"
                className="text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Trading Account Login
              </label>
              <input
                id="setup-login"
                type="text"
                value={login}
                disabled={needsReconnect}
                onChange={(e) => setLogin(e.target.value)}
                placeholder={
                  selectedBroker === 'exness'
                    ? 'e.g. 40129811 or account email'
                    : selectedBroker === 'deriv'
                      ? 'e.g. CR1234567 or account email'
                      : 'Account number, ID, or username'
                }
                autoComplete="off"
                required={!needsReconnect}
                className="w-full px-3.5 py-2.5 text-sm font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40 disabled:opacity-60"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="setup-password"
                className="text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Trading Account Password
              </label>
              <div className="relative">
                <input
                  id="setup-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your trading account password"
                  autoComplete="new-password"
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

            <div className="flex items-start gap-2 rounded-lg bg-slate-100 dark:bg-slate-800/60 px-3 py-2.5 text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
              <Lock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
              <span>
                Your password is encrypted on the server and never shown again. You can switch brokers or add more accounts anytime.
              </span>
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
              {busy ? 'Saving Details...' : 'Continue to Start Bot'}
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        </div>
      )}

      {/* Step 3: Confirm & Start Bot */}
      {step === 3 && connectedAccount && (
        <div className="max-w-xl mx-auto rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 p-6 space-y-5">
          <div className="flex items-center justify-between gap-3 p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
            <div>
              <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                Trading Account Connected
              </p>
              <p className="text-base font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                {brokerLabel(connectedAccount.broker)}{' '}
                <span className="font-mono text-sm font-normal text-slate-600 dark:text-slate-300">
                  {connectedAccount.loginMasked}
                </span>
              </p>
            </div>
            <Check className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          </div>

          <div className="space-y-2">
            <label
              htmlFor="setup-strategy"
              className="text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Select Starting Strategy
            </label>
            <select
              id="setup-strategy"
              value={chosenStrategy}
              onChange={(e) => setChosenStrategy(e.target.value as StrategyId)}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40"
            >
              {STRATEGY_CATALOG.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.category})
                </option>
              ))}
            </select>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {STRATEGY_CATALOG.find((s) => s.id === chosenStrategy)?.summary}
            </p>
          </div>

          {error && (
            <p className="text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
              {error}
            </p>
          )}

          <div className="flex flex-col sm:flex-row items-center gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => void handleLaunchBot()}
              disabled={busy}
              className="w-full sm:flex-1 inline-flex items-center justify-center gap-2 py-3 text-sm font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 transition-colors cursor-pointer disabled:opacity-60"
            >
              <Play className="w-4 h-4" />
              {busy ? 'Starting Bot...' : 'Start Bot Now'}
            </button>
            <button
              type="button"
              onClick={() => setStep(1)}
              disabled={busy}
              className="w-full sm:w-auto px-4 py-3 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              Switch Broker
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
