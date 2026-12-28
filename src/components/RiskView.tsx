import { useState } from 'react';
import { RotateCcw, ShieldCheck } from 'lucide-react';
import type { BotStatePayload, RiskConfig } from '../../shared/types.ts';
import { formatCurrency } from '../lib/format.ts';

interface RiskViewProps {
  state: BotStatePayload;
  isAdmin?: boolean;
  busyAction: string | null;
  onUpdateRisk: (patch: Partial<RiskConfig>) => void;
  onResetHalt: () => void;
  onFlattenAll: () => void;
  onResetAccount: (startingBalance: number) => void;
}

export function RiskView({
  state,
  isAdmin = false,
  busyAction,
  onUpdateRisk,
  onResetHalt,
  onFlattenAll,
  onResetAccount,
}: RiskViewProps) {
  const { risk, account } = state;
  const [simEntry, setSimEntry] = useState(95000);
  const [simStopPct, setSimStopPct] = useState(1.5);
  const [resetBalance, setResetBalance] = useState(25000);

  const riskBudgetUsd = account.equity * (risk.riskPerTradePct / 100);
  const stopDistance = simEntry * (simStopPct / 100);
  const rawUnits = stopDistance > 0 ? riskBudgetUsd / stopDistance : 0;
  const maxNotional = account.equity * (risk.maxAssetExposurePct / 100);
  const cappedUnits = rawUnits * simEntry > maxNotional ? maxNotional / simEntry : rawUnits;
  const actualNotional = cappedUnits * simEntry;
  const actualLossAtStop = cappedUnits * stopDistance;
  const projectedReward = actualLossAtStop * risk.rewardToRisk;

  return (
    <div className="space-y-6">
      {/* Circuit Breaker Health Meters */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-500 dark:text-slate-400">Daily Loss Limit</span>
            <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
              {account.dailyLossUtilizationPct.toFixed(0)}% of -{risk.maxDailyLossPct.toFixed(1)}%
            </span>
          </div>
          <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className={`h-full transition-all ${
                account.dailyLossUtilizationPct >= 80
                  ? 'bg-rose-500'
                  : account.dailyLossUtilizationPct >= 50
                    ? 'bg-amber-500'
                    : 'bg-emerald-500'
              }`}
              style={{ width: `${Math.min(100, account.dailyLossUtilizationPct)}%` }}
            />
          </div>
          <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            Session P&L: {formatCurrency(account.dailyPnl, true)}
          </p>
        </div>

        <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-500 dark:text-slate-400">Max Portfolio Drawdown</span>
            <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
              {account.drawdownUtilizationPct.toFixed(0)}% of {risk.maxDrawdownPct.toFixed(1)}%
            </span>
          </div>
          <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className={`h-full transition-all ${
                account.drawdownUtilizationPct >= 80
                  ? 'bg-rose-500'
                  : account.drawdownUtilizationPct >= 50
                    ? 'bg-amber-500'
                    : 'bg-blue-600'
              }`}
              style={{ width: `${Math.min(100, account.drawdownUtilizationPct)}%` }}
            />
          </div>
          <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            Current DD: {account.currentDrawdownPct.toFixed(2)}%
          </p>
        </div>

        <div className="p-5 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-500 dark:text-slate-400">Concurrent Position Slots</span>
            <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
              {state.positions.length} / {risk.maxOpenPositions}
            </span>
          </div>
          <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-blue-600 transition-all"
              style={{
                width: `${Math.min(100, (state.positions.length / Math.max(risk.maxOpenPositions, 1)) * 100)}%`,
              }}
            />
          </div>
          <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
            Capital at risk: {formatCurrency(account.openRiskUsd)} ({account.openRiskPct.toFixed(2)}%)
          </p>
        </div>
      </div>

      {/* Main Controls + Live Position Calculator */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-7 p-6 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 space-y-6">
          <div className="pb-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Automated Risk Policy
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Enforced server-side before every live, paper, and backtest order.
              </p>
            </div>
            <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <RiskSlider
              label="Fixed Lot Size"
              value={risk.fixedLotSize ?? 0.1}
              min={0.01}
              max={10}
              step={0.01}
              suffix="lots"
              onChange={(v) => onUpdateRisk({ fixedLotSize: v })}
            />
            <RiskSlider
              label="Scalp Profit Exit"
              value={risk.scalpTargetUsd ?? 2}
              min={0.5}
              max={100}
              step={0.5}
              suffix="$"
              onChange={(v) => onUpdateRisk({ scalpTargetUsd: v })}
            />
            <RiskSlider
              label="Risk per Trade"
              value={risk.riskPerTradePct}
              min={0.2}
              max={5}
              step={0.1}
              suffix="%"
              onChange={(v) => onUpdateRisk({ riskPerTradePct: v })}
            />
            <RiskSlider
              label="Reward-to-Risk Target"
              value={risk.rewardToRisk}
              min={1.0}
              max={5.0}
              step={0.1}
              suffix="R"
              onChange={(v) => onUpdateRisk({ rewardToRisk: v })}
            />
            <RiskSlider
              label="ATR Stop Multiplier"
              value={risk.atrStopMultiplier}
              min={0.8}
              max={4.0}
              step={0.1}
              suffix="×"
              onChange={(v) => onUpdateRisk({ atrStopMultiplier: v })}
            />
            <RiskSlider
              label="Max Daily Loss Breaker"
              value={risk.maxDailyLossPct}
              min={1.0}
              max={12.0}
              step={0.5}
              suffix="%"
              onChange={(v) => onUpdateRisk({ maxDailyLossPct: v })}
            />
            <RiskSlider
              label="Max Portfolio Drawdown"
              value={risk.maxDrawdownPct}
              min={3.0}
              max={30.0}
              step={1.0}
              suffix="%"
              onChange={(v) => onUpdateRisk({ maxDrawdownPct: v })}
            />
            <RiskSlider
              label="Max Open Positions"
              value={risk.maxOpenPositions}
              min={1}
              max={20}
              step={1}
              suffix=""
              onChange={(v) => onUpdateRisk({ maxOpenPositions: v })}
            />
            <RiskSlider
              label="Per-Asset Exposure Cap"
              value={risk.maxAssetExposurePct}
              min={10}
              max={80}
              step={5}
              suffix="%"
              onChange={(v) => onUpdateRisk({ maxAssetExposurePct: v })}
            />
            <RiskSlider
              label="Modeled Slippage"
              value={risk.slippageBps}
              min={0}
              max={30}
              step={1}
              suffix="bps"
              onChange={(v) => onUpdateRisk({ slippageBps: v })}
            />
          </div>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
            <label className="flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  Fast scalping profit exit &amp; re-entry
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Closes profitable scalp trades immediately at your dollar target and opens the next qualifying setup right away.
                </p>
              </div>
              <input
                type="checkbox"
                checked={risk.scalpFastExitEnabled ?? true}
                onChange={(e) => onUpdateRisk({ scalpFastExitEnabled: e.target.checked })}
                className="w-4 h-4 accent-emerald-600 rounded cursor-pointer"
              />
            </label>

            <label className="flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  Move stop to breakeven at +1.0R
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Automatically locks entry price plus commission cushion once profit reaches 1R.
                </p>
              </div>
              <input
                type="checkbox"
                checked={risk.moveToBreakevenAt1R}
                onChange={(e) => onUpdateRisk({ moveToBreakevenAt1R: e.target.checked })}
                className="w-4 h-4 accent-blue-600 rounded cursor-pointer"
              />
            </label>

            <label className="flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  ATR trailing stop-loss ratchet
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Trails winning positions beyond +1.35R without ever widening risk.
                </p>
              </div>
              <input
                type="checkbox"
                checked={risk.trailingStopEnabled}
                onChange={(e) => onUpdateRisk({ trailingStopEnabled: e.target.checked })}
                className="w-4 h-4 accent-blue-600 rounded cursor-pointer"
              />
            </label>
          </div>
        </div>

        {/* Right Side: Live Fixed-Fractional Position Sizing Preview + Safeguards */}
        <div className="xl:col-span-5 flex flex-col gap-6">
          <div className="p-6 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 space-y-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Position Size Calculator
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Preview exact sizing under your active {risk.riskPerTradePct.toFixed(1)}% risk policy.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Entry Price ($)
                </label>
                <input
                  type="number"
                  min={0.01}
                  step="any"
                  value={simEntry}
                  onChange={(e) => setSimEntry(Math.max(0.01, Number(e.target.value) || 0))}
                  className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Stop Distance (%)
                </label>
                <input
                  type="number"
                  min={0.1}
                  max={25}
                  step={0.1}
                  value={simStopPct}
                  onChange={(e) => setSimStopPct(Math.max(0.1, Number(e.target.value) || 0.1))}
                  className="w-full px-3 py-2 text-xs font-mono tabular-nums rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <dl className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5 text-xs">
              <div className="flex justify-between">
                <dt className="text-slate-500 dark:text-slate-400">Calculated Quantity</dt>
                <dd className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                  {cappedUnits.toFixed(4)} units
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500 dark:text-slate-400">Position Notional</dt>
                <dd className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                  {formatCurrency(actualNotional)}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500 dark:text-slate-400">Max Loss at Stop</dt>
                <dd className="font-mono tabular-nums text-rose-600 dark:text-rose-400 font-semibold">
                  -{formatCurrency(actualLossAtStop)}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500 dark:text-slate-400">Projected Profit at {risk.rewardToRisk}R</dt>
                <dd className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400 font-semibold">
                  +{formatCurrency(projectedReward)}
                </dd>
              </div>
            </dl>
          </div>

          <div className="p-6 rounded-xl bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 space-y-4">
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Emergency Controls
            </h3>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={onFlattenAll}
                disabled={busyAction === 'flatten'}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-rose-600 text-white hover:bg-rose-700 transition-colors cursor-pointer disabled:opacity-60"
              >
                Flatten All & Pause
              </button>
              {account.haltReason && (
                <button
                  type="button"
                  onClick={onResetHalt}
                  className="px-4 py-2 text-xs font-semibold rounded-lg border border-amber-500/50 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10 transition-colors cursor-pointer"
                >
                  Clear Circuit Breaker
                </button>
              )}
            </div>

            {isAdmin && (
              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
                <label className="text-xs font-medium text-slate-600 dark:text-slate-400 block">
                  Reset Paper Desk Balance ($)
                </label>
                <div className="flex gap-2">
                  <input
                    type="number"
                    min={1000}
                    max={10000000}
                    step={1000}
                    value={resetBalance}
                    onChange={(e) => setResetBalance(Math.max(1000, Number(e.target.value) || 25000))}
                    className="flex-1 min-w-0 px-3 py-2 text-xs font-mono tabular-nums rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={() => onResetAccount(resetBalance)}
                    disabled={busyAction === 'reset-account'}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Reset Desk
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

interface RiskSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix: string;
  onChange: (value: number) => void;
}

function RiskSlider({ label, value, min, max, step, suffix, onChange }: RiskSliderProps) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-slate-700 dark:text-slate-300">{label}</span>
        <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
          {Number.isInteger(step) ? value : value.toFixed(1)}
          {suffix ? ` ${suffix}` : ''}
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
