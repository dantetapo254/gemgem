import { useEffect, useState } from 'react';
import { Lock, X } from 'lucide-react';
import type { BrokerId, LinkedBrokerAccountSummary } from '../../shared/types.ts';
import { brokerLabel } from '../lib/format.ts';

const CONNECTABLE_BROKERS: { id: BrokerId; group: string }[] = [
  { id: 'exness', group: 'Forex & CFDs' },
  { id: 'deriv', group: 'Synthetics & FX' },
  { id: 'mt5', group: 'MetaTrader 5' },
  { id: 'mt4', group: 'MetaTrader 4' },
  { id: 'ic_markets', group: 'Forex & CFDs' },
  { id: 'pepperstone', group: 'Forex & CFDs' },
  { id: 'xm', group: 'Forex & CFDs' },
  { id: 'octafx', group: 'Forex & CFDs' },
  { id: 'oanda', group: 'Forex & CFDs' },
  { id: 'binance', group: 'Crypto' },
  { id: 'bybit', group: 'Crypto' },
  { id: 'okx', group: 'Crypto' },
  { id: 'kraken', group: 'Crypto' },
  { id: 'coinbase', group: 'Crypto' },
  { id: 'interactive_brokers', group: 'Multi-Asset' },
];

interface ConnectAccountModalProps {
  open: boolean;
  initialBroker?: BrokerId;
  reconnectTarget?: LinkedBrokerAccountSummary | null;
  busy: boolean;
  onClose: () => void;
  onSubmitAdd: (
    payload: { broker: BrokerId; login: string; server?: string; password?: string },
    startAfterConnect?: boolean,
  ) => Promise<void>;
  onSubmitReconnect: (
    accountId: string,
    password: string,
    startAfterConnect?: boolean,
  ) => Promise<void>;
}

export function ConnectAccountModal({
  open,
  initialBroker,
  reconnectTarget,
  busy,
  onClose,
  onSubmitAdd,
}: ConnectAccountModalProps) {
  const [broker, setBroker] = useState<BrokerId>('exness');
  const [login, setLogin] = useState('');
  const [server, setServer] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (reconnectTarget) {
      setBroker(reconnectTarget.broker);
      setLogin(reconnectTarget.loginMasked);
      setServer(reconnectTarget.server ?? '');
    } else {
      setBroker(initialBroker && initialBroker !== 'paper' ? initialBroker : 'exness');
      setLogin('');
      setServer('');
    }
  }, [open, initialBroker, reconnectTarget]);

  if (!open) return null;

  const submitWithOption = async (startAfterConnect: boolean) => {
    setError(null);
    if (login.trim().length < 3) {
      setError('Enter your trading account login ID or username.');
      return;
    }
    try {
      await onSubmitAdd(
        { broker, login: login.trim(), ...(server.trim() ? { server: server.trim() } : {}) },
        startAfterConnect,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save trading account.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitWithOption(true);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/65 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Connect Trading Account
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Select your broker and enter your account ID — no trading password required.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="connect-broker"
              className="text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Broker Platform
            </label>
            <select
              id="connect-broker"
              value={broker}
              onChange={(e) => setBroker(e.target.value as BrokerId)}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40"
            >
              {CONNECTABLE_BROKERS.map((b) => (
                <option key={b.id} value={b.id}>
                  {brokerLabel(b.id)} — {b.group}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="connect-login"
              className="text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Trading Account ID / Login
            </label>
            <input
              id="connect-login"
              type="text"
              value={login}
              onChange={(e) => setLogin(e.target.value)}
              placeholder={
                broker === 'exness'
                  ? 'e.g. 40129811 or account email'
                  : broker === 'deriv'
                    ? 'e.g. CR1234567 or account email'
                    : 'Account number, ID, or username'
              }
              autoComplete="off"
              required
              className="w-full px-3.5 py-2.5 text-sm font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40"
            />
          </div>

          {['mt5', 'mt4', 'exness', 'deriv', 'ic_markets', 'pepperstone', 'xm', 'octafx'].includes(broker) && (
            <div className="space-y-1.5">
              <label
                htmlFor="connect-server"
                className="text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Broker Server (optional)
              </label>
              <input
                id="connect-server"
                type="text"
                value={server}
                onChange={(e) => setServer(e.target.value)}
                placeholder={
                  broker === 'deriv'
                    ? 'e.g. Deriv-Server'
                    : broker === 'exness'
                      ? 'e.g. Exness-MT5Real'
                      : 'e.g. ICMarketsSC-Live'
                }
                autoComplete="off"
                className="w-full px-3.5 py-2.5 text-sm font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40"
              />
            </div>
          )}

          <div className="flex items-start gap-2 rounded-lg bg-slate-100 dark:bg-slate-800/60 px-3 py-2.5 text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
            <Lock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
            <span>
              No trading password is needed or stored here. Your broker terminal handles order authorization directly.
            </span>
          </div>

          {error && (
            <p className="text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800 flex-wrap">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void submitWithOption(false)}
              disabled={busy}
              className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-60"
            >
              Save Only
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 transition-colors cursor-pointer disabled:opacity-60"
            >
              {busy ? 'Starting...' : 'Connect & Start Bot'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
