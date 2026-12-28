import { useMemo, useState } from 'react';
import {
  Check,
  KeyRound,
  Lock,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import type {
  BotStatePayload,
  BrokerId,
  LinkedBrokerAccountSummary,
} from '../../shared/types.ts';
import { testBrokerConnection } from '../lib/api.ts';
import { brokerLabel, formatDateTime } from '../lib/format.ts';
import { Mt5EaBridgeCard } from './Mt5EaBridgeCard.tsx';

interface BrokeragesViewProps {
  state: BotStatePayload;
  isAdmin: boolean;
  accounts: LinkedBrokerAccountSummary[];
  busyAction: string | null;
  onOpenConnect: (broker?: BrokerId) => void;
  onOpenReconnect: (account: LinkedBrokerAccountSummary) => void;
  onActivateAccount: (accountId: string) => void;
  onRemoveAccount: (accountId: string) => void;
}

interface ConnectivityReport {
  broker: BrokerId;
  reachable: boolean;
  configured: boolean;
  mode: 'paper' | 'testnet' | 'live';
  latencyMs: number;
  message: string;
}

export function BrokeragesView({
  state,
  isAdmin,
  accounts,
  busyAction,
  onOpenConnect,
  onOpenReconnect,
  onActivateAccount,
  onRemoveAccount,
}: BrokeragesViewProps) {
  const [testing, setTesting] = useState<BrokerId | null>(null);
  const [reports, setReports] = useState<Partial<Record<BrokerId, ConnectivityReport>>>({});
  const [assetFilter, setAssetFilter] = useState<'all' | 'crypto' | 'forex' | 'metal'>('all');
  const [search, setSearch] = useState('');

  const availableBrokers = useMemo(
    () => state.brokers.filter((b) => b.id !== 'paper'),
    [state.brokers],
  );

  const filteredBrokers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return availableBrokers.filter((b) => {
      if (assetFilter !== 'all' && !b.supportedClasses.includes(assetFilter)) return false;
      if (q && !`${b.name} ${b.type} ${b.id}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [availableBrokers, assetFilter, search]);

  const activeAccount = accounts.find((a) => a.isActive) ?? null;

  const runTest = async (broker: BrokerId) => {
    setTesting(broker);
    try {
      const res = await testBrokerConnection(broker);
      setReports((prev) => ({ ...prev, [broker]: res }));
    } catch (err) {
      setReports((prev) => ({
        ...prev,
        [broker]: {
          broker,
          reachable: false,
          configured: false,
          mode: 'paper',
          latencyMs: 0,
          message: err instanceof Error ? err.message : 'Connection test failed.',
        },
      }));
    } finally {
      setTesting(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* User's Connected Trading Accounts */}
      <div className="rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              My Trading Accounts
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Connect any Exness, Deriv, MetaTrader, or exchange account using your broker and account ID. No trading password required.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onOpenConnect(activeAccount?.broker ?? 'exness')}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Trading Account
          </button>
        </div>

        {accounts.length === 0 ? (
          <div className="px-5 py-10 text-center space-y-3">
            <div className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-blue-600/10 text-blue-600 dark:text-blue-400">
              <KeyRound className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                No trading account connected yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Add your Exness, Deriv, MT5, or other broker account ID to unlock automated trading and manual execution.
              </p>
            </div>
            <div className="flex items-center justify-center gap-2 pt-1 flex-wrap">
              <button
                type="button"
                onClick={() => onOpenConnect('exness')}
                className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Connect Exness
              </button>
              <button
                type="button"
                onClick={() => onOpenConnect('deriv')}
                className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Connect Deriv
              </button>
              <button
                type="button"
                onClick={() => onOpenConnect('mt5')}
                className="px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Connect MT5
              </button>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {accounts.map((acc) => (
              <div
                key={acc.id}
                className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {brokerLabel(acc.broker)}
                    </span>
                    <span className="text-xs font-mono text-slate-600 dark:text-slate-300">
                      {acc.loginMasked}
                      {acc.server ? ` · ${acc.server}` : ''}
                    </span>
                    {acc.isActive && !acc.needsReconnect && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                        <Check className="w-3.5 h-3.5" />
                        Active for Bot
                      </span>
                    )}
                    {acc.needsReconnect && (
                      <span className="text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                        Password Re-entry Needed
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {acc.bridgeConfigured ? 'Live bridge enabled' : 'Execution desk ready (connect server bridge for live fills)'}
                    {' · '}
                    Added {formatDateTime(acc.createdAt)}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  {acc.needsReconnect ? (
                    <button
                      type="button"
                      onClick={() => onOpenReconnect(acc)}
                      className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-amber-600 text-white hover:bg-amber-700 cursor-pointer"
                    >
                      Re-enter Password
                    </button>
                  ) : !acc.isActive ? (
                    <button
                      type="button"
                      onClick={() => onActivateAccount(acc.id)}
                      disabled={busyAction === `activate-${acc.id}`}
                      className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer disabled:opacity-60"
                    >
                      Use for Bot
                    </button>
                  ) : null}

                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => void runTest(acc.broker)}
                      disabled={testing === acc.broker}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-60"
                    >
                      {testing === acc.broker ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <PlugZap className="w-3.5 h-3.5" />
                      )}
                      Test
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => onRemoveAccount(acc.id)}
                    disabled={busyAction === `remove-${acc.id}`}
                    aria-label={`Remove ${brokerLabel(acc.broker)} account`}
                    className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:border-rose-500/40 cursor-pointer disabled:opacity-60"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Free MT5 Expert Advisor (EA) HTTP Bridge — Admin Only */}
      {isAdmin && <Mt5EaBridgeCard />}

      {/* Security note */}
      <div className="px-4 py-3 rounded-xl bg-slate-100/80 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 flex items-center gap-2.5 text-xs text-slate-600 dark:text-slate-400">
        <Lock className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
        <span>
          Traders only need their broker and account ID — no trading account password is required to add an account.
        </span>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-0.5 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 w-fit">
          {(
            [
              { id: 'all', label: `All (${availableBrokers.length})` },
              { id: 'crypto', label: 'Crypto' },
              { id: 'forex', label: 'Forex & CFDs' },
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
            placeholder="Filter broker (Exness, Deriv, MT5...)"
            className="pl-8 pr-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 w-full sm:w-64 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
          />
        </div>
      </div>

      {/* Brokerage Directory Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {filteredBrokers.map((broker) => {
          const linkedCount = accounts.filter((a) => a.broker === broker.id).length;
          const isCurrentActive = activeAccount?.broker === broker.id;
          const report = reports[broker.id];
          return (
            <div
              key={broker.id}
              className={`p-5 rounded-xl border flex flex-col justify-between gap-4 ${
                isCurrentActive
                  ? 'bg-blue-600/5 border-blue-600 dark:border-blue-500'
                  : 'bg-white dark:bg-[#111827] border-slate-200 dark:border-slate-800'
              }`}
            >
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">{broker.type}</p>
                    <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                      {broker.name}
                    </h3>
                  </div>
                  {isCurrentActive && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 dark:text-blue-400 shrink-0">
                      <Check className="w-3.5 h-3.5" />
                      Active
                    </span>
                  )}
                </div>

                <div className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  <span>{linkedCount > 0 ? `${linkedCount} linked` : 'Not connected'}</span>
                  <span className="mx-1.5 text-slate-400">·</span>
                  <span
                    className={
                      broker.configured
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-slate-500 dark:text-slate-400'
                    }
                  >
                    {broker.configured ? 'Live Bridge' : 'Ready'}
                  </span>
                </div>

                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Markets: {broker.supportedClasses.join(', ')}
                </div>

                {report && (
                  <div
                    className={`p-2.5 rounded-lg text-[11px] border ${
                      report.reachable
                        ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300'
                        : 'border-amber-500/30 bg-amber-500/5 text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    <p className="font-medium">
                      {report.reachable ? 'Reachable' : 'Standby'} · {report.latencyMs}ms
                    </p>
                    <p className="mt-0.5 opacity-90">{report.message}</p>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => onOpenConnect(broker.id)}
                  className="flex-1 px-3 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap cursor-pointer"
                >
                  {linkedCount > 0 ? 'Add Another' : 'Connect Account'}
                </button>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => void runTest(broker.id)}
                    disabled={testing === broker.id}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                  >
                    {testing === broker.id ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <PlugZap className="w-3.5 h-3.5" />
                    )}
                    Test
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
