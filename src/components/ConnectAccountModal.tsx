import { useEffect, useState } from 'react';
import { Eye, EyeOff, Lock, X } from 'lucide-react';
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
    payload: { broker: BrokerId; login: string; password: string },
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
  onSubmitReconnect,
}: ConnectAccountModalProps) {
  const [broker, setBroker] = useState<BrokerId>('exness');
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setPassword('');
    setShowPassword(false);
    if (reconnectTarget) {
      setBroker(reconnectTarget.broker);
      setLogin(reconnectTarget.loginMasked);
    } else {
      setBroker(initialBroker && initialBroker !== 'paper' ? initialBroker : 'exness');
      setLogin('');
    }
  }, [open, initialBroker, reconnectTarget]);

  if (!open) return null;

  const isReconnect = Boolean(reconnectTarget);

  const submitWithOption = async (startAfterConnect: boolean) => {
    setError(null);
    if (!isReconnect && login.trim().length < 3) {
      setError('Enter your trading account login ID or username.');
      return;
    }
    if (password.length < 4) {
      setError('Enter your trading account password.');
      return;
    }
    try {
      if (reconnectTarget) {
        await onSubmitReconnect(reconnectTarget.id, password, startAfterConnect);
      } else {
        await onSubmitAdd({ broker, login: login.trim(), password }, startAfterConnect);
      }
      setPassword('');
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
              {isReconnect ? `Reconnect ${brokerLabel(broker)}` : 'Connect Trading Account'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {isReconnect
                ? `Re-enter the password for ${reconnectTarget?.loginMasked}.`
                : 'Enter only your trading account login and password to use the bot.'}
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
              disabled={isReconnect}
              onChange={(e) => setBroker(e.target.value as BrokerId)}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40 disabled:opacity-60"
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
              Trading Account Login
            </label>
            <input
              id="connect-login"
              type="text"
              value={login}
              disabled={isReconnect}
              onChange={(e) => setLogin(e.target.value)}
              placeholder={
                broker === 'exness'
                  ? 'e.g. 40129811 or account email'
                  : broker === 'deriv'
                    ? 'e.g. CR1234567 or account email'
                    : 'Account number, ID, or username'
              }
              autoComplete="off"
              required={!isReconnect}
              className="w-full px-3.5 py-2.5 text-sm font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40 disabled:opacity-60"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="connect-password"
              className="text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Trading Account Password
            </label>
            <div className="relative">
              <input
                id="connect-password"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter trading account password"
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
              Your password is encrypted on the server and never shown again. No API keys or extra secrets are required.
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
              {busy
                ? 'Starting...'
                : isReconnect
                  ? 'Reconnect & Start Bot'
                  : 'Connect & Start Bot'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
