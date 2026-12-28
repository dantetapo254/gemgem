import type {
  OpenPosition,
  RiskConfig,
  RiskSnapshot,
  TradeSide,
} from './types.ts';
import { getInstrument, roundTo } from './types.ts';

export interface PositionSizingResult {
  allowed: boolean;
  reason?: string;
  quantity: number;
  notionalUsd: number;
  riskAmountUsd: number;
  stopDistance: number;
  stopLoss: number;
  takeProfit: number;
}

export function calculateStopAndTarget(
  side: TradeSide,
  entryPrice: number,
  atr: number,
  risk: RiskConfig,
  priceDecimals: number,
): { stopLoss: number; takeProfit: number; stopDistance: number } {
  const safeAtr = Math.max(atr, entryPrice * 0.0025);
  const stopDistance = safeAtr * risk.atrStopMultiplier;
  const targetDistance = stopDistance * risk.rewardToRisk;

  if (side === 'LONG') {
    return {
      stopLoss: roundTo(Math.max(entryPrice - stopDistance, entryPrice * 0.5), priceDecimals),
      takeProfit: roundTo(entryPrice + targetDistance, priceDecimals),
      stopDistance,
    };
  }
  return {
    stopLoss: roundTo(entryPrice + stopDistance, priceDecimals),
    takeProfit: roundTo(Math.max(entryPrice - targetDistance, entryPrice * 0.05), priceDecimals),
    stopDistance,
  };
}

export function evaluateRiskSnapshot(
  startingBalance: number,
  balance: number,
  peakEquity: number,
  dailyStartEquity: number,
  positions: OpenPosition[],
  risk: RiskConfig,
  existingHaltReason: string | null,
): RiskSnapshot {
  const unrealized = positions.reduce((sum, p) => sum + p.unrealizedPnl, 0);
  const equity = balance + unrealized;
  const nextPeak = Math.max(peakEquity, equity);
  const dailyPnl = equity - dailyStartEquity;
  const dailyPnlPct = dailyStartEquity > 0 ? (dailyPnl / dailyStartEquity) * 100 : 0;
  const currentDrawdownPct = nextPeak > 0 ? ((nextPeak - equity) / nextPeak) * 100 : 0;
  const openExposureUsd = positions.reduce((sum, p) => sum + p.quantity * p.currentPrice, 0);
  const openExposurePct = equity > 0 ? (openExposureUsd / equity) * 100 : 0;
  const openRiskUsd = positions.reduce((sum, p) => {
    const remainingStopDist =
      p.side === 'LONG'
        ? Math.max(0, p.currentPrice - p.stopLoss)
        : Math.max(0, p.stopLoss - p.currentPrice);
    return sum + remainingStopDist * p.quantity;
  }, 0);
  const openRiskPct = equity > 0 ? (openRiskUsd / equity) * 100 : 0;

  let haltReason = existingHaltReason;
  if (!haltReason) {
    if (dailyPnlPct <= -risk.maxDailyLossPct) {
      haltReason = `Daily loss circuit breaker reached (${dailyPnlPct.toFixed(2)}% vs -${risk.maxDailyLossPct.toFixed(2)}% limit).`;
    } else if (currentDrawdownPct >= risk.maxDrawdownPct) {
      haltReason = `Max portfolio drawdown limit breached (${currentDrawdownPct.toFixed(2)}% vs ${risk.maxDrawdownPct.toFixed(2)}% limit).`;
    }
  }

  const dailyLossUtilizationPct =
    dailyPnl < 0 ? Math.min(100, (Math.abs(dailyPnlPct) / Math.max(risk.maxDailyLossPct, 0.1)) * 100) : 0;
  const drawdownUtilizationPct = Math.min(
    100,
    (currentDrawdownPct / Math.max(risk.maxDrawdownPct, 0.1)) * 100,
  );

  return {
    startingBalance,
    balance,
    equity,
    peakEquity: nextPeak,
    dailyStartEquity,
    dailyPnl,
    dailyPnlPct,
    currentDrawdownPct,
    openExposureUsd,
    openExposurePct,
    openRiskUsd,
    openRiskPct,
    haltReason,
    dailyLossUtilizationPct,
    drawdownUtilizationPct,
  };
}

export function sizePosition(
  symbol: string,
  side: TradeSide,
  entryPrice: number,
  stopLoss: number,
  takeProfit: number,
  snapshot: RiskSnapshot,
  positions: OpenPosition[],
  risk: RiskConfig,
  allowHedge = false,
  riskScale = 1.0,
): PositionSizingResult {
  const spec = getInstrument(symbol);
  const qtyDecimals = spec?.qtyDecimals ?? 4;

  if (snapshot.haltReason) {
    return {
      allowed: false,
      reason: snapshot.haltReason,
      quantity: 0,
      notionalUsd: 0,
      riskAmountUsd: 0,
      stopDistance: Math.abs(entryPrice - stopLoss),
      stopLoss,
      takeProfit,
    };
  }

  if (positions.length >= risk.maxOpenPositions) {
    return {
      allowed: false,
      reason: `Max open positions cap (${risk.maxOpenPositions}) reached.`,
      quantity: 0,
      notionalUsd: 0,
      riskAmountUsd: 0,
      stopDistance: Math.abs(entryPrice - stopLoss),
      stopLoss,
      takeProfit,
    };
  }

  if (allowHedge) {
    if (positions.some((p) => p.symbol === symbol && p.side === side)) {
      return {
        allowed: false,
        reason: `Active ${side} position already open for ${symbol}.`,
        quantity: 0,
        notionalUsd: 0,
        riskAmountUsd: 0,
        stopDistance: Math.abs(entryPrice - stopLoss),
        stopLoss,
        takeProfit,
      };
    }
  } else if (positions.some((p) => p.symbol === symbol)) {
    return {
      allowed: false,
      reason: `Active position already open for ${symbol}.`,
      quantity: 0,
      notionalUsd: 0,
      riskAmountUsd: 0,
      stopDistance: Math.abs(entryPrice - stopLoss),
      stopLoss,
      takeProfit,
    };
  }

  const stopDistance = Math.abs(entryPrice - stopLoss);
  if (stopDistance <= 0 || entryPrice <= 0 || snapshot.equity <= 0) {
    return {
      allowed: false,
      reason: 'Invalid entry price or stop-loss distance.',
      quantity: 0,
      notionalUsd: 0,
      riskAmountUsd: 0,
      stopDistance: 0,
      stopLoss,
      takeProfit,
    };
  }

  // Fixed-fractional risk sizing
  const safeScale = Math.max(0.2, Math.min(2.0, riskScale));
  const targetRiskUsd = snapshot.equity * ((risk.riskPerTradePct * safeScale) / 100);
  let rawQty = targetRiskUsd / stopDistance;

  // Enforce per-asset (or per-leg when hedging) exposure cap
  const maxNotionalUsd = snapshot.equity * (risk.maxAssetExposurePct / 100);
  if (rawQty * entryPrice > maxNotionalUsd) {
    rawQty = maxNotionalUsd / entryPrice;
  }

  // Ensure total notional fits within available equity (up to 1.5x margin, 2.0x when hedging opposing legs)
  const marginMult = allowHedge ? 2.0 : 1.5;
  const remainingBuyingPower = Math.max(0, snapshot.equity * marginMult - snapshot.openExposureUsd);
  if (rawQty * entryPrice > remainingBuyingPower) {
    rawQty = remainingBuyingPower / entryPrice;
  }

  const quantity = roundTo(rawQty, qtyDecimals);
  if (quantity <= 0) {
    return {
      allowed: false,
      reason: `Calculated size rounds to 0 under ${risk.riskPerTradePct}% risk and ${risk.maxAssetExposurePct}% exposure cap.`,
      quantity: 0,
      notionalUsd: 0,
      riskAmountUsd: 0,
      stopDistance,
      stopLoss,
      takeProfit,
    };
  }

  const notionalUsd = quantity * entryPrice;
  const riskAmountUsd = quantity * stopDistance;

  return {
    allowed: true,
    quantity,
    notionalUsd,
    riskAmountUsd,
    stopDistance,
    stopLoss,
    takeProfit,
  };
}

export function applyTrailingStop(
  pos: OpenPosition,
  currentPrice: number,
  atr: number,
  risk: RiskConfig,
  priceDecimals: number,
): { stopLoss: number; moved: boolean; trailingActive: boolean; note?: string } {
  if (!risk.trailingStopEnabled && !risk.moveToBreakevenAt1R) {
    return { stopLoss: pos.stopLoss, moved: false, trailingActive: pos.trailingActive };
  }

  const initialRiskDist = Math.abs(pos.entryPrice - pos.initialStopLoss);
  if (initialRiskDist <= 0) {
    return { stopLoss: pos.stopLoss, moved: false, trailingActive: pos.trailingActive };
  }

  const favorableMove =
    pos.side === 'LONG' ? currentPrice - pos.entryPrice : pos.entryPrice - currentPrice;
  const currentR = favorableMove / initialRiskDist;

  let nextStop = pos.stopLoss;
  let note: string | undefined;
  let trailingActive = pos.trailingActive;

  // Move to breakeven (+ small fee cushion) at +1R
  if (risk.moveToBreakevenAt1R && currentR >= 1.0) {
    const buffer = pos.entryPrice * 0.0008;
    const breakeven =
      pos.side === 'LONG'
        ? roundTo(pos.entryPrice + buffer, priceDecimals)
        : roundTo(pos.entryPrice - buffer, priceDecimals);

    if (pos.side === 'LONG' && breakeven > nextStop) {
      nextStop = breakeven;
      trailingActive = true;
      note = `Moved ${pos.symbol} stop to breakeven (${breakeven}) at +${currentR.toFixed(2)}R.`;
    } else if (pos.side === 'SHORT' && breakeven < nextStop) {
      nextStop = breakeven;
      trailingActive = true;
      note = `Moved ${pos.symbol} stop to breakeven (${breakeven}) at +${currentR.toFixed(2)}R.`;
    }
  }

  // ATR trailing stop ratchet beyond +1.35R
  if (risk.trailingStopEnabled && currentR >= 1.35) {
    const trailDist = Math.max(atr * (risk.atrStopMultiplier * 0.85), initialRiskDist * 0.65);
    const candidate =
      pos.side === 'LONG'
        ? roundTo(currentPrice - trailDist, priceDecimals)
        : roundTo(currentPrice + trailDist, priceDecimals);

    if (pos.side === 'LONG' && candidate > nextStop) {
      nextStop = candidate;
      trailingActive = true;
      note = `Trailed ${pos.symbol} stop up to ${candidate} (${currentR.toFixed(2)}R).`;
    } else if (pos.side === 'SHORT' && candidate < nextStop) {
      nextStop = candidate;
      trailingActive = true;
      note = `Trailed ${pos.symbol} stop down to ${candidate} (${currentR.toFixed(2)}R).`;
    }
  }

  return {
    stopLoss: nextStop,
    moved: nextStop !== pos.stopLoss,
    trailingActive,
    note,
  };
}
