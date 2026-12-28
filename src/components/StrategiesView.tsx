import { useState } from 'react';
import { Check, Cloud, Trash2 } from 'lucide-react';
import type {
  BotStatePayload,
  StrategyId,
  StrategyParameters,
  Timeframe,
} from '../../shared/types.ts';
import { INSTRUMENTS, STRATEGY_CATALOG } from '../../shared/types.ts';
import type { SavedBotPreset } from '../firebase.ts';
import { brokerLabel, strategyLabel } from '../lib/format.ts';

interface StrategiesViewProps {
  state: BotStatePayload;
  savedPresets: SavedBotPreset[];
  signedIn: boolean;
  busyAction: string | null;
  onUpdateStrategy: (payload: {
    activeStrategy?: StrategyId;
    timeframe?: Timeframe;
    watchlist?: string[];
    params?: Partial<{ [K in StrategyId]: Partial<StrategyParameters[K]> }>;
  }) => void;
  onSavePreset: (name: string) => void;
  onLoadPreset: (preset: SavedBotPreset) => void;
  onDeletePreset: (presetId: string) => void;
  onSignIn: () => void;
}

const TIMEFRAMES: Timeframe[] = ['1m', '5m', '15m', '1h', '4h'];

export function StrategiesView({
  state,
  savedPresets,
  signedIn,
  busyAction,
  onUpdateStrategy,
  onSavePreset,
  onLoadPreset,
  onDeletePreset,
  onSignIn,
}: StrategiesViewProps) {
  const [presetName, setPresetName] = useState('');
  const activeMeta = STRATEGY_CATALOG.find((s) => s.id === state.activeStrategy) ?? STRATEGY_CATALOG[0];

  const toggleSymbol = (symbol: string) => {
    const exists = state.watchlist.includes(symbol);
    if (exists && state.watchlist.length === 1) return;
    const next = exists
      ? state.watchlist.filter((s) => s !== symbol)
      : [...state.watchlist, symbol].slice(0, 8);
    onUpdateStrategy({ watchlist: next });
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!presetName.trim()) return;
    onSavePreset(presetName.trim());
    setPresetName('');
  };

  return (
    <div className="space-y-6">
      {/* Strategy Selection Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {STRATEGY_CATALOG.map((strat) => {
          const isActive = state.activeStrategy === strat.id;
          return (
            <button
              key={strat.id}
              type="button"
              onClick={() => onUpdateStrategy({ activeStrategy: strat.id })}
              className={`text-left p-5 rounded-xl border transition-colors cursor-pointer ${
                isActive
                  ? 'bg-blue-600/5 border-blue-600 dark:border-blue-500'
                  : 'bg-white dark:bg-[#111827] border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    {strat.category} · {strat.bestRegime}
                  </p>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 mt-1">
                    {strat.name}
                  </h3>
                </div>
                {isActive && (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 dark:text-blue-400 shrink-0">
                    <Check className="w-3.5 h-3.5" />
                    Active
                  </span>
                )}
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-400 mt-2 leading-relaxed">
                {strat.summary}
              </p>
              <div className="mt-4 pt-3 border-t border-slate-200/80 dark:border-slate-800 flex items-center gap-4 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                <span>Win {strat.typicalWinRate}</span>
                <span>·</span>
                <span>Target {strat.avgRewardRisk}</span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Parameter Tuning & Rule Breakdown */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-7 p-6 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {activeMeta.name} Parameters
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Adjustments apply immediately to live scanning and backtests.
              </p>
            </div>
            <div className="flex items-center gap-0.5 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
              {TIMEFRAMES.map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => onUpdateStrategy({ timeframe: tf })}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    state.timeframe === tf
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>
          </div>

          {state.activeStrategy === 'ema_vwap_scalp' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <SliderField
                label="Fast Micro EMA"
                value={state.strategyParams.ema_vwap_scalp.fastEma}
                min={3}
                max={12}
                step={1}
                unit="bars"
                onChange={(v) => onUpdateStrategy({ params: { ema_vwap_scalp: { fastEma: v } } })}
              />
              <SliderField
                label="Slow Micro EMA"
                value={state.strategyParams.ema_vwap_scalp.slowEma}
                min={8}
                max={26}
                step={1}
                unit="bars"
                onChange={(v) => onUpdateStrategy({ params: { ema_vwap_scalp: { slowEma: v } } })}
              />
              <SliderField
                label="Fast RSI Period"
                value={state.strategyParams.ema_vwap_scalp.rsiPeriod}
                min={5}
                max={14}
                step={1}
                unit="bars"
                onChange={(v) => onUpdateStrategy({ params: { ema_vwap_scalp: { rsiPeriod: v } } })}
              />
              <SliderField
                label="VWAP Lookback"
                value={state.strategyParams.ema_vwap_scalp.vwapLookback}
                min={10}
                max={36}
                step={2}
                unit="bars"
                onChange={(v) => onUpdateStrategy({ params: { ema_vwap_scalp: { vwapLookback: v } } })}
              />
              <SliderField
                label="Min Pullback Volume"
                value={state.strategyParams.ema_vwap_scalp.minPullbackVolume}
                min={0.5}
                max={2.0}
                step={0.05}
                unit="×"
                onChange={(v) => onUpdateStrategy({ params: { ema_vwap_scalp: { minPullbackVolume: v } } })}
              />
            </div>
          )}

          {state.activeStrategy === 'ema_adx_trend' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <SliderField
                label="Fast EMA Period"
                value={state.strategyParams.ema_adx_trend.fastEma}
                min={5}
                max={25}
                step={1}
                unit="bars"
                onChange={(v) => onUpdateStrategy({ params: { ema_adx_trend: { fastEma: v } } })}
              />
              <SliderField
                label="Slow EMA Period"
                value={state.strategyParams.ema_adx_trend.slowEma}
                min={12}
                max={55}
                step={1}
                unit="bars"
                onChange={(v) => onUpdateStrategy({ params: { ema_adx_trend: { slowEma: v } } })}
              />
              <SliderField
                label="Trend Filter EMA"
                value={state.strategyParams.ema_adx_trend.trendEma}
                min={30}
                max={150}
                step={5}
                unit="bars"
                onChange={(v) => onUpdateStrategy({ params: { ema_adx_trend: { trendEma: v } } })}
              />
              <SliderField
                label="Minimum ADX Strength"
                value={state.strategyParams.ema_adx_trend.adxThreshold}
                min={12}
                max={40}
                step={1}
                unit=""
                onChange={(v) => onUpdateStrategy({ params: { ema_adx_trend: { adxThreshold: v } } })}
              />
            </div>
          )}

          {state.activeStrategy === 'rsi_bollinger_mr' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <SliderField
                label="RSI Period"
                value={state.strategyParams.rsi_bollinger_mr.rsiPeriod}
                min={7}
                max={24}
                step={1}
                unit="bars"
                onChange={(v) => onUpdateStrategy({ params: { rsi_bollinger_mr: { rsiPeriod: v } } })}
              />
              <SliderField
                label="Bollinger Period"
                value={state.strategyParams.rsi_bollinger_mr.bbPeriod}
                min={12}
                max={40}
                step={1}
                unit="bars"
                onChange={(v) => onUpdateStrategy({ params: { rsi_bollinger_mr: { bbPeriod: v } } })}
              />
              <SliderField
                label="RSI Oversold Trigger"
                value={state.strategyParams.rsi_bollinger_mr.rsiOversold}
                min={18}
                max={42}
                step={1}
                unit=""
                onChange={(v) => onUpdateStrategy({ params: { rsi_bollinger_mr: { rsiOversold: v } } })}
              />
              <SliderField
                label="RSI Overbought Trigger"
                value={state.strategyParams.rsi_bollinger_mr.rsiOverbought}
                min={58}
                max={82}
                step={1}
                unit=""
                onChange={(v) => onUpdateStrategy({ params: { rsi_bollinger_mr: { rsiOverbought: v } } })}
              />
              <SliderField
                label="Band Deviation (σ)"
                value={state.strategyParams.rsi_bollinger_mr.bbStdDev}
                min={1.4}
                max={3.0}
                step={0.1}
                unit="σ"
                onChange={(v) => onUpdateStrategy({ params: { rsi_bollinger_mr: { bbStdDev: v } } })}
              />
            </div>
          )}

          {state.activeStrategy === 'donchian_breakout' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <SliderField
                label="Breakout Channel Length"
                value={state.strategyParams.donchian_breakout.channelPeriod}
                min={10}
                max={50}
                step={2}
                unit="bars"
                onChange={(v) => onUpdateStrategy({ params: { donchian_breakout: { channelPeriod: v } } })}
              />
              <SliderField
                label="Relative Volume Multiplier"
                value={state.strategyParams.donchian_breakout.volumeMultiplier}
                min={0.8}
                max={3.0}
                step={0.05}
                unit="×"
                onChange={(v) => onUpdateStrategy({ params: { donchian_breakout: { volumeMultiplier: v } } })}
              />
            </div>
          )}

          {state.activeStrategy === 'vwap_macd_reclaim' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <SliderField
                label="Rolling VWAP Window"
                value={state.strategyParams.vwap_macd_reclaim.vwapLookback}
                min={12}
                max={48}
                step={2}
                unit="bars"
                onChange={(v) => onUpdateStrategy({ params: { vwap_macd_reclaim: { vwapLookback: v } } })}
              />
              <SliderField
                label="MACD Fast EMA"
                value={state.strategyParams.vwap_macd_reclaim.macdFast}
                min={6}
                max={18}
                step={1}
                unit="bars"
                onChange={(v) => onUpdateStrategy({ params: { vwap_macd_reclaim: { macdFast: v } } })}
              />
              <SliderField
                label="MACD Slow EMA"
                value={state.strategyParams.vwap_macd_reclaim.macdSlow}
                min={18}
                max={40}
                step={1}
                unit="bars"
                onChange={(v) => onUpdateStrategy({ params: { vwap_macd_reclaim: { macdSlow: v } } })}
              />
              <SliderField
                label="MACD Signal EMA"
                value={state.strategyParams.vwap_macd_reclaim.macdSignal}
                min={5}
                max={15}
                step={1}
                unit="bars"
                onChange={(v) => onUpdateStrategy({ params: { vwap_macd_reclaim: { macdSignal: v } } })}
              />
            </div>
          )}

          {state.activeStrategy === 'dual_side_hedge' && (
            <div className="space-y-5">
              <label className="flex items-center justify-between gap-4 p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 cursor-pointer">
                <div>
                  <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    Auto-Open Both Legs (Long + Short)
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    When enabled, opens paired Long and Short positions immediately. When off, hedges only after adverse ATR movement.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={state.strategyParams.dual_side_hedge.autoOpenBoth}
                  onChange={(e) =>
                    onUpdateStrategy({ params: { dual_side_hedge: { autoOpenBoth: e.target.checked } } })
                  }
                  className="w-4 h-4 accent-blue-600 shrink-0 cursor-pointer"
                />
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                <SliderField
                  label="Hedge Trigger Distance"
                  value={state.strategyParams.dual_side_hedge.hedgeTriggerAtr}
                  min={0.3}
                  max={3.0}
                  step={0.1}
                  unit="ATR"
                  onChange={(v) => onUpdateStrategy({ params: { dual_side_hedge: { hedgeTriggerAtr: v } } })}
                />
                <SliderField
                  label="Hedge Lot Ratio"
                  value={state.strategyParams.dual_side_hedge.hedgeLotRatio}
                  min={0.25}
                  max={1.5}
                  step={0.05}
                  unit="×"
                  onChange={(v) => onUpdateStrategy({ params: { dual_side_hedge: { hedgeLotRatio: v } } })}
                />
                <SliderField
                  label="Leg Stop Loss"
                  value={state.strategyParams.dual_side_hedge.stopLossAtr}
                  min={0.8}
                  max={6.0}
                  step={0.1}
                  unit="ATR"
                  onChange={(v) => onUpdateStrategy({ params: { dual_side_hedge: { stopLossAtr: v } } })}
                />
                <SliderField
                  label="Leg Take Profit"
                  value={state.strategyParams.dual_side_hedge.takeProfitAtr}
                  min={0.6}
                  max={5.0}
                  step={0.1}
                  unit="ATR"
                  onChange={(v) => onUpdateStrategy({ params: { dual_side_hedge: { takeProfitAtr: v } } })}
                />
              </div>
            </div>
          )}

          {state.activeStrategy === 'scalp_hedge' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <SliderField
                label="Fast Scalp EMA"
                value={state.strategyParams.scalp_hedge.fastEma}
                min={3}
                max={14}
                step={1}
                unit="bars"
                onChange={(v) => onUpdateStrategy({ params: { scalp_hedge: { fastEma: v } } })}
              />
              <SliderField
                label="Slow Scalp EMA"
                value={state.strategyParams.scalp_hedge.slowEma}
                min={8}
                max={30}
                step={1}
                unit="bars"
                onChange={(v) => onUpdateStrategy({ params: { scalp_hedge: { slowEma: v } } })}
              />
              <SliderField
                label="Recovery Zone Width"
                value={state.strategyParams.scalp_hedge.zoneAtr}
                min={0.3}
                max={3.0}
                step={0.1}
                unit="ATR"
                onChange={(v) => onUpdateStrategy({ params: { scalp_hedge: { zoneAtr: v } } })}
              />
              <SliderField
                label="Recovery Multiplier"
                value={state.strategyParams.scalp_hedge.recoveryMultiplier}
                min={1.0}
                max={2.0}
                step={0.05}
                unit="×"
                onChange={(v) => onUpdateStrategy({ params: { scalp_hedge: { recoveryMultiplier: v } } })}
              />
              <SliderField
                label="Basket Profit Target"
                value={state.strategyParams.scalp_hedge.basketTargetPct}
                min={0.1}
                max={3.0}
                step={0.05}
                unit="%"
                onChange={(v) => onUpdateStrategy({ params: { scalp_hedge: { basketTargetPct: v } } })}
              />
              <SliderField
                label="Max Recovery Layers"
                value={state.strategyParams.scalp_hedge.maxLayers}
                min={2}
                max={6}
                step={1}
                unit="legs"
                onChange={(v) => onUpdateStrategy({ params: { scalp_hedge: { maxLayers: v } } })}
              />
            </div>
          )}

          {/* Execution Rules */}
          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
            <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300">Entry & Exit Logic</h4>
            <ul className="space-y-1.5 text-xs text-slate-600 dark:text-slate-400">
              {activeMeta.rules.map((rule, idx) => (
                <li key={idx} className="leading-relaxed">
                  {idx + 1}. {rule}
                </li>
              ))}
            </ul>
          </div>
        </div>

        {/* Watched Markets & Cloud Presets */}
        <div className="xl:col-span-5 flex flex-col gap-6">
          <div className="p-6 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Monitored Markets
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 mb-4">
              Select up to 8 instruments scanned automatically on each candle cycle.
            </p>
            <div className="grid grid-cols-2 gap-2">
              {INSTRUMENTS.map((inst) => {
                const selected = state.watchlist.includes(inst.symbol);
                return (
                  <button
                    key={inst.symbol}
                    type="button"
                    onClick={() => toggleSymbol(inst.symbol)}
                    className={`flex items-center justify-between px-3 py-2 rounded-lg border text-xs transition-colors cursor-pointer ${
                      selected
                        ? 'border-blue-600 bg-blue-600/10 text-blue-700 dark:text-blue-300 font-semibold'
                        : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <span className="font-mono">{inst.symbol}</span>
                    <span className="text-[11px] font-normal opacity-80">
                      {inst.defaultBroker === 'binance' ? 'Binance' : 'MT5'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="p-6 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 flex-1">
            <div className="flex items-center justify-between mb-1">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Saved Strategy Presets
              </h3>
              <Cloud className="w-4 h-4 text-slate-400" />
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">
              Store strategy and risk templates in your private cloud workspace.
            </p>

            {!signedIn ? (
              <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 space-y-3">
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Sign in with Google to save, reload, and sync strategy presets across sessions.
                </p>
                <button
                  type="button"
                  onClick={onSignIn}
                  className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors cursor-pointer"
                >
                  Sign In to Sync Presets
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                <form onSubmit={handleSave} className="flex gap-2">
                  <input
                    type="text"
                    value={presetName}
                    onChange={(e) => setPresetName(e.target.value)}
                    placeholder="Preset name (e.g. Conservative Trend)"
                    maxLength={80}
                    className="flex-1 min-w-0 px-3 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/40"
                  />
                  <button
                    type="submit"
                    disabled={!presetName.trim() || busyAction === 'save-preset'}
                    className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    Save Preset
                  </button>
                </form>

                {savedPresets.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    No presets saved yet. Save your active setup above to recall it anytime.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800">
                    {savedPresets.map((preset) => (
                      <div key={preset.id} className="py-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {preset.name}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {strategyLabel(preset.strategyId)} · {preset.timeframe} · {brokerLabel(preset.broker)} · {preset.riskPerTradePct}% risk
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => onLoadPreset(preset)}
                            className="px-2.5 py-1 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            Apply
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeletePreset(preset.id)}
                            aria-label={`Delete preset ${preset.name}`}
                            className="p-1.5 rounded-md text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

interface SliderFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  onChange: (value: number) => void;
}

function SliderField({ label, value, min, max, step, unit, onChange }: SliderFieldProps) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-slate-700 dark:text-slate-300">{label}</span>
        <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100 font-semibold">
          {Number.isInteger(step) ? value : value.toFixed(2).replace(/0$/, '')}
          {unit ? ` ${unit}` : ''}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full h-1.5 bg-slate-200 dark:bg-slate-700 rounded-lg cursor-pointer"
      />
    </div>
  );
}
