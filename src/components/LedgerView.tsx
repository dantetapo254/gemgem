import { useMemo, useState } from 'react';
import { Download, Search } from 'lucide-react';
import type { ClosedTrade } from '../../shared/types.ts';
import {
  brokerLabel,
  formatCurrency,
  formatDateTime,
  formatPrice,
  strategyLabel,
} from '../lib/format.ts';

interface LedgerViewProps {
  liveTrades: ClosedTrade[];
  archivedTrades: ClosedTrade[];
  signedIn: boolean;
}

export function LedgerView({ liveTrades, archivedTrades, signedIn }: LedgerViewProps) {
  const [search, setSearch] = useState('');
  const [sideFilter, setSideFilter] = useState<'ALL' | 'LONG' | 'SHORT'>('ALL');
  const [outcomeFilter, setOutcomeFilter] = useState<'ALL' | 'WIN' | 'LOSS'>('ALL');

  const combined = useMemo(() => {
    const map = new Map<string, ClosedTrade>();
    for (const t of liveTrades) map.set(t.id, t);
    for (const t of archivedTrades) {
      if (!map.has(t.id)) map.set(t.id, t);
    }
    return Array.from(map.values()).sort((a, b) => b.closedAt - a.closedAt);
  }, [liveTrades, archivedTrades]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return combined.filter((t) => {
      if (sideFilter !== 'ALL' && t.side !== sideFilter) return false;
      if (outcomeFilter === 'WIN' && t.realizedPnl <= 0) return false;
      if (outcomeFilter === 'LOSS' && t.realizedPnl > 0) return false;
      if (term) {
        const hay = `${t.symbol} ${t.strategyId} ${t.broker} ${t.exitReason}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });
  }, [combined, search, sideFilter, outcomeFilter]);

  const totalPnl = filtered.reduce((s, t) => s + t.realizedPnl, 0);
  const totalFees = filtered.reduce((s, t) => s + t.fees, 0);
  const wins = filtered.filter((t) => t.realizedPnl > 0).length;
  const winRate = filtered.length > 0 ? (wins / filtered.length) * 100 : 0;

  const exportCsv = () => {
    const headers = [
      'ID',
      'Symbol',
      'Broker',
      'Strategy',
      'Side',
      'Quantity',
      'Entry',
      'Exit',
      'StopLoss',
      'TakeProfit',
      'RealizedPnL',
      'RMultiple',
      'Fees',
      'ExitReason',
      'ClosedAt',
    ];
    const rows = filtered.map((t) => [
      t.id,
      t.symbol,
      t.broker,
      t.strategyId,
      t.side,
      t.quantity,
      t.entryPrice,
      t.exitPrice,
      t.stopLoss,
      t.takeProfit,
      t.realizedPnl.toFixed(2),
      t.rMultiple.toFixed(2),
      t.fees.toFixed(2),
      `"${t.exitReason.replace(/"/g, '""')}"`,
      new Date(t.closedAt).toISOString(),
    ]);
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `kestrel-desk-trades-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Ledger Summary Row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Filtered Net P&L</p>
          <p
            className={`mt-2 text-2xl font-semibold font-mono tabular-nums ${
              totalPnl >= 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {formatCurrency(totalPnl, true)}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {filtered.length} trade{filtered.length === 1 ? '' : 's'}
          </p>
        </div>

        <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Win Rate</p>
          <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {filtered.length > 0 ? `${winRate.toFixed(1)}%` : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {wins} profitable · {filtered.length - wins} losing
          </p>
        </div>

        <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Total Commissions</p>
          <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {formatCurrency(totalFees)}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {signedIn ? `Cloud sync active (${archivedTrades.length} archived)` : 'Session only (sign in to archive)'}
          </p>
        </div>
      </div>

      {/* Filters & Export */}
      <div className="rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search symbol or reason..."
                className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 w-52 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
              />
            </div>
            <div className="flex items-center gap-0.5 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
              {(['ALL', 'LONG', 'SHORT'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSideFilter(s)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                    sideFilter === s
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-0.5 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
              {(['ALL', 'WIN', 'LOSS'] as const).map((o) => (
                <button
                  key={o}
                  type="button"
                  onClick={() => setOutcomeFilter(o)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                    outcomeFilter === o
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {o}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={exportCsv}
            disabled={filtered.length === 0}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        </div>

        {filtered.length === 0 ? (
          <div className="px-6 py-14 text-center text-sm text-slate-500 dark:text-slate-400">
            No closed trades match your current filters. As positions hit targets, stops, or manual exits, every fill is recorded here.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="text-left font-medium px-5 py-3">Closed</th>
                  <th className="text-left font-medium px-3 py-3">Symbol</th>
                  <th className="text-left font-medium px-3 py-3">Side</th>
                  <th className="text-left font-medium px-3 py-3">Strategy</th>
                  <th className="text-left font-medium px-3 py-3">Broker</th>
                  <th className="text-right font-medium px-3 py-3">Entry</th>
                  <th className="text-right font-medium px-3 py-3">Exit</th>
                  <th className="text-left font-medium px-3 py-3">Exit Reason</th>
                  <th className="text-right font-medium px-5 py-3">Net P&L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {filtered.map((t) => (
                  <tr key={t.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-5 py-3 font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {formatDateTime(t.closedAt)}
                    </td>
                    <td className="px-3 py-3 font-mono font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {t.symbol}
                    </td>
                    <td
                      className={`px-3 py-3 font-semibold whitespace-nowrap ${
                        t.side === 'LONG'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {t.side}
                    </td>
                    <td className="px-3 py-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {strategyLabel(t.strategyId)}
                    </td>
                    <td className="px-3 py-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {brokerLabel(t.broker)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {formatPrice(t.entryPrice, t.symbol)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {formatPrice(t.exitPrice, t.symbol)}
                    </td>
                    <td className="px-3 py-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {t.exitReason}
                    </td>
                    <td
                      className={`px-5 py-3 text-right font-mono tabular-nums font-medium whitespace-nowrap ${
                        t.realizedPnl >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {formatCurrency(t.realizedPnl, true)} ({t.rMultiple >= 0 ? '+' : ''}
                      {t.rMultiple.toFixed(2)}R)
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
