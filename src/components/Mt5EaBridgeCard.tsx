import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  RefreshCw,
  Terminal,
} from 'lucide-react';
import {
  downloadMt5EaScript,
  fetchMt5EaStatus,
  rotateMt5EaToken,
  type Mt5EaBridgeStatus,
} from '../lib/api.ts';

export function Mt5EaBridgeCard() {
  const [status, setStatus] = useState<Mt5EaBridgeStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revealToken, setRevealToken] = useState(false);
  const [copiedField, setCopiedField] = useState<'url' | 'token' | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [rotating, setRotating] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const data = await fetchMt5EaStatus();
      setStatus(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load MT5 bridge status.');
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    const id = window.setInterval(() => {
      void loadStatus();
    }, 5000);
    return () => window.clearInterval(id);
  }, [loadStatus]);

  const copyText = async (value: string, field: 'url' | 'token') => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 1800);
    } catch {
      setError('Clipboard access unavailable. Select and copy manually.');
    }
  };

  const handleDownload = async () => {
    setDownloading(true);
    setError(null);
    try {
      await downloadMt5EaScript();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download KestrelBridge.mq5.');
    } finally {
      setDownloading(false);
    }
  };

  const handleRotate = async () => {
    setRotating(true);
    setError(null);
    try {
      const updated = await rotateMt5EaToken();
      setStatus(updated);
      setRevealToken(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to rotate bridge token.');
    } finally {
      setRotating(false);
    }
  };

  const maskedToken = status?.token
    ? `${'•'.repeat(20)}${status.token.slice(-6)}`
    : '••••••••••••••••';

  return (
    <div className="rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <Terminal className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              MT5 Expert Advisor (Free Bridge)
            </h2>
            <span
              className={`inline-flex items-center gap-1.5 text-[11px] font-semibold ${
                status?.online
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  status?.online ? 'bg-emerald-500' : 'bg-slate-400 dark:bg-slate-600'
                }`}
              />
              {status?.online ? 'Connected' : 'Waiting for EA'}
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Zero-cost HTTP polling bridge for Windows &amp; Linux/Wine MetaTrader 5. No DLLs or third-party cloud gateways required.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleDownload()}
          disabled={downloading}
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
        >
          {downloading ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Download className="w-3.5 h-3.5" />
          )}
          Download KestrelBridge.mq5
        </button>
      </div>

      <div className="p-5 space-y-4">
        {status?.online && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3.5 rounded-lg bg-emerald-500/5 border border-emerald-500/25">
            <div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">MT5 Account</p>
              <p className="text-xs font-mono font-semibold text-slate-900 dark:text-slate-100 mt-0.5 truncate">
                {status.accountLogin ?? 'Active'}
              </p>
              {status.server && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {status.server}
                </p>
              )}
            </div>
            <div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Balance</p>
              <p className="text-xs font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                {status.balance !== null
                  ? `${status.balance.toFixed(2)} ${status.currency ?? ''}`.trim()
                  : '—'}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">Equity</p>
              <p className="text-xs font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                {status.equity !== null
                  ? `${status.equity.toFixed(2)} ${status.currency ?? ''}`.trim()
                  : '—'}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">EA Positions</p>
              <p className="text-xs font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                {status.openTickets}
                {status.lastLatencyMs !== null ? ` · ${status.lastLatencyMs}ms` : ''}
              </p>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
              Server URL (add to MT5 WebRequest allowlist)
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={status?.serverUrl ?? ''}
                placeholder="Loading..."
                className="flex-1 min-w-0 px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/70 text-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                onClick={() => status?.serverUrl && void copyText(status.serverUrl, 'url')}
                disabled={!status?.serverUrl}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
              >
                {copiedField === 'url' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
              Bridge Token (paste into <span className="font-mono">InpBridgeToken</span>)
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={revealToken ? (status?.token ?? '') : maskedToken}
                className="flex-1 min-w-0 px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/70 text-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                onClick={() => setRevealToken((prev) => !prev)}
                aria-label={revealToken ? 'Hide bridge token' : 'Reveal bridge token'}
                className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
              >
                {revealToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => status?.token && void copyText(status.token, 'token')}
                disabled={!status?.token}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
              >
                {copiedField === 'token' ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => void handleRotate()}
                disabled={rotating || Boolean(status?.envManaged)}
                title={
                  status?.envManaged
                    ? 'Token is managed via MT5_BRIDGE_TOKEN environment variable'
                    : 'Generate a new bridge token'
                }
                aria-label="Rotate bridge token"
                className="p-2 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${rotating ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>
        </div>

        <ol className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1 text-xs text-slate-600 dark:text-slate-400">
          <li className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900/50 border border-slate-200/80 dark:border-slate-800">
            <p className="font-semibold text-slate-900 dark:text-slate-100">1. Install the EA</p>
            <p className="mt-1">
              Download <span className="font-mono">KestrelBridge.mq5</span>, copy it into MT5&apos;s <span className="font-mono">MQL5/Experts</span> folder, and click Compile in MetaEditor.
            </p>
          </li>
          <li className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900/50 border border-slate-200/80 dark:border-slate-800">
            <p className="font-semibold text-slate-900 dark:text-slate-100">2. Allow WebRequest</p>
            <p className="mt-1">
              In MT5 go to <span className="font-medium text-slate-800 dark:text-slate-200">Tools → Options → Expert Advisors</span>, enable WebRequest, and add the Server URL above.
            </p>
          </li>
          <li className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900/50 border border-slate-200/80 dark:border-slate-800">
            <p className="font-semibold text-slate-900 dark:text-slate-100">3. Attach &amp; Paste Token</p>
            <p className="mt-1">
              Enable Algo Trading, attach <span className="font-mono">KestrelBridge</span> to any chart, paste the Bridge Token into <span className="font-mono">InpBridgeToken</span>, and click OK.
            </p>
          </li>
        </ol>

        {error && (
          <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>
        )}
      </div>
    </div>
  );
}
