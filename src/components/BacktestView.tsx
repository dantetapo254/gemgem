import { useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Play, RefreshCw } from 'lucide-react';
import type {
  BacktestResult,
  BotStatePayload,
  StrategyId,
  Timeframe,
} from '../../shared/types.ts';
import { INSTRUMENTS, STRATEGY_CATALOG } from '../../shared/types.ts';
import { executeBacktest } from '../lib/api.ts';
import {
  feedLabel,
  formatCurrency,
  formatDateTime,
  formatPct,
  formatPrice,
  strategyLabel,
} from '../lib/format.ts';

interface BacktestViewProps {
  state: BotStatePayload;
  isDark: boolean;
}

const TIMEFRAMES: Timeframe[] = ['5m', '15m', '1h', '4h'];

export function BacktestView({ state, isDark }: BacktestViewProps) {
  const [symbol, setSymbol] = useState(state.watchlist[0] || 'BTCUSDT');
  const [strategyId, setStrategyId] = useState<StrategyId>(state.activeStrategy);
  const [timeframe, setTimeframe] = useState<Timeframe>(state.timeframe === '1m' ? '15m' : state.timeframe);
  const [initialCapital, setInitialCapital] = useState(25000);
  const [bars, setBars] = useState(320);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BacktestResult | null>(null);

  const handleRun = async () => {
    setRunning(true);
    setError(null);
    try {
      const res = await executeBacktest({ symbol, strategyId, timeframe, initialCapital, bars });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backtest failed.');
    } finally {
      setRunning(false);
    }
  };

  const gridStroke = isDark ? '#1E293B' : '#E2E8F0';
  const axisTick = isDark ? '#94A3B8' : '#64748B';
  const tooltipBg = isDark ? '#0F172A' : '#FFFFFF';
  const tooltipBorder = isDark ? '#334155' : '#CBD5E1';

  return (
    <div className="space-y-6">
      {/* Configuration Toolbar */}
      <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-4 items-end">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Market</label>
            <select
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            >
              {INSTRUMENTS.map((inst) => (
                <option key={inst.symbol} value={inst.symbol}>
                  {inst.symbol}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5 lg:col-span-2">
            <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Strategy</label>
            <select
              value={strategyId}
              onChange={(e) => setStrategyId(e.target.value as StrategyId)}
              className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            >
              {STRATEGY_CATALOG.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Timeframe</label>
            <select
              value={timeframe}
              onChange={(e) => setTimeframe(e.target.value as Timeframe)}
              className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            >
              {TIMEFRAMES.map((tf) => (
                <option key={tf} value={tf}>
                  {tf}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-slate-600 dark:text-slate-400">
              Capital / Bars
            </label>
            <div className="flex gap-1.5">
              <input
                type="number"
                min={1000}
                step={1000}
                value={initialCapital}
                onChange={(e) => setInitialCapital(Math.max(1000, Number(e.target.value) || 25000))}
                aria-label="Initial capital"
                className="w-1/2 px-2 py-2 text-xs font-mono tabular-nums rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              />
              <input
                type="number"
                min={120}
                max={500}
                step={20}
                value={bars}
                onChange={(e) => setBars(Math.min(500, Math.max(120, Number(e.target.value) || 300)))}
                aria-label="Bar count"
                className="w-1/2 px-2 py-2 text-xs font-mono tabular-nums rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleRun()}
            disabled={running}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            {running ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            {running ? 'Running...' : 'Run Backtest'}
          </button>
        </div>

        <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
          Simulates exact live risk policy: {state.risk.riskPerTradePct}% risk/trade · 1:{state.risk.rewardToRisk} target · {state.risk.atrStopMultiplier}× ATR stop · {state.risk.slippageBps} bps slippage · {state.risk.commissionPct}% fee.
        </p>

        {error && (
          <p className="mt-3 text-xs text-rose-600 dark:text-rose-400">{error}</p>
        )}
      </div>

      {!result ? (
        <div className="rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 px-6 py-16 text-center">
          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
            No backtest results loaded yet
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md mx-auto">
            Choose a symbol, strategy, and bar window above, then run the simulation to inspect equity growth, drawdown, profit factor, and every trade fill.
          </p>
        </div>
      ) : (
        <>
          {/* Summary KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Net Return</p>
              <p
                className={`mt-2 text-2xl font-semibold font-mono tabular-nums ${
                  result.netReturnPct >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {formatPct(result.netReturnPct)}
              </p>
              <p className="mt-1 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Final {formatCurrency(result.finalEquity)}
              </p>
            </div>

            <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Profit Factor</p>
              <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {result.profitFactor.toFixed(2)}
              </p>
              <p className="mt-1 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Sharpe {result.sharpeRatio.toFixed(2)} · Exp {result.expectancyR >= 0 ? '+' : ''}
                {result.expectancyR.toFixed(2)}R
              </p>
            </div>

            <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Win Rate</p>
              <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {result.winRatePct.toFixed(1)}%
              </p>
              <p className="mt-1 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {result.winningTrades}W / {result.losingTrades}L ({result.totalTrades} trades)
              </p>
            </div>

            <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Max Drawdown</p>
              <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-rose-600 dark:text-rose-400">
                -{result.maxDrawdownPct.toFixed(2)}%
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {feedLabel(result.feedSource)} · {result.barsEvaluated} bars
              </p>
            </div>
          </div>

          {/* Equity Curve Chart */}
          <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Simulated Equity Curve
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {result.symbol} · {strategyLabel(result.strategyId)} · {result.timeframe}
                </p>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Avg Win {formatCurrency(result.avgWinUsd)} · Avg Loss -{formatCurrency(result.avgLossUsd)}
              </span>
            </div>
            <div className="h-[260px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={result.equityCurve} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="btFill" x1="0" y1="0" x2="0" y2="1">
                      <stop
                        offset="5%"
                        stopColor={result.netReturnPct >= 0 ? '#16A34A' : '#DC2626'}
                        stopOpacity={0.22}
                      />
                      <stop
                        offset="95%"
                        stopColor={result.netReturnPct >= 0 ? '#16A34A' : '#DC2626'}
                        stopOpacity={0}
                      />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />
                  <XAxis
                    dataKey="time"
                    tickFormatter={(v) => new Date(Number(v)).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                    tick={{ fill: axisTick, fontSize: 11, fontFamily: 'IBM Plex Mono' }}
                    axisLine={false}
                    tickLine={false}
                    minTickGap={40}
                  />
                  <YAxis
                    orientation="right"
                    domain={['auto', 'auto']}
                    tick={{ fill: axisTick, fontSize: 11, fontFamily: 'IBM Plex Mono' }}
                    axisLine={false}
                    tickLine={false}
                    width={72}
                    tickFormatter={(v) => `$${Math.round(Number(v)).toLocaleString()}`}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: tooltipBg,
                      border: `1px solid ${tooltipBorder}`,
                      borderRadius: '8px',
                      fontSize: '12px',
                      fontFamily: 'IBM Plex Mono',
                    }}
                    labelFormatter={(v) => formatDateTime(Number(v))}
                    formatter={(val) => [formatCurrency(Number(val)), 'Equity']}
                  />
                  <Area
                    type="monotone"
                    dataKey="equity"
                    stroke={result.netReturnPct >= 0 ? '#16A34A' : '#DC2626'}
                    strokeWidth={2}
                    fill="url(#btFill)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Simulated Trades Table */}
          <div className="rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Simulated Trades ({result.trades.length})
              </h3>
            </div>
            {result.trades.length === 0 ? (
              <div className="px-5 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                No signals triggered inside this candle window under the current thresholds.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                      <th className="text-left font-medium px-5 py-3">Closed</th>
                      <th className="text-left font-medium px-3 py-3">Side</th>
                      <th className="text-right font-medium px-3 py-3">Entry</th>
                      <th className="text-right font-medium px-3 py-3">Exit</th>
                      <th className="text-left font-medium px-3 py-3">Reason</th>
                      <th className="text-right font-medium px-3 py-3">Fees</th>
                      <th className="text-right font-medium px-5 py-3">Net P&L</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {result.trades.slice(0, 40).map((t) => (
                      <tr key={t.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-5 py-3 font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                          {formatDateTime(t.closedAt)}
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
                        <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {formatPrice(t.entryPrice, t.symbol)}
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {formatPrice(t.exitPrice, t.symbol)}
                        </td>
                        <td className="px-3 py-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                          {t.exitReason}
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {formatCurrency(t.fees)}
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
        </>
      )}
    </div>
  );
}
