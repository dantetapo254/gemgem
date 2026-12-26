import { useEffect, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowDownRight, ArrowUpRight, KeyRound, RefreshCw, ShieldAlert } from 'lucide-react';
import type { BotStatePayload, Candle, FeedSource, Timeframe } from '../../shared/types.ts';
import { calcEMA, calcSMA, calcStdDev } from '../../shared/strategies.ts';
import { fetchCandles } from '../lib/api.ts';
import {
  brokerLabel,
  feedLabel,
  formatCurrency,
  formatPct,
  formatPrice,
  formatShortTime,
  formatTime,
  strategyLabel,
} from '../lib/format.ts';

interface OverviewViewProps {
  state: BotStatePayload;
  isDark: boolean;
  busyAction: string | null;
  onManualOrder: (symbol: string, side: 'LONG' | 'SHORT') => void;
  onClosePosition: (id: string) => void;
  onFlattenAll: () => void;
  onResetHalt: () => void;
  onChangeTimeframe: (tf: Timeframe) => void;
  onOpenConnect: () => void;
}

const TIMEFRAMES: Timeframe[] = ['1m', '5m', '15m', '1h', '4h'];

export function OverviewView({
  state,
  isDark,
  busyAction,
  onManualOrder,
  onClosePosition,
  onFlattenAll,
  onResetHalt,
  onChangeTimeframe,
  onOpenConnect,
}: OverviewViewProps) {
  const [selectedSymbol, setSelectedSymbol] = useState<string>(state.watchlist[0] || 'BTCUSDT');
  const [candles, setCandles] = useState<Candle[]>([]);
  const [feedSource, setFeedSource] = useState<FeedSource>('market_sim');
  const [loadingChart, setLoadingChart] = useState(true);

  useEffect(() => {
    if (!state.watchlist.includes(selectedSymbol) && state.watchlist.length > 0) {
      setSelectedSymbol(state.watchlist[0]);
    }
  }, [state.watchlist, selectedSymbol]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await fetchCandles(selectedSymbol, state.timeframe, 120);
        if (!active) return;
        setCandles(res.candles);
        setFeedSource(res.source);
      } catch {
        // Keep last valid series on transient failure
      } finally {
        if (active) setLoadingChart(false);
      }
    };
    setLoadingChart(true);
    void load();
    const timer = setInterval(() => void load(), 10_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [selectedSymbol, state.timeframe]);

  const activeQuote = state.quotes.find((q) => q.symbol === selectedSymbol);
  const activePos = state.positions.find((p) => p.symbol === selectedSymbol);
  const activeSignal = state.signals.find((s) => s.symbol === selectedSymbol);

  const chartData = useMemo(() => {
    if (candles.length === 0) return [];
    const closes = candles.map((c) => c.close);
    const emaFast = calcEMA(closes, state.strategyParams.ema_adx_trend.fastEma);
    const emaSlow = calcEMA(closes, state.strategyParams.ema_adx_trend.slowEma);
    const bbMid = calcSMA(closes, state.strategyParams.rsi_bollinger_mr.bbPeriod);
    const bbStd = calcStdDev(closes, state.strategyParams.rsi_bollinger_mr.bbPeriod);

    return candles.slice(-72).map((c, idx, arr) => {
      const fullIdx = candles.length - arr.length + idx;
      return {
        label: formatShortTime(c.time),
        close: c.close,
        fast: Number.isFinite(emaFast[fullIdx]) ? emaFast[fullIdx] : null,
        slow: Number.isFinite(emaSlow[fullIdx]) ? emaSlow[fullIdx] : null,
        bbUpper:
          Number.isFinite(bbMid[fullIdx]) && Number.isFinite(bbStd[fullIdx])
            ? bbMid[fullIdx] + bbStd[fullIdx] * state.strategyParams.rsi_bollinger_mr.bbStdDev
            : null,
        bbLower:
          Number.isFinite(bbMid[fullIdx]) && Number.isFinite(bbStd[fullIdx])
            ? bbMid[fullIdx] - bbStd[fullIdx] * state.strategyParams.rsi_bollinger_mr.bbStdDev
            : null,
      };
    });
  }, [candles, state.strategyParams]);

  const priceDomain = useMemo<[number, number]>(() => {
    if (chartData.length === 0) return [0, 1];
    const vals: number[] = [];
    for (const d of chartData) {
      vals.push(d.close);
      if (d.fast) vals.push(d.fast);
      if (d.slow) vals.push(d.slow);
    }
    if (activePos) {
      vals.push(activePos.stopLoss, activePos.takeProfit);
    }
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const pad = Math.max((max - min) * 0.12, max * 0.002);
    return [min - pad, max + pad];
  }, [chartData, activePos]);

  const gridStroke = isDark ? '#1E293B' : '#E2E8F0';
  const axisTick = isDark ? '#94A3B8' : '#64748B';
  const tooltipBg = isDark ? '#0F172A' : '#FFFFFF';
  const tooltipBorder = isDark ? '#334155' : '#CBD5E1';

  const account = state.account;
  const closedTradesCount = state.trades.length;
  const winCount = state.trades.filter((t) => t.realizedPnl > 0).length;
  const winRate = closedTradesCount > 0 ? (winCount / closedTradesCount) * 100 : null;

  return (
    <div className="space-y-6">
      {/* Risk Halt Banner (only when circuit breaker triggered) */}
      {account.haltReason && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-xl border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200">
          <div className="flex items-start gap-3">
            <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <div className="text-sm">
              <p className="font-semibold">Automated Risk Circuit Breaker Active</p>
              <p className="text-amber-700 dark:text-amber-300 mt-0.5">{account.haltReason}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onResetHalt}
            disabled={busyAction === 'reset-halt'}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-amber-600 text-white hover:bg-amber-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            Clear Halt & Reset Daily Baseline
          </button>
        </div>
      )}

      {/* Trading Account Required Banner */}
      {(!state.activeTradingAccount || state.activeTradingAccount.needsReconnect) && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-xl border border-blue-500/40 bg-blue-600/5 text-slate-900 dark:text-slate-100">
          <div className="flex items-start gap-3">
            <KeyRound className="w-5 h-5 shrink-0 mt-0.5 text-blue-600 dark:text-blue-400" />
            <div className="text-sm">
              <p className="font-semibold">
                {state.activeTradingAccount?.needsReconnect
                  ? 'Re-enter Trading Account Password'
                  : 'Connect a Trading Account to Use the Bot'}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
                {state.activeTradingAccount?.needsReconnect
                  ? `Re-enter your password for ${brokerLabel(state.activeTradingAccount.broker)} (${state.activeTradingAccount.loginMasked}) to resume automated trading.`
                  : 'Add your Exness, Deriv, MetaTrader, or exchange account using only your login and password.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenConnect}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {state.activeTradingAccount?.needsReconnect ? 'Reconnect Account' : 'Connect Account'}
          </button>
        </div>
      )}

      {/* Primary KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Account Equity</p>
          <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {formatCurrency(account.equity)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {state.activeTradingAccount
              ? `${brokerLabel(state.activeTradingAccount.broker)} · ${state.activeTradingAccount.loginMasked}`
              : 'No account connected'}
          </p>
        </div>

        <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Session Daily P&L</p>
          <p
            className={`mt-2 text-2xl font-semibold font-mono tabular-nums ${
              account.dailyPnl >= 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {formatCurrency(account.dailyPnl, true)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {formatPct(account.dailyPnlPct)} · Limit -{state.risk.maxDailyLossPct.toFixed(1)}%
          </p>
        </div>

        <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Open Exposure & Risk</p>
          <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {account.openRiskPct.toFixed(2)}%
          </p>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {state.positions.length}/{state.risk.maxOpenPositions} positions · {formatCurrency(account.openExposureUsd)}
          </p>
        </div>

        <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Drawdown & Win Rate</p>
          <p className="mt-2 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {account.currentDrawdownPct.toFixed(2)}%
          </p>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            Max {state.risk.maxDrawdownPct.toFixed(1)}% · Win rate {winRate !== null ? `${winRate.toFixed(0)}%` : '—'}
          </p>
        </div>
      </div>

      {/* Main Chart & Signal Side Panel */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        <div className="xl:col-span-8 flex flex-col p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div className="space-y-1">
              <div className="flex items-center gap-3 flex-wrap">
                <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100 font-mono tabular-nums">
                  {selectedSymbol}
                </h2>
                {activeQuote && (
                  <span className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {formatPrice(activeQuote.price, selectedSymbol)}
                  </span>
                )}
                {activeQuote && (
                  <span
                    className={`inline-flex items-center gap-0.5 text-xs font-medium font-mono tabular-nums ${
                      activeQuote.change24hPct >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {activeQuote.change24hPct >= 0 ? (
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    ) : (
                      <ArrowDownRight className="w-3.5 h-3.5" />
                    )}
                    {formatPct(activeQuote.change24hPct)}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {strategyLabel(state.activeStrategy)} · {state.timeframe} · {feedLabel(feedSource)}
              </p>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex items-center gap-0.5 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
                {TIMEFRAMES.map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => onChangeTimeframe(tf)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      state.timeframe === tf
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {tf}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() =>
                  !state.activeTradingAccount || state.activeTradingAccount.needsReconnect
                    ? onOpenConnect()
                    : onManualOrder(selectedSymbol, 'LONG')
                }
                disabled={busyAction === 'manual'}
                className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
              >
                Open Long
              </button>
              <button
                type="button"
                onClick={() =>
                  !state.activeTradingAccount || state.activeTradingAccount.needsReconnect
                    ? onOpenConnect()
                    : onManualOrder(selectedSymbol, 'SHORT')
                }
                disabled={busyAction === 'manual'}
                className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-rose-600 text-white hover:bg-rose-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
              >
                Open Short
              </button>
            </div>
          </div>

          {/* Watchlist selector bar */}
          <div className="flex items-center gap-1.5 overflow-x-auto py-3">
            {state.quotes
              .filter((q) => state.watchlist.includes(q.symbol))
              .map((q) => {
                const isSelected = q.symbol === selectedSymbol;
                return (
                  <button
                    key={q.symbol}
                    type="button"
                    onClick={() => setSelectedSymbol(q.symbol)}
                    className={`flex items-center gap-2 px-3 py-1.5 text-xs rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      isSelected
                        ? 'border-blue-600 bg-blue-600/10 text-blue-700 dark:text-blue-300 font-semibold'
                        : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <span className="font-mono">{q.symbol}</span>
                    <span
                      className={`font-mono tabular-nums ${
                        q.change24hPct >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {formatPct(q.change24hPct)}
                    </span>
                  </button>
                );
              })}
          </div>

          {/* Interactive Recharts Price & Indicator Chart */}
          <div className="h-[310px] w-full mt-1">
            {loadingChart && chartData.length === 0 ? (
              <div className="h-full w-full flex items-center justify-center text-sm text-slate-500 dark:text-slate-400 gap-2">
                <RefreshCw className="w-4 h-4 animate-spin" />
                Loading market candles...
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="priceFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#2563EB" stopOpacity={isDark ? 0.28 : 0.16} />
                      <stop offset="95%" stopColor="#2563EB" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />
                  <XAxis
                    dataKey="label"
                    tick={{ fill: axisTick, fontSize: 11, fontFamily: 'IBM Plex Mono' }}
                    axisLine={false}
                    tickLine={false}
                    minTickGap={28}
                  />
                  <YAxis
                    domain={priceDomain}
                    orientation="right"
                    tick={{ fill: axisTick, fontSize: 11, fontFamily: 'IBM Plex Mono' }}
                    axisLine={false}
                    tickLine={false}
                    width={72}
                    tickFormatter={(v) => formatPrice(Number(v), selectedSymbol)}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: tooltipBg,
                      border: `1px solid ${tooltipBorder}`,
                      borderRadius: '8px',
                      fontSize: '12px',
                      fontFamily: 'IBM Plex Mono',
                    }}
                    formatter={(val, name) => {
                      const labelMap: Record<string, string> = {
                        close: 'Price',
                        fast: `EMA ${state.strategyParams.ema_adx_trend.fastEma}`,
                        slow: `EMA ${state.strategyParams.ema_adx_trend.slowEma}`,
                        bbUpper: 'BB Upper',
                        bbLower: 'BB Lower',
                      };
                      return [formatPrice(Number(val), selectedSymbol), labelMap[String(name)] ?? String(name)];
                    }}
                  />
                  {state.activeStrategy === 'rsi_bollinger_mr' && (
                    <>
                      <Line
                        type="monotone"
                        dataKey="bbUpper"
                        stroke="#64748B"
                        strokeDasharray="4 4"
                        dot={false}
                        strokeWidth={1.2}
                        isAnimationActive={false}
                      />
                      <Line
                        type="monotone"
                        dataKey="bbLower"
                        stroke="#64748B"
                        strokeDasharray="4 4"
                        dot={false}
                        strokeWidth={1.2}
                        isAnimationActive={false}
                      />
                    </>
                  )}
                  <Area
                    type="monotone"
                    dataKey="close"
                    stroke="#2563EB"
                    strokeWidth={2}
                    fill="url(#priceFill)"
                    isAnimationActive={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="fast"
                    stroke="#16A34A"
                    dot={false}
                    strokeWidth={1.4}
                    isAnimationActive={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="slow"
                    stroke="#D97706"
                    dot={false}
                    strokeWidth={1.4}
                    isAnimationActive={false}
                  />
                  {activePos && (
                    <>
                      <ReferenceLine
                        y={activePos.stopLoss}
                        stroke="#DC2626"
                        strokeDasharray="4 3"
                        label={{
                          value: `SL ${formatPrice(activePos.stopLoss, selectedSymbol)}`,
                          fill: '#DC2626',
                          fontSize: 10,
                          position: 'insideTopLeft',
                        }}
                      />
                      <ReferenceLine
                        y={activePos.takeProfit}
                        stroke="#16A34A"
                        strokeDasharray="4 3"
                        label={{
                          value: `TP ${formatPrice(activePos.takeProfit, selectedSymbol)}`,
                          fill: '#16A34A',
                          fontSize: 10,
                          position: 'insideBottomLeft',
                        }}
                      />
                    </>
                  )}
                </ComposedChart>
              </ResponsiveContainer>
            )}
          </div>

          {/* Active Signal Rationale */}
          {activeSignal && (
            <div className="mt-4 pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <div className="text-slate-600 dark:text-slate-300">
                <span
                  className={`font-semibold mr-2 ${
                    activeSignal.direction === 'LONG'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : activeSignal.direction === 'SHORT'
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {activeSignal.direction}
                </span>
                <span>{activeSignal.reason}</span>
              </div>
              <div className="font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                SL {formatPrice(activeSignal.stopLoss, selectedSymbol)} · TP {formatPrice(activeSignal.takeProfit, selectedSymbol)}
              </div>
            </div>
          )}
        </div>

        {/* Right Column: Live Equity Curve & Activity */}
        <div className="xl:col-span-4 flex flex-col gap-6">
          <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 flex flex-col">
            <div className="flex items-baseline justify-between mb-3">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Equity Curve</h3>
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                Peak {formatCurrency(account.peakEquity)}
              </span>
            </div>
            <div className="h-[155px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={state.equityCurve} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="eqFill" x1="0" y1="0" x2="0" y2="1">
                      <stop
                        offset="5%"
                        stopColor={account.equity >= account.startingBalance ? '#16A34A' : '#DC2626'}
                        stopOpacity={0.22}
                      />
                      <stop
                        offset="95%"
                        stopColor={account.equity >= account.startingBalance ? '#16A34A' : '#DC2626'}
                        stopOpacity={0}
                      />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />
                  <YAxis
                    hide
                    domain={['dataMin - 25', 'dataMax + 25']}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: tooltipBg,
                      border: `1px solid ${tooltipBorder}`,
                      borderRadius: '8px',
                      fontSize: '12px',
                      fontFamily: 'IBM Plex Mono',
                    }}
                    labelFormatter={(label) => formatTime(Number(label))}
                    formatter={(value) => [formatCurrency(Number(value)), 'Equity']}
                  />
                  <Area
                    type="monotone"
                    dataKey="equity"
                    stroke={account.equity >= account.startingBalance ? '#16A34A' : '#DC2626'}
                    strokeWidth={1.8}
                    fill="url(#eqFill)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
              <div className="flex justify-between items-center">
                <span className="text-slate-500 dark:text-slate-400">Daily Loss Buffer</span>
                <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                  {account.dailyLossUtilizationPct.toFixed(0)}% used
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    account.dailyLossUtilizationPct >= 80
                      ? 'bg-rose-500'
                      : account.dailyLossUtilizationPct >= 50
                        ? 'bg-amber-500'
                        : 'bg-blue-600'
                  }`}
                  style={{ width: `${Math.min(100, account.dailyLossUtilizationPct)}%` }}
                />
              </div>
            </div>
          </div>

          <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 flex-1 flex flex-col">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">
              Recent Activity
            </h3>
            <div className="space-y-2.5 overflow-y-auto max-h-[195px] pr-1">
              {state.events.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">No executions recorded yet.</p>
              ) : (
                state.events.slice(0, 12).map((ev) => (
                  <div
                    key={ev.id}
                    className="pb-2.5 border-b border-slate-100 dark:border-slate-800/80 last:border-b-0 last:pb-0 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2 text-slate-500 dark:text-slate-400 mb-0.5">
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        {ev.symbol ?? ev.type.replace(/_/g, ' ')}
                      </span>
                      <span className="font-mono tabular-nums">{formatTime(ev.time)}</span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-400 leading-relaxed">{ev.message}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Open Positions Table */}
      <div className="rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Open Positions
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {state.positions.length} active · Managed by automated ATR stops and trailing ratchets
            </p>
          </div>
          {state.positions.length > 0 && (
            <button
              type="button"
              onClick={onFlattenAll}
              disabled={busyAction === 'flatten'}
              className="px-3.5 py-1.5 text-xs font-semibold rounded-lg border border-rose-500/40 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              Close All Positions
            </button>
          )}
        </div>
        {state.positions.length === 0 ? (
          <div className="px-5 py-10 text-center text-sm text-slate-500 dark:text-slate-400">
            No open positions right now. Start the bot to scan setups automatically, or open a sized trade above.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="text-left font-medium px-5 py-3">Symbol</th>
                  <th className="text-left font-medium px-3 py-3">Side</th>
                  <th className="text-left font-medium px-3 py-3">Broker</th>
                  <th className="text-right font-medium px-3 py-3">Size</th>
                  <th className="text-right font-medium px-3 py-3">Entry</th>
                  <th className="text-right font-medium px-3 py-3">Mark</th>
                  <th className="text-right font-medium px-3 py-3">Stop / Target</th>
                  <th className="text-right font-medium px-3 py-3">Unrealized P&L</th>
                  <th className="text-right font-medium px-5 py-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {state.positions.map((pos) => (
                  <tr
                    key={pos.id}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="px-5 py-3 font-mono font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {pos.symbol}
                    </td>
                    <td
                      className={`px-3 py-3 font-semibold whitespace-nowrap ${
                        pos.side === 'LONG'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {pos.side}
                    </td>
                    <td className="px-3 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {brokerLabel(pos.broker)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {pos.quantity}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {formatPrice(pos.entryPrice, pos.symbol)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {formatPrice(pos.currentPrice, pos.symbol)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatPrice(pos.stopLoss, pos.symbol)} / {formatPrice(pos.takeProfit, pos.symbol)}
                      {pos.trailingActive ? ' (Trail)' : ''}
                    </td>
                    <td
                      className={`px-3 py-3 text-right font-mono tabular-nums font-medium whitespace-nowrap ${
                        pos.unrealizedPnl >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {formatCurrency(pos.unrealizedPnl, true)} ({pos.rMultiple >= 0 ? '+' : ''}
                      {pos.rMultiple.toFixed(2)}R)
                    </td>
                    <td className="px-5 py-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onClosePosition(pos.id)}
                        className="px-2.5 py-1 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                      >
                        Close
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Live Strategy Scanner Table */}
      <div className="rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Live Signal Scanner
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Evaluating {strategyLabel(state.activeStrategy)} on {state.timeframe} candles across {state.watchlist.length} markets
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                <th className="text-left font-medium px-5 py-3">Symbol</th>
                <th className="text-left font-medium px-3 py-3">Signal</th>
                <th className="text-right font-medium px-3 py-3">Price</th>
                <th className="text-right font-medium px-3 py-3">ATR Stop</th>
                <th className="text-right font-medium px-3 py-3">Target</th>
                <th className="text-left font-medium px-5 py-3">Rationale</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {state.signals.map((sig) => (
                <tr
                  key={sig.symbol}
                  onClick={() => setSelectedSymbol(sig.symbol)}
                  className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors cursor-pointer"
                >
                  <td className="px-5 py-3 font-mono font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {sig.symbol}
                  </td>
                  <td
                    className={`px-3 py-3 font-semibold whitespace-nowrap ${
                      sig.direction === 'LONG'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : sig.direction === 'SHORT'
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {sig.direction}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                    {formatPrice(sig.entryPrice, sig.symbol)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    {formatPrice(sig.stopLoss, sig.symbol)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    {formatPrice(sig.takeProfit, sig.symbol)}
                  </td>
                  <td className="px-5 py-3 text-slate-600 dark:text-slate-400 max-w-md truncate">
                    {sig.reason}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
