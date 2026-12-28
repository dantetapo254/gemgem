import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Minus,
  Pause,
  Play,
  Plus,
  ShieldAlert,
  X,
  Zap,
} from 'lucide-react';
import type { BotStatePayload, RiskConfig, Timeframe } from '../../shared/types.ts';
import { getInstrument, roundTo } from '../../shared/types.ts';
import {
  brokerLabel,
  formatCurrency,
  formatPct,
  formatPrice,
  strategyLabel,
} from '../lib/format.ts';

interface OverviewViewProps {
  state: BotStatePayload;
  isDark: boolean;
  busyAction: string | null;
  onToggleBot: () => void;
  onManualOrder: (
    symbol: string,
    side: 'LONG' | 'SHORT',
    options?: { quantity?: number; riskPct?: number; stopLoss?: number; takeProfit?: number },
  ) => void;
  onClosePosition: (id: string) => void;
  onFlattenAll: () => void;
  onResetHalt: () => void;
  onChangeTimeframe: (tf: Timeframe) => void;
  onOpenConnect: () => void;
  onReconfigureBroker: () => void;
  onUpdateRisk?: (patch: Partial<RiskConfig>) => void;
}

const LOT_PRESETS = [0.01, 0.05, 0.1, 0.5, 1.0];

function displayLotSize(symbol: string, quantity: number, explicitLot?: number): string {
  if (typeof explicitLot === 'number' && Number.isFinite(explicitLot) && explicitLot > 0) {
    return explicitLot.toFixed(2);
  }
  const spec = getInstrument(symbol);
  if (spec?.assetClass === 'forex') return Math.max(0.01, quantity / 100_000).toFixed(2);
  if (spec?.assetClass === 'metal') return Math.max(0.01, quantity / 100).toFixed(2);
  return Math.max(0.01, quantity).toFixed(2);
}

export function OverviewView({
  state,
  busyAction,
  onToggleBot,
  onManualOrder,
  onClosePosition,
  onFlattenAll,
  onResetHalt,
  onOpenConnect,
  onUpdateRisk,
}: OverviewViewProps) {
  const { risk, positions, signals, quotes, status, account, activeBroker, activeStrategy } = state;

  const [quickSymbol, setQuickSymbol] = useState<string>(state.watchlist[0] || 'BTCUSDT');
  const [lotDraft, setLotDraft] = useState<string>((risk.fixedLotSize ?? 0.1).toFixed(2));
  const [targetDraft, setTargetDraft] = useState<string>((risk.scalpTargetUsd ?? 2).toFixed(2));

  useEffect(() => {
    if (!state.watchlist.includes(quickSymbol) && state.watchlist.length > 0) {
      setQuickSymbol(state.watchlist[0]);
    }
  }, [state.watchlist, quickSymbol]);

  useEffect(() => {
    setLotDraft((risk.fixedLotSize ?? 0.1).toFixed(2));
  }, [risk.fixedLotSize]);

  useEffect(() => {
    setTargetDraft((risk.scalpTargetUsd ?? 2).toFixed(2));
  }, [risk.scalpTargetUsd]);

  const quoteMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const q of quotes) map.set(q.symbol, q.price);
    return map;
  }, [quotes]);

  const sortedSignals = useMemo(() => {
    return [...signals].sort((a, b) => {
      const aActive = a.direction === 'HOLD' ? 0 : 1;
      const bActive = b.direction === 'HOLD' ? 0 : 1;
      if (aActive !== bActive) return bActive - aActive;
      return b.strength - a.strength;
    });
  }, [signals]);

  const totalFloatingPnl = useMemo(
    () => positions.reduce((sum, p) => sum + p.unrealizedPnl, 0),
    [positions],
  );

  const activeSignalsCount = useMemo(
    () => signals.filter((s) => s.direction !== 'HOLD').length,
    [signals],
  );

  const commitLotSize = (next: number) => {
    const clamped = roundTo(Math.min(Math.max(next, 0.01), 10), 2);
    setLotDraft(clamped.toFixed(2));
    onUpdateRisk?.({ fixedLotSize: clamped });
  };

  const commitMaxPositions = (next: number) => {
    const clamped = Math.min(Math.max(Math.round(next), 1), 20);
    onUpdateRisk?.({ maxOpenPositions: clamped });
  };

  const commitScalpTarget = (next: number) => {
    const clamped = roundTo(Math.min(Math.max(next, 0.1), 500), 2);
    setTargetDraft(clamped.toFixed(2));
    onUpdateRisk?.({ scalpTargetUsd: clamped });
  };

  const isRunning = status === 'running';
  const isHalted = status === 'halted' || Boolean(account.haltReason);
  const currentLot = risk.fixedLotSize ?? 0.1;
  const maxPos = risk.maxOpenPositions ?? 6;
  const fastExitOn = risk.scalpFastExitEnabled ?? true;

  return (
    <div className="space-y-5">
      {/* Compact Bot Control & Sizing Strip */}
      <section className="rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800/80">
          <div className="flex items-center gap-3 min-w-0">
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                isHalted
                  ? 'bg-rose-500'
                  : isRunning
                    ? 'bg-emerald-500 animate-pulse'
                    : 'bg-slate-400 dark:bg-slate-600'
              }`}
            />
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {isHalted ? 'Bot Halted' : isRunning ? 'Bot Running' : 'Bot Paused'}
                </h2>
                <span className="text-xs text-slate-400 dark:text-slate-500">·</span>
                <button
                  type="button"
                  onClick={onOpenConnect}
                  className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer truncate"
                >
                  {brokerLabel(activeBroker)}
                </button>
                <span className="text-xs text-slate-400 dark:text-slate-500 hidden sm:inline">·</span>
                <span className="text-xs text-slate-500 dark:text-slate-400 hidden sm:inline truncate">
                  {strategyLabel(activeStrategy)}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
                Equity {formatCurrency(account.equity)} · Float{' '}
                <span
                  className={
                    totalFloatingPnl > 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : totalFloatingPnl < 0
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-slate-500 dark:text-slate-400'
                  }
                >
                  {formatCurrency(totalFloatingPnl, true)}
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isHalted ? (
              <button
                type="button"
                onClick={onResetHalt}
                disabled={busyAction !== null}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-amber-500 hover:bg-amber-600 text-white transition-colors disabled:opacity-50 cursor-pointer"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                Reset Halt
              </button>
            ) : (
              <button
                type="button"
                onClick={onToggleBot}
                disabled={busyAction === 'toggle'}
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white transition-colors disabled:opacity-50 cursor-pointer ${
                  isRunning
                    ? 'bg-slate-700 hover:bg-slate-800 dark:bg-slate-600 dark:hover:bg-slate-500'
                    : 'bg-emerald-600 hover:bg-emerald-700'
                }`}
              >
                {isRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                {isRunning ? 'Pause Bot' : 'Start Bot'}
              </button>
            )}
          </div>
        </div>

        {/* Fast Lot Size, Max Positions & Scalp Profit Exit Controls */}
        <div className="px-4 sm:px-5 py-3 flex flex-wrap items-center gap-x-6 gap-y-3 bg-slate-50/70 dark:bg-slate-900/40">
          {/* Lot Size */}
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Lot Size
            </span>
            <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] overflow-hidden">
              <button
                type="button"
                onClick={() => commitLotSize(currentLot - 0.01)}
                className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                aria-label="Decrease lot size"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <input
                type="number"
                min={0.01}
                max={10}
                step={0.01}
                value={lotDraft}
                onChange={(e) => setLotDraft(e.target.value)}
                onBlur={() => {
                  const val = parseFloat(lotDraft);
                  if (Number.isFinite(val)) commitLotSize(val);
                  else setLotDraft(currentLot.toFixed(2));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const val = parseFloat(lotDraft);
                    if (Number.isFinite(val)) commitLotSize(val);
                    (e.target as HTMLInputElement).blur();
                  }
                }}
                className="w-16 text-center text-xs font-mono font-semibold tabular-nums bg-transparent text-slate-900 dark:text-slate-100 focus:outline-none py-1"
              />
              <button
                type="button"
                onClick={() => commitLotSize(currentLot + 0.01)}
                className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                aria-label="Increase lot size"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="hidden md:flex items-center gap-1">
              {LOT_PRESETS.map((preset) => {
                const active = Math.abs(currentLot - preset) < 0.001;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => commitLotSize(preset)}
                    className={`px-2 py-1 rounded text-[11px] font-mono tabular-nums transition-colors cursor-pointer ${
                      active
                        ? 'bg-blue-600 text-white font-semibold'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                    }`}
                  >
                    {preset.toFixed(2)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="h-5 w-px bg-slate-200 dark:bg-slate-800 hidden sm:block" />

          {/* Max Positions */}
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Max Positions
            </span>
            <div className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] overflow-hidden">
              <button
                type="button"
                onClick={() => commitMaxPositions(maxPos - 1)}
                className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                aria-label="Decrease max positions"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <span className="w-10 text-center text-xs font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                {maxPos}
              </span>
              <button
                type="button"
                onClick={() => commitMaxPositions(maxPos + 1)}
                className="p-1.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                aria-label="Increase max positions"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="h-5 w-px bg-slate-200 dark:bg-slate-800 hidden sm:block" />

          {/* Fast Scalp Profit Exit */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onUpdateRisk?.({ scalpFastExitEnabled: !fastExitOn })}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                fastExitOn
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                  : 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400'
              }`}
            >
              <Zap className="w-3 h-3" />
              Fast Profit Exit
            </button>
            {fastExitOn && (
              <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F17] px-2 py-1">
                <span className="text-[11px] text-slate-400">$</span>
                <input
                  type="number"
                  min={0.1}
                  max={500}
                  step={0.5}
                  value={targetDraft}
                  onChange={(e) => setTargetDraft(e.target.value)}
                  onBlur={() => {
                    const val = parseFloat(targetDraft);
                    if (Number.isFinite(val)) commitScalpTarget(val);
                    else setTargetDraft((risk.scalpTargetUsd ?? 2).toFixed(2));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      const val = parseFloat(targetDraft);
                      if (Number.isFinite(val)) commitScalpTarget(val);
                      (e.target as HTMLInputElement).blur();
                    }
                  }}
                  className="w-12 text-xs font-mono font-semibold tabular-nums bg-transparent text-slate-900 dark:text-slate-100 focus:outline-none"
                />
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Panel 1: Open Trades */}
      <section className="rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-baseline gap-2.5">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Open Trades
            </h3>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {positions.length} / {maxPos}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={quickSymbol}
              onChange={(e) => setQuickSymbol(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg text-xs font-mono font-semibold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 focus:outline-none cursor-pointer"
            >
              {state.watchlist.map((sym) => (
                <option key={sym} value={sym}>
                  {sym}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => onManualOrder(quickSymbol, 'LONG')}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white transition-colors disabled:opacity-50 cursor-pointer"
            >
              <ArrowUpRight className="w-3.5 h-3.5" />
              Long
            </button>
            <button
              type="button"
              onClick={() => onManualOrder(quickSymbol, 'SHORT')}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white transition-colors disabled:opacity-50 cursor-pointer"
            >
              <ArrowDownRight className="w-3.5 h-3.5" />
              Short
            </button>
            {positions.length > 0 && (
              <button
                type="button"
                onClick={onFlattenAll}
                disabled={busyAction !== null}
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-50 cursor-pointer"
              >
                Close All
              </button>
            )}
          </div>
        </div>

        {positions.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <p className="text-sm font-medium text-slate-600 dark:text-slate-300">
              No open trades
            </p>
            <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">
              {isRunning
                ? 'Analyzing signals and waiting for the next fast entry.'
                : 'Press Start Bot or tap Long / Short above to open a trade.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 dark:border-slate-800/80 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-4 sm:px-5">Pair</th>
                  <th className="py-2.5 px-3">Side</th>
                  <th className="py-2.5 px-3">Lots</th>
                  <th className="py-2.5 px-3">Entry</th>
                  <th className="py-2.5 px-3">Price</th>
                  <th className="py-2.5 px-3 hidden md:table-cell">SL / TP</th>
                  <th className="py-2.5 px-3 text-right">P&L</th>
                  <th className="py-2.5 px-4 sm:px-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                {positions.map((pos) => {
                  const isLong = pos.side === 'LONG';
                  const positive = pos.unrealizedPnl >= 0;
                  return (
                    <tr
                      key={pos.id}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                    >
                      <td className="py-3 px-4 sm:px-5">
                        <div className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {pos.symbol}
                        </div>
                        <div className="text-[11px] text-slate-400 dark:text-slate-500 truncate max-w-[140px]">
                          {strategyLabel(pos.strategyId)}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <span
                          className={`inline-flex items-center gap-0.5 text-[11px] font-semibold uppercase ${
                            isLong
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {isLong ? (
                            <ArrowUpRight className="w-3.5 h-3.5" />
                          ) : (
                            <ArrowDownRight className="w-3.5 h-3.5" />
                          )}
                          {pos.side}
                        </span>
                      </td>
                      <td className="py-3 px-3 font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300">
                        {displayLotSize(pos.symbol, pos.quantity, pos.lotSize)}
                      </td>
                      <td className="py-3 px-3 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                        {formatPrice(pos.entryPrice, pos.symbol)}
                      </td>
                      <td className="py-3 px-3 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100">
                        {formatPrice(pos.currentPrice, pos.symbol)}
                      </td>
                      <td className="py-3 px-3 font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400 hidden md:table-cell">
                        <div>{formatPrice(pos.stopLoss, pos.symbol)}</div>
                        <div>{formatPrice(pos.takeProfit, pos.symbol)}</div>
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums">
                        <div
                          className={`text-xs font-semibold ${
                            positive
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {formatCurrency(pos.unrealizedPnl, true)}
                        </div>
                        <div className="text-[11px] text-slate-400 dark:text-slate-500">
                          {formatPct(pos.unrealizedPnlPct)}
                        </div>
                      </td>
                      <td className="py-3 px-4 sm:px-5 text-right">
                        <button
                          type="button"
                          onClick={() => onClosePosition(pos.id)}
                          disabled={busyAction !== null}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-rose-300 hover:text-rose-600 dark:hover:border-rose-500/40 dark:hover:text-rose-400 transition-colors disabled:opacity-50 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                          Close
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Panel 2: Live Signals */}
      <section className="rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-baseline gap-2.5">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Signals
            </h3>
            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {activeSignalsCount} active · {state.timeframe}
            </span>
          </div>
          <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
            Lot {currentLot.toFixed(2)}
          </span>
        </div>

        {sortedSignals.length === 0 ? (
          <div className="px-5 py-8 text-center text-xs text-slate-400 dark:text-slate-500">
            Waiting for market data...
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800/60">
            {sortedSignals.map((sig) => {
              const livePrice = quoteMap.get(sig.symbol) ?? sig.entryPrice;
              const isLong = sig.direction === 'LONG';
              const isShort = sig.direction === 'SHORT';
              const hasAction = isLong || isShort;

              return (
                <div
                  key={`${sig.symbol}-${sig.strategyId}`}
                  className="px-4 sm:px-5 py-3 flex items-center justify-between gap-4 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-20 shrink-0">
                      <div className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {sig.symbol}
                      </div>
                      <div className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                        {formatPrice(livePrice, sig.symbol)}
                      </div>
                    </div>

                    <div className="w-16 shrink-0">
                      <span
                        className={`inline-flex items-center gap-0.5 text-[11px] font-semibold uppercase ${
                          isLong
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : isShort
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-slate-400 dark:text-slate-500'
                        }`}
                      >
                        {isLong && <ArrowUpRight className="w-3.5 h-3.5" />}
                        {isShort && <ArrowDownRight className="w-3.5 h-3.5" />}
                        {sig.direction}
                      </span>
                    </div>

                    <div className="hidden sm:flex items-center gap-2 min-w-0 flex-1">
                      <div className="w-20 h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden shrink-0">
                        <div
                          className={`h-full rounded-full ${
                            isLong
                              ? 'bg-emerald-500'
                              : isShort
                                ? 'bg-rose-500'
                                : 'bg-slate-400 dark:bg-slate-600'
                          }`}
                          style={{ width: `${Math.min(100, Math.max(0, sig.strength))}%` }}
                        />
                      </div>
                      <span className="font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-400 w-9">
                        {Math.round(sig.strength)}%
                      </span>
                      <span className="text-xs text-slate-400 dark:text-slate-500 truncate hidden lg:inline">
                        {strategyLabel(sig.strategyId)}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {hasAction ? (
                      <button
                        type="button"
                        onClick={() => onManualOrder(sig.symbol, sig.direction as 'LONG' | 'SHORT')}
                        disabled={busyAction !== null}
                        className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold text-white transition-colors disabled:opacity-50 cursor-pointer ${
                          isLong
                            ? 'bg-emerald-600 hover:bg-emerald-700'
                            : 'bg-rose-600 hover:bg-rose-700'
                        }`}
                      >
                        {isLong ? 'Buy' : 'Sell'}
                      </button>
                    ) : (
                      <span className="text-xs font-mono tabular-nums text-slate-400 dark:text-slate-500 px-2">
                        {Math.round(sig.strength)}%
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
