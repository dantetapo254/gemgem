import type {
  BacktestResult,
  Candle,
  ClosedTrade,
  FeedSource,
  OpenPosition,
  RiskConfig,
  StrategyId,
  StrategyParameters,
  StrategySignal,
  Timeframe,
} from './types.ts';
import {
  DEFAULT_STRATEGY_PARAMS,
  getInstrument,
  roundTo,
} from './types.ts';
import { applyTrailingStop, calculateStopAndTarget, evaluateRiskSnapshot, sizePosition } from './risk.ts';

// ------------------------------------------------------------------
// Quantitative Technical Indicators
// ------------------------------------------------------------------
export function calcEMA(values: number[], period: number): number[] {
  const result = new Array<number>(values.length).fill(NaN);
  if (values.length < period || period <= 0) return result;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  result[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    result[i] = prev;
  }
  return result;
}

export function calcSMA(values: number[], period: number): number[] {
  const result = new Array<number>(values.length).fill(NaN);
  if (values.length < period || period <= 0) return result;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) result[i] = sum / period;
  }
  return result;
}

export function calcStdDev(values: number[], period: number): number[] {
  const sma = calcSMA(values, period);
  const result = new Array<number>(values.length).fill(NaN);
  for (let i = period - 1; i < values.length; i++) {
    let variance = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = values[j] - sma[i];
      variance += diff * diff;
    }
    result[i] = Math.sqrt(variance / period);
  }
  return result;
}

export function calcRSI(closes: number[], period = 14): number[] {
  const result = new Array<number>(closes.length).fill(NaN);
  if (closes.length <= period) return result;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const change = closes[i] - closes[i - 1];
    if (change >= 0) gainSum += change;
    else lossSum += -change;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  result[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i++) {
    const change = closes[i] - closes[i - 1];
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? -change : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    result[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return result;
}

export function calcATR(candles: Candle[], period = 14): number[] {
  const result = new Array<number>(candles.length).fill(NaN);
  if (candles.length <= period) return result;
  const trs: number[] = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - prevClose),
      Math.abs(candles[i].low - prevClose),
    );
    trs.push(tr);
  }
  let sum = 0;
  for (let i = 1; i <= period; i++) sum += trs[i];
  let prev = sum / period;
  result[period] = prev;
  for (let i = period + 1; i < candles.length; i++) {
    prev = (prev * (period - 1) + trs[i]) / period;
    result[i] = prev;
  }
  return result;
}

export function calcADX(candles: Candle[], period = 14): number[] {
  const result = new Array<number>(candles.length).fill(NaN);
  if (candles.length < period * 2 + 1) return result;
  const plusDM: number[] = [0];
  const minusDM: number[] = [0];
  const trs: number[] = [candles[0].high - candles[0].low];

  for (let i = 1; i < candles.length; i++) {
    const upMove = candles[i].high - candles[i - 1].high;
    const downMove = candles[i - 1].low - candles[i].low;
    plusDM.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDM.push(downMove > upMove && downMove > 0 ? downMove : 0);
    trs.push(
      Math.max(
        candles[i].high - candles[i].low,
        Math.abs(candles[i].high - candles[i - 1].close),
        Math.abs(candles[i].low - candles[i - 1].close),
      ),
    );
  }

  let trSmooth = 0;
  let plusSmooth = 0;
  let minusSmooth = 0;
  for (let i = 1; i <= period; i++) {
    trSmooth += trs[i];
    plusSmooth += plusDM[i];
    minusSmooth += minusDM[i];
  }

  const dxArr: number[] = new Array<number>(candles.length).fill(NaN);
  for (let i = period; i < candles.length; i++) {
    if (i > period) {
      trSmooth = trSmooth - trSmooth / period + trs[i];
      plusSmooth = plusSmooth - plusSmooth / period + plusDM[i];
      minusSmooth = minusSmooth - minusSmooth / period + minusDM[i];
    }
    const plusDI = trSmooth === 0 ? 0 : (100 * plusSmooth) / trSmooth;
    const minusDI = trSmooth === 0 ? 0 : (100 * minusSmooth) / trSmooth;
    const diSum = plusDI + minusDI;
    dxArr[i] = diSum === 0 ? 0 : (100 * Math.abs(plusDI - minusDI)) / diSum;
  }

  let dxSum = 0;
  for (let i = period; i < period * 2; i++) dxSum += dxArr[i] || 0;
  let adx = dxSum / period;
  result[period * 2 - 1] = adx;
  for (let i = period * 2; i < candles.length; i++) {
    adx = (adx * (period - 1) + (dxArr[i] || 0)) / period;
    result[i] = adx;
  }
  return result;
}

export function calcMACD(
  closes: number[],
  fast = 12,
  slow = 26,
  signal = 9,
): { macd: number[]; signal: number[]; histogram: number[] } {
  const emaFast = calcEMA(closes, fast);
  const emaSlow = calcEMA(closes, slow);
  const macd = closes.map((_, i) =>
    Number.isFinite(emaFast[i]) && Number.isFinite(emaSlow[i]) ? emaFast[i] - emaSlow[i] : NaN,
  );
  const validStart = macd.findIndex((v) => Number.isFinite(v));
  const sig = new Array<number>(closes.length).fill(NaN);
  if (validStart >= 0) {
    const tail = calcEMA(macd.slice(validStart), signal);
    for (let i = 0; i < tail.length; i++) {
      sig[validStart + i] = tail[i];
    }
  }
  const histogram = macd.map((v, i) =>
    Number.isFinite(v) && Number.isFinite(sig[i]) ? v - sig[i] : NaN,
  );
  return { macd, signal: sig, histogram };
}

export function calcRollingVWAP(candles: Candle[], lookback = 24): number[] {
  const result = new Array<number>(candles.length).fill(NaN);
  for (let i = lookback - 1; i < candles.length; i++) {
    let pv = 0;
    let vol = 0;
    for (let j = i - lookback + 1; j <= i; j++) {
      const typical = (candles[j].high + candles[j].low + candles[j].close) / 3;
      const v = Math.max(candles[j].volume, 1e-6);
      pv += typical * v;
      vol += v;
    }
    result[i] = vol > 0 ? pv / vol : candles[i].close;
  }
  return result;
}

// ------------------------------------------------------------------
// Strategy Signal Evaluation
// ------------------------------------------------------------------
export function evaluateStrategyAtIndex(
  symbol: string,
  strategyId: StrategyId,
  candles: Candle[],
  idx: number,
  risk: RiskConfig,
  params: StrategyParameters = DEFAULT_STRATEGY_PARAMS,
): StrategySignal {
  const spec = getInstrument(symbol);
  const decimals = spec?.priceDecimals ?? 2;
  const current = candles[idx];
  const closes = candles.slice(0, idx + 1).map((c) => c.close);
  const atrSeries = calcATR(candles.slice(0, idx + 1), 14);
  const atr = Number.isFinite(atrSeries[idx]) ? atrSeries[idx] : current.close * 0.008;

  let direction: 'LONG' | 'SHORT' | 'HOLD' = 'HOLD';
  let strength = 35;
  let reason = 'No qualifying signal confluence on latest bar.';
  let indicators: Record<string, number> = { atr: roundTo(atr, decimals) };

  if (idx < 60) {
    return {
      symbol,
      strategyId,
      direction: 'HOLD',
      strength: 0,
      entryPrice: current.close,
      stopLoss: current.close,
      takeProfit: current.close,
      atr,
      reason: 'Warming up indicator window (minimum 60 bars required).',
      indicators,
      timestamp: current.time,
    };
  }

  if (strategyId === 'ema_vwap_scalp') {
    const p = params.ema_vwap_scalp;
    const fast = calcEMA(closes, p.fastEma);
    const slow = calcEMA(closes, p.slowEma);
    const rsi = calcRSI(closes, p.rsiPeriod);
    const vwap = calcRollingVWAP(candles.slice(0, idx + 1), p.vwapLookback);

    const fNow = fast[idx];
    const sNow = slow[idx];
    const rNow = Number.isFinite(rsi[idx]) ? rsi[idx] : 50;
    const rPrev = Number.isFinite(rsi[idx - 1]) ? rsi[idx - 1] : 50;
    const vNow = Number.isFinite(vwap[idx]) ? vwap[idx] : current.close;

    const avgVolWindow = candles.slice(Math.max(0, idx - 16), idx);
    const avgVol = avgVolWindow.reduce((sum, c) => sum + c.volume, 0) / Math.max(1, avgVolWindow.length);
    const relVol = avgVol > 0 ? current.volume / avgVol : 1;

    const prevLowTouchedFast = candles[idx - 1].low <= fast[idx - 1] * 1.0015 || current.low <= fNow * 1.0012;
    const prevHighTouchedFast = candles[idx - 1].high >= fast[idx - 1] * 0.9985 || current.high >= fNow * 0.9988;

    indicators = {
      [`ema${p.fastEma}`]: roundTo(fNow, decimals),
      [`ema${p.slowEma}`]: roundTo(sNow, decimals),
      vwap: roundTo(vNow, decimals),
      rsi: roundTo(rNow, 1),
      relVol: roundTo(relVol, 2),
      atr: roundTo(atr, decimals),
    };

    const bullMicro =
      fNow > sNow &&
      current.close > vNow &&
      current.close > fNow &&
      prevLowTouchedFast &&
      rNow >= 48 &&
      rNow <= 74 &&
      rNow >= rPrev &&
      relVol >= p.minPullbackVolume;

    const bearMicro =
      fNow < sNow &&
      current.close < vNow &&
      current.close < fNow &&
      prevHighTouchedFast &&
      rNow <= 52 &&
      rNow >= 26 &&
      rNow <= rPrev &&
      relVol >= p.minPullbackVolume;

    if (bullMicro) {
      direction = 'LONG';
      strength = Math.min(95, Math.round(68 + Math.min(20, (relVol - 0.8) * 16)));
      reason = `Bullish micro-pullback scalp above VWAP (${roundTo(vNow, decimals)}); EMA(${p.fastEma}>${p.slowEma}), RSI ${rNow.toFixed(1)}, ${relVol.toFixed(2)}× vol.`;
    } else if (bearMicro) {
      direction = 'SHORT';
      strength = Math.min(95, Math.round(68 + Math.min(20, (relVol - 0.8) * 16)));
      reason = `Bearish micro-pullback scalp below VWAP (${roundTo(vNow, decimals)}); EMA(${p.fastEma}<${p.slowEma}), RSI ${rNow.toFixed(1)}, ${relVol.toFixed(2)}× vol.`;
    } else {
      strength = Math.round(Math.min(55, Math.abs(rNow - 50) * 1.4));
      reason = `Monitoring micro-pullback: VWAP ${roundTo(vNow, decimals)}, RSI ${rNow.toFixed(1)}, ${relVol.toFixed(2)}× vol.`;
    }
  } else if (strategyId === 'ema_adx_trend') {
    const p = params.ema_adx_trend;
    const fast = calcEMA(closes, p.fastEma);
    const slow = calcEMA(closes, p.slowEma);
    const trend = calcEMA(closes, p.trendEma);
    const adx = calcADX(candles.slice(0, idx + 1), p.adxPeriod);

    const fNow = fast[idx];
    const fPrev = fast[idx - 1];
    const sNow = slow[idx];
    const sPrev = slow[idx - 1];
    const tNow = trend[idx];
    const adxNow = Number.isFinite(adx[idx]) ? adx[idx] : 18;

    indicators = {
      [`ema${p.fastEma}`]: roundTo(fNow, decimals),
      [`ema${p.slowEma}`]: roundTo(sNow, decimals),
      [`ema${p.trendEma}`]: roundTo(tNow, decimals),
      adx: roundTo(adxNow, 1),
      atr: roundTo(atr, decimals),
    };

    const bullCross = fPrev <= sPrev && fNow > sNow;
    const bearCross = fPrev >= sPrev && fNow < sNow;
    const bullAlign = fNow > sNow && current.close > tNow;
    const bearAlign = fNow < sNow && current.close < tNow;

    if ((bullCross || (bullAlign && closes[idx - 1] <= sPrev)) && current.close > tNow && adxNow >= p.adxThreshold) {
      direction = 'LONG';
      strength = Math.min(95, Math.round(62 + (adxNow - p.adxThreshold) * 1.4));
      reason = `Bullish EMA(${p.fastEma}/${p.slowEma}) alignment above EMA(${p.trendEma}) with ADX ${adxNow.toFixed(1)}.`;
    } else if ((bearCross || (bearAlign && closes[idx - 1] >= sPrev)) && current.close < tNow && adxNow >= p.adxThreshold) {
      direction = 'SHORT';
      strength = Math.min(95, Math.round(62 + (adxNow - p.adxThreshold) * 1.4));
      reason = `Bearish EMA(${p.fastEma}/${p.slowEma}) alignment below EMA(${p.trendEma}) with ADX ${adxNow.toFixed(1)}.`;
    } else {
      strength = Math.min(58, Math.round(adxNow * 1.8));
      reason = bullAlign
        ? `Uptrend bias active; awaiting pullback cross or ADX ≥ ${p.adxThreshold} (now ${adxNow.toFixed(1)}).`
        : bearAlign
          ? `Downtrend bias active; awaiting breakdown trigger or ADX ≥ ${p.adxThreshold} (now ${adxNow.toFixed(1)}).`
          : `Trend ribbon mixed; ADX ${adxNow.toFixed(1)} below confirmation threshold.`;
    }
  } else if (strategyId === 'rsi_bollinger_mr') {
    const p = params.rsi_bollinger_mr;
    const rsi = calcRSI(closes, p.rsiPeriod);
    const mid = calcSMA(closes, p.bbPeriod);
    const std = calcStdDev(closes, p.bbPeriod);
    const upper = mid[idx] + p.bbStdDev * std[idx];
    const lower = mid[idx] - p.bbStdDev * std[idx];
    const rsiNow = rsi[idx];
    const rsiPrev = rsi[idx - 1];
    const prevClose = closes[idx - 1];
    const prevLower = mid[idx - 1] - p.bbStdDev * std[idx - 1];
    const prevUpper = mid[idx - 1] + p.bbStdDev * std[idx - 1];

    indicators = {
      rsi: roundTo(rsiNow, 1),
      bbUpper: roundTo(upper, decimals),
      bbMid: roundTo(mid[idx], decimals),
      bbLower: roundTo(lower, decimals),
      atr: roundTo(atr, decimals),
    };

    if ((prevClose < prevLower || current.close <= lower * 1.001) && rsiNow <= p.rsiOversold + 6 && rsiNow > rsiPrev) {
      direction = 'LONG';
      strength = Math.min(94, Math.round(64 + (p.rsiOversold + 8 - rsiNow) * 1.8));
      reason = `Mean-reversion bounce: RSI turning up (${rsiPrev.toFixed(1)} → ${rsiNow.toFixed(1)}) off lower Bollinger Band.`;
    } else if ((prevClose > prevUpper || current.close >= upper * 0.999) && rsiNow >= p.rsiOverbought - 6 && rsiNow < rsiPrev) {
      direction = 'SHORT';
      strength = Math.min(94, Math.round(64 + (rsiNow - (p.rsiOverbought - 8)) * 1.8));
      reason = `Mean-reversion fade: RSI rolling over (${rsiPrev.toFixed(1)} → ${rsiNow.toFixed(1)}) at upper Bollinger Band.`;
    } else {
      strength = Math.round(Math.abs(rsiNow - 50) * 1.1);
      reason = `Price inside Bollinger envelope; RSI ${rsiNow.toFixed(1)} (bands ${p.rsiOversold}/${p.rsiOverbought}).`;
    }
  } else if (strategyId === 'donchian_breakout') {
    const p = params.donchian_breakout;
    let highN = -Infinity;
    let lowN = Infinity;
    let volSum = 0;
    const start = Math.max(0, idx - p.channelPeriod);
    for (let i = start; i < idx; i++) {
      if (candles[i].high > highN) highN = candles[i].high;
      if (candles[i].low < lowN) lowN = candles[i].low;
      volSum += candles[i].volume;
    }
    const avgVol = volSum / Math.max(1, idx - start);
    const relVol = avgVol > 0 ? current.volume / avgVol : 1;

    indicators = {
      donchianHigh: roundTo(highN, decimals),
      donchianLow: roundTo(lowN, decimals),
      relVolume: roundTo(relVol, 2),
      atr: roundTo(atr, decimals),
    };

    if (current.close > highN && relVol >= p.volumeMultiplier) {
      direction = 'LONG';
      strength = Math.min(96, Math.round(65 + (relVol - p.volumeMultiplier) * 20));
      reason = `Upside ${p.channelPeriod}-bar breakout with ${relVol.toFixed(2)}× relative volume.`;
    } else if (current.close < lowN && relVol >= p.volumeMultiplier) {
      direction = 'SHORT';
      strength = Math.min(96, Math.round(65 + (relVol - p.volumeMultiplier) * 20));
      reason = `Downside ${p.channelPeriod}-bar breakdown with ${relVol.toFixed(2)}× relative volume.`;
    } else {
      const range = Math.max(highN - lowN, 1e-8);
      const pos = ((current.close - lowN) / range) * 100;
      strength = Math.round(Math.abs(pos - 50));
      reason = `Range position ${pos.toFixed(0)}% of ${p.channelPeriod}-bar channel; volume ${relVol.toFixed(2)}× avg.`;
    }
  } else if (strategyId === 'dual_side_hedge') {
    const p = params.dual_side_hedge;
    const fast = calcEMA(closes, 9);
    const slow = calcEMA(closes, 21);
    const fNow = fast[idx];
    const sNow = slow[idx];
    const bullBias = fNow >= sNow;
    direction = bullBias ? 'LONG' : 'SHORT';
    strength = Math.min(92, Math.round(68 + Math.min(20, (Math.abs(fNow - sNow) / Math.max(atr, 1e-6)) * 14)));
    indicators = {
      ema9: roundTo(fNow, decimals),
      ema21: roundTo(sNow, decimals),
      triggerAtr: p.hedgeTriggerAtr,
      lotRatio: p.hedgeLotRatio,
      atr: roundTo(atr, decimals),
    };
    reason = p.autoOpenBoth
      ? `Auto-hedge armed: paired LONG + SHORT legs (${p.hedgeLotRatio.toFixed(2)}× ratio · SL ${p.stopLossAtr}× / TP ${p.takeProfitAtr}× ATR).`
      : `Bias ${direction} (${p.hedgeTriggerAtr.toFixed(1)}× ATR adverse hedge trigger · ${p.hedgeLotRatio.toFixed(2)}× ratio).`;
  } else if (strategyId === 'scalp_hedge') {
    const p = params.scalp_hedge;
    const fast = calcEMA(closes, p.fastEma);
    const slow = calcEMA(closes, p.slowEma);
    const fNow = fast[idx];
    const sNow = slow[idx];
    const rsi = calcRSI(closes, 7);
    const rNow = Number.isFinite(rsi[idx]) ? rsi[idx] : 50;
    const bull = fNow >= sNow && rNow >= 46;
    const bear = fNow < sNow && rNow <= 54;
    direction = bull ? 'LONG' : bear ? 'SHORT' : fNow >= sNow ? 'LONG' : 'SHORT';
    strength = Math.min(95, Math.round(70 + Math.min(20, Math.abs(rNow - 50) * 0.7)));
    indicators = {
      [`ema${p.fastEma}`]: roundTo(fNow, decimals),
      [`ema${p.slowEma}`]: roundTo(sNow, decimals),
      rsi7: roundTo(rNow, 1),
      zoneAtr: p.zoneAtr,
      mult: p.recoveryMultiplier,
      atr: roundTo(atr, decimals),
    };
    reason = `Scalp hedge bias ${direction} · zone ${p.zoneAtr}× ATR · ${p.recoveryMultiplier.toFixed(2)}× recovery · +${p.basketTargetPct.toFixed(2)}% basket TP.`;
  } else {
    const p = params.vwap_macd_reclaim;
    const vwap = calcRollingVWAP(candles.slice(0, idx + 1), p.vwapLookback);
    const { histogram } = calcMACD(closes, p.macdFast, p.macdSlow, p.macdSignal);
    const vNow = vwap[idx];
    const vPrev = vwap[idx - 1];
    const hNow = histogram[idx];
    const hPrev = histogram[idx - 1];
    const prevClose = closes[idx - 1];

    indicators = {
      vwap: roundTo(vNow, decimals),
      macdHist: roundTo(hNow, Math.min(6, decimals + 2)),
      atr: roundTo(atr, decimals),
    };

    if (
      ((prevClose <= vPrev && current.close > vNow) || (current.close > vNow && hPrev <= 0 && hNow > 0)) &&
      hNow > 0 &&
      hNow > hPrev
    ) {
      direction = 'LONG';
      strength = Math.min(92, Math.round(64 + Math.min(25, Math.abs(current.close - vNow) / Math.max(atr, 1e-6) * 18)));
      reason = `Bullish reclaim above rolling VWAP (${roundTo(vNow, decimals)}) with expanding MACD histogram.`;
    } else if (
      ((prevClose >= vPrev && current.close < vNow) || (current.close < vNow && hPrev >= 0 && hNow < 0)) &&
      hNow < 0 &&
      hNow < hPrev
    ) {
      direction = 'SHORT';
      strength = Math.min(92, Math.round(64 + Math.min(25, Math.abs(current.close - vNow) / Math.max(atr, 1e-6) * 18)));
      reason = `Bearish rejection below rolling VWAP (${roundTo(vNow, decimals)}) with negative MACD expansion.`;
    } else {
      strength = Math.round(current.close > vNow ? 48 : 42);
      reason = current.close > vNow
        ? `Trading above rolling VWAP; awaiting MACD momentum expansion.`
        : `Trading below rolling VWAP; awaiting MACD breakdown or reclaim.`;
    }
  }

  const sideForLevels = direction === 'SHORT' ? 'SHORT' : 'LONG';
  const effectiveRisk =
    strategyId === 'dual_side_hedge'
      ? {
          ...risk,
          atrStopMultiplier: params.dual_side_hedge.stopLossAtr,
          rewardToRisk: params.dual_side_hedge.takeProfitAtr / Math.max(params.dual_side_hedge.stopLossAtr, 0.2),
        }
      : risk;
  const levels = calculateStopAndTarget(sideForLevels, current.close, atr, effectiveRisk, decimals);

  return {
    symbol,
    strategyId,
    direction,
    strength,
    entryPrice: roundTo(current.close, decimals),
    stopLoss: levels.stopLoss,
    takeProfit: levels.takeProfit,
    atr: roundTo(atr, decimals),
    reason,
    indicators,
    timestamp: current.time,
  };
}

// ------------------------------------------------------------------
// Historical Candle-by-Candle Backtester (identical math to live engine)
// ------------------------------------------------------------------
export function runBacktest(
  symbol: string,
  strategyId: StrategyId,
  timeframe: Timeframe,
  candles: Candle[],
  feedSource: FeedSource,
  initialCapital: number,
  risk: RiskConfig,
  params: StrategyParameters = DEFAULT_STRATEGY_PARAMS,
): BacktestResult {
  const spec = getInstrument(symbol);
  const priceDecimals = spec?.priceDecimals ?? 2;
  const slippageRate = risk.slippageBps / 10000;
  const feeRate = risk.commissionPct / 100;

  let balance = initialCapital;
  let peakEquity = initialCapital;
  let dailyStartEquity = initialCapital;
  let lastDayKey = '';
  let haltReason: string | null = null;
  let openPositions: OpenPosition[] = [];
  const trades: ClosedTrade[] = [];
  const equityCurve: { time: number; equity: number; price: number; drawdownPct: number }[] = [];
  const isHedgeStrategy = strategyId === 'dual_side_hedge' || strategyId === 'scalp_hedge';
  const isScalpHedge = strategyId === 'scalp_hedge';
  const effectiveBtRisk: RiskConfig =
    strategyId === 'dual_side_hedge'
      ? {
          ...risk,
          maxOpenPositions: Math.max(risk.maxOpenPositions, 2),
          atrStopMultiplier: params.dual_side_hedge.stopLossAtr,
          rewardToRisk: params.dual_side_hedge.takeProfitAtr / Math.max(params.dual_side_hedge.stopLossAtr, 0.2),
        }
      : isScalpHedge
        ? {
            ...risk,
            maxOpenPositions: Math.max(risk.maxOpenPositions, params.scalp_hedge.maxLayers),
            atrStopMultiplier: Math.max(risk.atrStopMultiplier, 2.8),
            rewardToRisk: 2.0,
          }
        : risk;

  for (let i = 60; i < candles.length; i++) {
    const bar = candles[i];
    const dayKey = new Date(bar.time).toISOString().slice(0, 10);
    if (dayKey !== lastDayKey) {
      lastDayKey = dayKey;
      const openUnrl = openPositions.reduce((s, p) => s + p.unrealizedPnl, 0);
      dailyStartEquity = balance + openUnrl;
      if (haltReason && haltReason.startsWith('Daily loss')) {
        haltReason = null;
      }
    }

    // 1. Manage all open positions against bar high/low
    const surviving: OpenPosition[] = [];
    for (const openPos of openPositions) {
      const hitStop =
        openPos.side === 'LONG' ? bar.low <= openPos.stopLoss : bar.high >= openPos.stopLoss;
      const hitTarget =
        openPos.side === 'LONG' ? bar.high >= openPos.takeProfit : bar.low <= openPos.takeProfit;

      if (hitStop || hitTarget) {
        const rawExit = hitStop ? openPos.stopLoss : openPos.takeProfit;
        const exitPrice = roundTo(
          openPos.side === 'LONG'
            ? rawExit * (1 - (hitStop ? slippageRate : 0))
            : rawExit * (1 + (hitStop ? slippageRate : 0)),
          priceDecimals,
        );
        const exitFee = openPos.quantity * exitPrice * feeRate;
        const grossPnl =
          openPos.side === 'LONG'
            ? (exitPrice - openPos.entryPrice) * openPos.quantity
            : (openPos.entryPrice - exitPrice) * openPos.quantity;
        const totalFees = openPos.feesPaid + exitFee;
        const realizedPnl = grossPnl - totalFees;
        const rMultiple = openPos.riskAmount > 0 ? realizedPnl / openPos.riskAmount : 0;

        balance += realizedPnl;
        trades.push({
          id: `bt_${i}_${trades.length + 1}`,
          symbol,
          broker: spec?.defaultBroker ?? 'paper',
          strategyId,
          side: openPos.side,
          quantity: openPos.quantity,
          entryPrice: openPos.entryPrice,
          exitPrice,
          stopLoss: openPos.stopLoss,
          takeProfit: openPos.takeProfit,
          realizedPnl,
          rMultiple,
          fees: totalFees,
          exitReason: hitStop ? (openPos.trailingActive ? 'Trailing Stop' : 'Stop Loss') : 'Take Profit',
          openedAt: openPos.openedAt,
          closedAt: bar.time,
        });
      } else {
        openPos.currentPrice = bar.close;
        openPos.unrealizedPnl =
          openPos.side === 'LONG'
            ? (bar.close - openPos.entryPrice) * openPos.quantity
            : (openPos.entryPrice - bar.close) * openPos.quantity;
        const atrProxy = Math.max((bar.high - bar.low) * 1.4, bar.close * 0.004);
        const trail = applyTrailingStop(openPos, bar.close, atrProxy, effectiveBtRisk, priceDecimals);
        if (trail.moved) {
          openPos.stopLoss = trail.stopLoss;
          openPos.trailingActive = trail.trailingActive;
        }
        surviving.push(openPos);
      }
    }
    openPositions = surviving;

    // Close entire scalp-hedge basket together if combined P&L reaches basketTargetPct
    if (isScalpHedge && openPositions.length >= 2) {
      const basketPnl = openPositions.reduce((s, p) => s + p.unrealizedPnl - p.feesPaid, 0);
      const targetUsd = initialCapital * (params.scalp_hedge.basketTargetPct / 100);
      if (basketPnl >= targetUsd) {
        for (const openPos of openPositions) {
          const exitFee = openPos.quantity * bar.close * feeRate;
          const grossPnl =
            openPos.side === 'LONG'
              ? (bar.close - openPos.entryPrice) * openPos.quantity
              : (openPos.entryPrice - bar.close) * openPos.quantity;
          const totalFees = openPos.feesPaid + exitFee;
          const realizedPnl = grossPnl - totalFees;
          balance += realizedPnl;
          trades.push({
            id: `bt_${i}_${trades.length + 1}`,
            symbol,
            broker: spec?.defaultBroker ?? 'paper',
            strategyId,
            side: openPos.side,
            quantity: openPos.quantity,
            entryPrice: openPos.entryPrice,
            exitPrice: bar.close,
            stopLoss: openPos.stopLoss,
            takeProfit: openPos.takeProfit,
            realizedPnl,
            rMultiple: openPos.riskAmount > 0 ? realizedPnl / openPos.riskAmount : 0,
            fees: totalFees,
            exitReason: 'Hedge Basket TP',
            openedAt: openPos.openedAt,
            closedAt: bar.time,
          });
        }
        openPositions = [];
      }
    }

    let snap = evaluateRiskSnapshot(
      initialCapital,
      balance,
      peakEquity,
      dailyStartEquity,
      openPositions,
      effectiveBtRisk,
      haltReason,
    );
    peakEquity = snap.peakEquity;
    haltReason = snap.haltReason;

    // 2. Evaluate new entry / hedge legs
    if (!haltReason) {
      const openLeg = (side: 'LONG' | 'SHORT', atrVal: number, scale: number) => {
        const entryWithSlip = roundTo(
          side === 'LONG' ? bar.close * (1 + slippageRate) : bar.close * (1 - slippageRate),
          priceDecimals,
        );
        const levels = calculateStopAndTarget(side, entryWithSlip, atrVal, effectiveBtRisk, priceDecimals);
        const sized = sizePosition(
          symbol,
          side,
          entryWithSlip,
          levels.stopLoss,
          levels.takeProfit,
          snap,
          openPositions,
          effectiveBtRisk,
          isHedgeStrategy,
          scale,
        );
        if (sized.allowed) {
          const entryFee = sized.quantity * entryWithSlip * feeRate;
          openPositions.push({
            id: `bt_open_${i}_${side}`,
            symbol,
            broker: spec?.defaultBroker ?? 'paper',
            strategyId,
            side,
            quantity: sized.quantity,
            entryPrice: entryWithSlip,
            currentPrice: entryWithSlip,
            initialStopLoss: levels.stopLoss,
            stopLoss: levels.stopLoss,
            takeProfit: levels.takeProfit,
            riskAmount: sized.riskAmountUsd,
            unrealizedPnl: 0,
            unrealizedPnlPct: 0,
            rMultiple: 0,
            feesPaid: entryFee,
            trailingActive: false,
            openedAt: bar.time,
          });
          snap = evaluateRiskSnapshot(
            initialCapital,
            balance,
            peakEquity,
            dailyStartEquity,
            openPositions,
            effectiveBtRisk,
            haltReason,
          );
        }
      };

      if (strategyId === 'dual_side_hedge') {
        const hp = params.dual_side_hedge;
        const signal = evaluateStrategyAtIndex(symbol, strategyId, candles, i, effectiveBtRisk, params);
        const hasLong = openPositions.find((p) => p.side === 'LONG');
        const hasShort = openPositions.find((p) => p.side === 'SHORT');
        if (hp.autoOpenBoth) {
          if (!hasLong) openLeg('LONG', signal.atr, 1.0);
          if (!hasShort) openLeg('SHORT', signal.atr, hp.hedgeLotRatio);
        } else if (!hasLong && !hasShort) {
          if (signal.direction === 'LONG' || signal.direction === 'SHORT') {
            openLeg(signal.direction, signal.atr, 1.0);
          }
        } else if (hasLong && !hasShort) {
          if (hasLong.entryPrice - bar.close >= Math.max(signal.atr * hp.hedgeTriggerAtr, bar.close * 0.0015)) {
            openLeg('SHORT', signal.atr, hp.hedgeLotRatio);
          }
        } else if (hasShort && !hasLong) {
          if (bar.close - hasShort.entryPrice >= Math.max(signal.atr * hp.hedgeTriggerAtr, bar.close * 0.0015)) {
            openLeg('LONG', signal.atr, hp.hedgeLotRatio);
          }
        }
      } else if (isScalpHedge) {
        const sp = params.scalp_hedge;
        const signal = evaluateStrategyAtIndex(symbol, strategyId, candles, i, effectiveBtRisk, params);
        const hasLong = openPositions.find((p) => p.side === 'LONG');
        const hasShort = openPositions.find((p) => p.side === 'SHORT');
        if (!hasLong && !hasShort) {
          if (signal.direction === 'LONG' || signal.direction === 'SHORT') {
            openLeg(signal.direction, signal.atr, 1.0);
          }
        } else if (openPositions.length < sp.maxLayers) {
          const zone = Math.max(signal.atr * sp.zoneAtr, bar.close * 0.0018);
          const scale = Math.min(2.0, Math.pow(sp.recoveryMultiplier, openPositions.length));
          if (hasLong && !hasShort && hasLong.entryPrice - bar.close >= zone) {
            openLeg('SHORT', signal.atr, scale);
          } else if (hasShort && !hasLong && bar.close - hasShort.entryPrice >= zone) {
            openLeg('LONG', signal.atr, scale);
          }
        }
      } else if (openPositions.length === 0) {
        const signal = evaluateStrategyAtIndex(symbol, strategyId, candles, i, risk, params);
        if (signal.direction === 'LONG' || signal.direction === 'SHORT') {
          openLeg(signal.direction, signal.atr, 1.0);
        }
      }
    }

    const curEquity = balance + openPositions.reduce((s, p) => s + p.unrealizedPnl, 0);
    const curPeak = Math.max(peakEquity, curEquity);
    const ddPct = curPeak > 0 ? ((curPeak - curEquity) / curPeak) * 100 : 0;
    equityCurve.push({
      time: bar.time,
      equity: roundTo(curEquity, 2),
      price: bar.close,
      drawdownPct: roundTo(ddPct, 2),
    });
  }

  // Close residual positions at final bar close for complete accounting
  if (openPositions.length > 0 && candles.length > 0) {
    const lastBar = candles[candles.length - 1];
    for (const openPos of openPositions) {
      const exitFee = openPos.quantity * lastBar.close * feeRate;
      const grossPnl =
        openPos.side === 'LONG'
          ? (lastBar.close - openPos.entryPrice) * openPos.quantity
          : (openPos.entryPrice - lastBar.close) * openPos.quantity;
      const totalFees = openPos.feesPaid + exitFee;
      const realizedPnl = grossPnl - totalFees;
      balance += realizedPnl;
      trades.push({
        id: `bt_final_${trades.length + 1}`,
        symbol,
        broker: spec?.defaultBroker ?? 'paper',
        strategyId,
        side: openPos.side,
        quantity: openPos.quantity,
        entryPrice: openPos.entryPrice,
        exitPrice: lastBar.close,
        stopLoss: openPos.stopLoss,
        takeProfit: openPos.takeProfit,
        realizedPnl,
        rMultiple: openPos.riskAmount > 0 ? realizedPnl / openPos.riskAmount : 0,
        fees: totalFees,
        exitReason: 'End of Window',
        openedAt: openPos.openedAt,
        closedAt: lastBar.time,
      });
    }
  }

  const wins = trades.filter((t) => t.realizedPnl > 0);
  const losses = trades.filter((t) => t.realizedPnl <= 0);
  const grossWin = wins.reduce((s, t) => s + t.realizedPnl, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.realizedPnl, 0));
  const maxDrawdownPct = equityCurve.reduce((m, p) => Math.max(m, p.drawdownPct), 0);

  // Per-bar return Sharpe approximation
  const barReturns: number[] = [];
  for (let i = 1; i < equityCurve.length; i++) {
    const prev = equityCurve[i - 1].equity;
    if (prev > 0) barReturns.push((equityCurve[i].equity - prev) / prev);
  }
  const meanRet = barReturns.length > 0 ? barReturns.reduce((s, r) => s + r, 0) / barReturns.length : 0;
  const variance =
    barReturns.length > 1
      ? barReturns.reduce((s, r) => s + (r - meanRet) * (r - meanRet), 0) / (barReturns.length - 1)
      : 0;
  const stdRet = Math.sqrt(variance);
  const periodsPerYear = timeframe === '1m' ? 525600 : timeframe === '5m' ? 105120 : timeframe === '15m' ? 35040 : timeframe === '4h' ? 2190 : 8760;
  const sharpeRatio = stdRet > 0 ? (meanRet / stdRet) * Math.sqrt(Math.min(periodsPerYear, 2000)) : 0;

  return {
    symbol,
    strategyId,
    timeframe,
    feedSource,
    barsEvaluated: Math.max(0, candles.length - 60),
    initialCapital,
    finalEquity: roundTo(balance, 2),
    netReturnPct: roundTo(((balance - initialCapital) / initialCapital) * 100, 2),
    maxDrawdownPct: roundTo(maxDrawdownPct, 2),
    totalTrades: trades.length,
    winningTrades: wins.length,
    losingTrades: losses.length,
    winRatePct: trades.length > 0 ? roundTo((wins.length / trades.length) * 100, 1) : 0,
    profitFactor: grossLoss > 0 ? roundTo(grossWin / grossLoss, 2) : grossWin > 0 ? 9.99 : 0,
    expectancyR:
      trades.length > 0
        ? roundTo(trades.reduce((s, t) => s + t.rMultiple, 0) / trades.length, 2)
        : 0,
    sharpeRatio: roundTo(sharpeRatio, 2),
    avgWinUsd: wins.length > 0 ? roundTo(grossWin / wins.length, 2) : 0,
    avgLossUsd: losses.length > 0 ? roundTo(grossLoss / losses.length, 2) : 0,
    equityCurve,
    trades: trades.slice().reverse(),
  };
}
