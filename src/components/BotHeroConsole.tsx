import { Pause, Play, Settings2, ShieldAlert } from 'lucide-react';
import type { BotStatePayload } from '../../shared/types.ts';
import chartBackdrop from '../assets/images/kestrel_chart_backdrop_1798359963616.jpg';
import kestrelEmblem from '../assets/images/kestrel_emblem_1798359963926.jpg';
import {
  brokerLabel,
  formatCurrency,
  formatPct,
  formatPrice,
  strategyLabel,
} from '../lib/format.ts';

interface BotHeroConsoleProps {
  state: BotStatePayload;
  selectedSymbol: string;
  busyAction: string | null;
  onSelectSymbol: (symbol: string) => void;
  onToggleBot: () => void;
  onReconfigureBroker: () => void;
}

function formatPairDisplay(symbol: string): string {
  if (symbol.endsWith('USDT')) return `${symbol.slice(0, -4)}/USDT`;
  if (symbol.length === 6) return `${symbol.slice(0, 3)}/${symbol.slice(3)}`;
  return symbol;
}

export function BotHeroConsole({
  state,
  selectedSymbol,
  busyAction,
  onSelectSymbol,
  onToggleBot,
  onReconfigureBroker,
}: BotHeroConsoleProps) {
  const closedCount = state.trades.length;
  const winCount = state.trades.filter((t) => t.realizedPnl > 0).length;
  const winRate = closedCount > 0 ? `${((winCount / closedCount) * 100).toFixed(1)}%` : '—';
  const isRunning = state.status === 'running';
  const isHalted = state.status === 'halted';
  const activeAccount = state.activeTradingAccount;

  return (
    <section
      aria-label="Trading Bot Console"
      className="relative overflow-hidden rounded-2xl bg-[#070D19] border border-slate-800/90 text-slate-100"
    >
      {/* Atmospheric Candlestick Backdrop */}
      <img
        src={chartBackdrop}
        alt=""
        aria-hidden="true"
        referrerPolicy="no-referrer"
        className="absolute inset-0 w-full h-full object-cover opacity-70 pointer-events-none select-none"
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-gradient-to-b from-[#070D19]/80 via-[#070D19]/55 to-[#070D19]/92 pointer-events-none"
      />

      <div className="relative z-10 p-4 sm:p-6 space-y-5">
        {/* Top 3 Real-Time Metric Blocks (matching dark scalper layout with 100% live values) */}
        <div className="grid grid-cols-3 divide-x divide-slate-800/90 rounded-xl bg-[#0C1424]/80 border border-slate-800/90 backdrop-blur-sm">
          <div className="px-3 sm:px-5 py-3 text-center">
            <p className="text-[11px] font-medium text-slate-400">Win Rate</p>
            <p className="mt-0.5 text-lg sm:text-2xl font-bold font-mono tabular-nums text-blue-400">
              {winRate}
            </p>
            <p className="text-[11px] font-mono tabular-nums text-slate-500">
              {closedCount} closed
            </p>
          </div>
          <div className="px-3 sm:px-5 py-3 text-center">
            <p className="text-[11px] font-medium text-slate-400">Daily P&L</p>
            <p
              className={`mt-0.5 text-lg sm:text-2xl font-bold font-mono tabular-nums ${
                state.account.dailyPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
              }`}
            >
              {formatCurrency(state.account.dailyPnl, true)}
            </p>
            <p className="text-[11px] font-mono tabular-nums text-slate-500">
              {formatPct(state.account.dailyPnlPct)}
            </p>
          </div>
          <div className="px-3 sm:px-5 py-3 text-center">
            <p className="text-[11px] font-medium text-slate-400">Active Pairs</p>
            <p className="mt-0.5 text-lg sm:text-2xl font-bold font-mono tabular-nums text-slate-100">
              {state.watchlist.length}
            </p>
            <p className="text-[11px] font-mono tabular-nums text-slate-500">
              {state.positions.length} open
            </p>
          </div>
        </div>

        {/* Interactive Pair Strip */}
        <div className="flex items-center gap-2 overflow-x-auto pb-1 -mx-1 px-1">
          {state.watchlist.map((sym) => {
            const q = state.quotes.find((item) => item.symbol === sym);
            const isSelected = sym === selectedSymbol;
            return (
              <button
                key={sym}
                type="button"
                onClick={() => onSelectSymbol(sym)}
                className={`shrink-0 flex items-center gap-2 px-3 py-2 rounded-lg border text-xs transition-colors cursor-pointer min-h-[40px] ${
                  isSelected
                    ? 'bg-blue-600/20 border-blue-500/80 text-white'
                    : 'bg-[#0C1424]/75 border-slate-800/90 text-slate-300 hover:border-slate-700 hover:text-white'
                }`}
              >
                <span className="font-mono font-semibold whitespace-nowrap">
                  {formatPairDisplay(sym)}
                </span>
                {q && (
                  <span className="font-mono tabular-nums text-[11px] text-slate-400 whitespace-nowrap">
                    {formatPrice(q.price, sym)}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Centered Kestrel Desk Emblem & Active Strategy Focus */}
        <div className="flex flex-col items-center justify-center py-4 sm:py-6 text-center space-y-3">
          <div className="w-24 h-24 sm:w-28 sm:h-28 rounded-2xl overflow-hidden border border-blue-500/30 bg-[#0A1120] shadow-lg shadow-blue-950/50">
            <img
              src={kestrelEmblem}
              alt="Kestrel Desk emblem"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>
          <div className="space-y-1">
            <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
              Kestrel Desk
            </h2>
            <p className="text-xs sm:text-sm text-slate-300">
              {state.activeStrategy === 'scalp_hedge' || state.activeStrategy === 'dual_side_hedge'
                ? strategyLabel(state.activeStrategy)
                : `Auto-Analysis (${strategyLabel(state.activeStrategy)})`}{' '}
              · {state.timeframe} · Equity{' '}
              <span className="font-mono tabular-nums text-white font-semibold">
                {formatCurrency(state.account.equity)}
              </span>
            </p>
          </div>
        </div>

        {/* Bottom Docked Status & Action Bar (matching video hero console card) */}
        <div className="rounded-xl bg-[#0C1424]/90 border border-slate-800 backdrop-blur-sm p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center gap-2 text-xs font-semibold tracking-wide">
              {isRunning ? (
                <>
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" aria-hidden="true" />
                  <span className="text-emerald-400">Live Bot Active</span>
                </>
              ) : isHalted ? (
                <>
                  <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
                  <span className="text-amber-400">Risk Halted</span>
                </>
              ) : (
                <>
                  <span className="w-2 h-2 rounded-full bg-slate-500" aria-hidden="true" />
                  <span className="text-slate-300">Engine Paused</span>
                </>
              )}
            </div>
            <p className="text-sm text-slate-200 truncate">
              <span className="text-slate-400 font-normal">Broker: </span>
              <span className="font-semibold text-white">
                {activeAccount
                  ? `${brokerLabel(activeAccount.broker)}${activeAccount.server ? ` (${activeAccount.server})` : ''}`
                  : 'Not connected'}
              </span>
              {activeAccount && (
                <span className="font-mono text-xs text-slate-400 ml-2">
                  {activeAccount.loginMasked}
                </span>
              )}
            </p>
            <p className="text-xs text-slate-400 truncate">
              {isRunning
                ? 'Analyzing markets & executing trades automatically · Hard SL/TP enabled.'
                : activeAccount?.bridgeConfigured
                  ? 'Ready — press Activate Bot to analyze markets & trade automatically.'
                  : activeAccount
                    ? 'Account saved · Waiting for live broker gateway or EA connection.'
                    : 'Link your broker account, then press Activate Bot.'}
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onToggleBot}
              disabled={busyAction === 'toggle-bot' || isHalted}
              className={`inline-flex items-center justify-center gap-2 px-5 min-h-[44px] text-sm font-semibold rounded-xl transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                isRunning
                  ? 'bg-slate-800 border border-slate-700 text-slate-100 hover:bg-slate-700'
                  : 'bg-blue-600 text-white hover:bg-blue-500'
              }`}
            >
              {isRunning ? (
                <>
                  <Pause className="w-4 h-4" />
                  Pause Bot
                </>
              ) : (
                <>
                  <Play className="w-4 h-4" />
                  Activate Bot
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onReconfigureBroker}
              className="inline-flex items-center justify-center gap-2 px-5 min-h-[44px] text-sm font-semibold rounded-xl border border-slate-700 bg-slate-900/70 text-slate-200 hover:bg-slate-800 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
            >
              <Settings2 className="w-4 h-4" />
              Re-configure Broker
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
