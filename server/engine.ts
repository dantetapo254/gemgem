import crypto from 'node:crypto';
import type {
  BotStatePayload,
  BotStatus,
  BrokerId,
  ClosedTrade,
  EquityPoint,
  ExecutionEvent,
  OpenPosition,
  RiskConfig,
  StrategyId,
  StrategyParameters,
  StrategySignal,
  TickerQuote,
  Timeframe,
  TradeSide,
} from '../shared/types.ts';
import {
  DEFAULT_RISK_CONFIG,
  DEFAULT_STRATEGY_PARAMS,
  getInstrument,
  roundTo,
} from '../shared/types.ts';
import {
  applyTrailingStop,
  calculateStopAndTarget,
  evaluateRiskSnapshot,
  sizePosition,
} from '../shared/risk.ts';
import { evaluateStrategyAtIndex } from '../shared/strategies.ts';
import { getAllQuotes, getMarketCandles } from './market.ts';
import { closeBrokerOrder, getBrokerStatuses, routeBrokerOrder } from './brokers.ts';

class TradingBotEngine {
  private status: BotStatus = 'paused';
  private activeBroker: BrokerId = 'paper';
  private activeStrategy: StrategyId = 'ema_adx_trend';
  private enabledStrategies: StrategyId[] = ['ema_adx_trend', 'rsi_bollinger_mr', 'donchian_breakout', 'dual_side_hedge', 'scalp_hedge'];
  private watchlist: string[] = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'EURUSD', 'XAUUSD'];
  private timeframe: Timeframe = '15m';
  private risk: RiskConfig = { ...DEFAULT_RISK_CONFIG };
  private strategyParams: StrategyParameters = structuredClone(DEFAULT_STRATEGY_PARAMS);

  private startingBalance = 25_000;
  private balance = 25_000;
  private peakEquity = 25_000;
  private dailyStartEquity = 25_000;
  private dayKey = new Date().toISOString().slice(0, 10);
  private haltReason: string | null = null;

  private quotes: TickerQuote[] = [];
  private signals: StrategySignal[] = [];
  private positions: OpenPosition[] = [];
  private trades: ClosedTrade[] = [];
  private equityCurve: EquityPoint[] = [];
  private events: ExecutionEvent[] = [];
  private lastTickAt = 0;
  private ticking = false;
  private feedMode: 'mixed' | 'live' | 'simulated' = 'simulated';
  private activeAccountLogin: string | undefined = undefined;
  private activeAccountServer: string | undefined = undefined;
  private activeAccountPassword: string | null = null;
  private lastBrokerErrMsg = '';
  private lastBrokerErrAt = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor() {
    this.seedInitialHistory();
  }

  private seedInitialHistory(): void {
    const now = Date.now();
    let eq = 25_000;
    const sample: EquityPoint[] = [];
    let peak = eq;
    // Seed a calm, realistic starting curve point sequence (represents fresh session baseline)
    for (let i = 11; i >= 0; i--) {
      peak = Math.max(peak, eq);
      sample.push({
        time: now - i * 60_000 * 5,
        equity: roundTo(eq, 2),
        balance: roundTo(eq, 2),
        drawdownPct: 0,
      });
    }
    this.equityCurve = sample;
    this.pushEvent('BOT_STATE', 'Engine ready (paused). Connect a trading account login to enable bot execution.');
  }

  private pushEvent(type: ExecutionEvent['type'], message: string, symbol?: string): void {
    this.events.unshift({
      id: `ev_${crypto.randomUUID().slice(0, 8)}`,
      time: Date.now(),
      type,
      symbol,
      message,
    });
    if (this.events.length > 60) {
      this.events.length = 60;
    }
  }

  public startLoop(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, 2_500);
  }

  public async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const today = new Date().toISOString().slice(0, 10);
      if (today !== this.dayKey) {
        this.dayKey = today;
        const snap = this.currentSnapshot();
        this.dailyStartEquity = snap.equity;
      }

      const { quotes, candlesBySymbol } = await getAllQuotes(this.timeframe);
      this.quotes = quotes;

      const liveCount = quotes.filter((q) => q.feedSource === 'binance_live').length;
      this.feedMode = liveCount === quotes.length ? 'live' : liveCount > 0 ? 'mixed' : 'simulated';

      // 1. Mark-to-market open positions, trail stops, check SL/TP fills
      const nextOpen: OpenPosition[] = [];
      for (const pos of this.positions) {
        const quote = quotes.find((q) => q.symbol === pos.symbol);
        const candlePack = candlesBySymbol.get(pos.symbol);
        if (!quote || !candlePack) {
          nextOpen.push(pos);
          continue;
        }
        const spec = getInstrument(pos.symbol);
        const decimals = spec?.priceDecimals ?? 2;
        const price = quote.price;

        const grossPnl =
          pos.side === 'LONG' ? (price - pos.entryPrice) * pos.quantity : (pos.entryPrice - price) * pos.quantity;
        const estExitFee = pos.quantity * price * (this.risk.commissionPct / 100);
        const netPnl = grossPnl - pos.feesPaid - estExitFee;

        // Fast scalping profit exit: close immediately in profit so new setups open on this same tick
        const sameSymbolCount = this.positions.filter((p) => p.symbol === pos.symbol).length;
        const isFastScalpLeg =
          pos.strategyId === 'ema_vwap_scalp' ||
          this.activeStrategy === 'ema_vwap_scalp' ||
          ((pos.strategyId === 'scalp_hedge' || this.activeStrategy === 'scalp_hedge') && sameSymbolCount === 1);
        const scalpTarget = Math.max(0.1, this.risk.scalpTargetUsd ?? 2);
        if (this.risk.scalpFastExitEnabled && isFastScalpLeg && netPnl >= scalpTarget) {
          this.closePositionRecord(pos, price, 'Scalp Profit Exit', false);
          continue;
        }

        const hitStop = pos.side === 'LONG' ? price <= pos.stopLoss : price >= pos.stopLoss;
        const hitTarget = pos.side === 'LONG' ? price >= pos.takeProfit : price <= pos.takeProfit;

        if (hitStop || hitTarget) {
          const reason = hitStop ? (pos.trailingActive ? 'Trailing Stop' : 'Stop Loss') : 'Take Profit';
          this.closePositionRecord(pos, price, reason, hitStop);
          continue;
        }

        const lastBar = candlePack.candles[candlePack.candles.length - 1];
        const atrProxy = Math.max((lastBar.high - lastBar.low) * 1.4, price * 0.005);
        const trail = applyTrailingStop(pos, price, atrProxy, this.risk, decimals);

        const unrealizedPnl = grossPnl - pos.feesPaid;
        const notional = pos.entryPrice * pos.quantity;
        const unrealizedPnlPct = notional > 0 ? (unrealizedPnl / notional) * 100 : 0;
        const rMultiple = pos.riskAmount > 0 ? unrealizedPnl / pos.riskAmount : 0;

        if (trail.moved && trail.note) {
          this.pushEvent('STOP_TRAIL', trail.note, pos.symbol);
        }

        nextOpen.push({
          ...pos,
          currentPrice: price,
          stopLoss: trail.stopLoss,
          trailingActive: trail.trailingActive,
          unrealizedPnl: roundTo(unrealizedPnl, 2),
          unrealizedPnlPct: roundTo(unrealizedPnlPct, 2),
          rMultiple: roundTo(rMultiple, 2),
        });
      }
      this.positions = nextOpen;

      // 2. Evaluate risk limits & circuit breakers
      const snap = this.currentSnapshot();
      this.peakEquity = snap.peakEquity;
      if (snap.haltReason && this.status !== 'halted') {
        this.haltReason = snap.haltReason;
        this.status = 'halted';
        this.pushEvent('RISK_HALT', snap.haltReason);
      }

      // 3. Autonomous market analysis across watched instruments
      const CORE_SCAN_STRATEGIES: StrategyId[] = [
        'ema_vwap_scalp',
        'ema_adx_trend',
        'rsi_bollinger_mr',
        'donchian_breakout',
        'vwap_macd_reclaim',
      ];
      const isDedicatedHedge =
        this.activeStrategy === 'scalp_hedge' || this.activeStrategy === 'dual_side_hedge';
      const nextSignals: StrategySignal[] = [];

      for (const symbol of this.watchlist) {
        const pack = candlesBySymbol.get(symbol);
        if (!pack || pack.candles.length < 62) continue;
        const primarySig = evaluateStrategyAtIndex(
          symbol,
          this.activeStrategy,
          pack.candles,
          pack.candles.length - 1,
          this.risk,
          this.strategyParams,
        );

        if (isDedicatedHedge || primarySig.direction !== 'HOLD') {
          nextSignals.push(primarySig);
          continue;
        }

        // Auto-pilot: evaluate all core strategies and choose the strongest setup for the current regime
        let bestSig: StrategySignal = primarySig;
        for (const stratId of CORE_SCAN_STRATEGIES) {
          if (stratId === this.activeStrategy) continue;
          const candidate = evaluateStrategyAtIndex(
            symbol,
            stratId,
            pack.candles,
            pack.candles.length - 1,
            this.risk,
            this.strategyParams,
          );
          const minStrength = this.activeStrategy === 'ema_vwap_scalp' ? 45 : 55;
          if (candidate.direction !== 'HOLD' && candidate.strength >= minStrength) {
            if (bestSig.direction === 'HOLD' || candidate.strength > bestSig.strength) {
              bestSig = candidate;
            }
          }
        }
        nextSignals.push(bestSig);
      }
      this.signals = nextSignals;

      // 4. Auto-execute qualifying signals when running
      if (this.status === 'running' && !this.haltReason) {
        if (this.activeStrategy === 'scalp_hedge') {
          const sp = this.strategyParams.scalp_hedge;
          const targetUsd = this.balance * (sp.basketTargetPct / 100);
          for (const sig of nextSignals) {
            const symPositions = this.positions.filter((p) => p.symbol === sig.symbol);
            if (symPositions.length >= 2) {
              const basketPnl = symPositions.reduce((s, p) => s + p.unrealizedPnl, 0);
              if (basketPnl >= targetUsd) {
                this.positions = this.positions.filter((p) => p.symbol !== sig.symbol);
                for (const p of symPositions) {
                  this.closePositionRecord(p, p.currentPrice, 'Hedge Basket TP', true);
                }
                continue;
              }
            }
            const openLong = symPositions.find((p) => p.side === 'LONG');
            const openShort = symPositions.find((p) => p.side === 'SHORT');
            if (!openLong && !openShort) {
              if (sig.direction === 'LONG' || sig.direction === 'SHORT') {
                await this.tryOpenOrder(sig.symbol, sig.direction, 'scalp_hedge', sig.entryPrice, sig.atr, false, 1.0);
              }
            } else if (symPositions.length < sp.maxLayers) {
              const zone = Math.max(sig.atr * sp.zoneAtr, sig.entryPrice * 0.0018);
              const scale = Math.min(2.0, Math.pow(sp.recoveryMultiplier, symPositions.length));
              if (openLong && !openShort && openLong.entryPrice - sig.entryPrice >= zone) {
                await this.tryOpenOrder(sig.symbol, 'SHORT', 'scalp_hedge', sig.entryPrice, sig.atr, false, scale);
              } else if (openShort && !openLong && sig.entryPrice - openShort.entryPrice >= zone) {
                await this.tryOpenOrder(sig.symbol, 'LONG', 'scalp_hedge', sig.entryPrice, sig.atr, false, scale);
              }
            }
          }
        } else if (this.activeStrategy === 'dual_side_hedge') {
          const hp = this.strategyParams.dual_side_hedge;
          for (const sig of nextSignals) {
            const openLong = this.positions.find((p) => p.symbol === sig.symbol && p.side === 'LONG');
            const openShort = this.positions.find((p) => p.symbol === sig.symbol && p.side === 'SHORT');
            if (hp.autoOpenBoth) {
              if (!openLong) {
                await this.tryOpenOrder(sig.symbol, 'LONG', 'dual_side_hedge', sig.entryPrice, sig.atr, false, 1.0);
              }
              if (!openShort) {
                await this.tryOpenOrder(sig.symbol, 'SHORT', 'dual_side_hedge', sig.entryPrice, sig.atr, false, hp.hedgeLotRatio);
              }
            } else if (!openLong && !openShort) {
              if (sig.direction === 'LONG' || sig.direction === 'SHORT') {
                await this.tryOpenOrder(sig.symbol, sig.direction, 'dual_side_hedge', sig.entryPrice, sig.atr, false, 1.0);
              }
            } else if (openLong && !openShort) {
              const adverseMove = openLong.entryPrice - sig.entryPrice;
              if (adverseMove >= Math.max(sig.atr * hp.hedgeTriggerAtr, sig.entryPrice * 0.0015)) {
                await this.tryOpenOrder(sig.symbol, 'SHORT', 'dual_side_hedge', sig.entryPrice, sig.atr, false, hp.hedgeLotRatio);
              }
            } else if (openShort && !openLong) {
              const adverseMove = sig.entryPrice - openShort.entryPrice;
              if (adverseMove >= Math.max(sig.atr * hp.hedgeTriggerAtr, sig.entryPrice * 0.0015)) {
                await this.tryOpenOrder(sig.symbol, 'LONG', 'dual_side_hedge', sig.entryPrice, sig.atr, false, hp.hedgeLotRatio);
              }
            }
          }
        } else {
          // Execute strongest analyzed setups first so the user only needs to press Start
          const actionable = nextSignals
            .filter((s) => s.direction === 'LONG' || s.direction === 'SHORT')
            .sort((a, b) => b.strength - a.strength);
          for (const sig of actionable) {
            const res = await this.tryOpenOrder(
              sig.symbol,
              sig.direction as TradeSide,
              sig.strategyId,
              sig.entryPrice,
              sig.atr,
              false,
            );
            if (res.ok && sig.strategyId !== this.activeStrategy) {
              this.pushEvent(
                'BOT_STATE',
                `Auto-analysis matched ${sig.symbol} ${sig.direction} via ${sig.strategyId} (${sig.strength}% strength).`,
                sig.symbol,
              );
            }
          }
        }
      }

      // 5. Append equity curve point
      const finalSnap = this.currentSnapshot();
      this.peakEquity = finalSnap.peakEquity;
      this.equityCurve.push({
        time: Date.now(),
        equity: roundTo(finalSnap.equity, 2),
        balance: roundTo(finalSnap.balance, 2),
        drawdownPct: roundTo(finalSnap.currentDrawdownPct, 2),
      });
      if (this.equityCurve.length > 180) {
        this.equityCurve.shift();
      }
      this.lastTickAt = Date.now();
    } finally {
      this.ticking = false;
    }
  }

  private currentSnapshot() {
    return evaluateRiskSnapshot(
      this.startingBalance,
      this.balance,
      this.peakEquity,
      this.dailyStartEquity,
      this.positions,
      this.risk,
      this.haltReason,
    );
  }

  private closePositionRecord(
    pos: OpenPosition,
    rawExitPrice: number,
    exitReason: string,
    applySlippage: boolean,
  ): ClosedTrade {
    const spec = getInstrument(pos.symbol);
    const decimals = spec?.priceDecimals ?? 2;
    const slipRate = applySlippage ? this.risk.slippageBps / 10000 : 0;
    const exitPrice = roundTo(
      pos.side === 'LONG' ? rawExitPrice * (1 - slipRate) : rawExitPrice * (1 + slipRate),
      decimals,
    );
    const exitFee = pos.quantity * exitPrice * (this.risk.commissionPct / 100);
    const grossPnl =
      pos.side === 'LONG' ? (exitPrice - pos.entryPrice) * pos.quantity : (pos.entryPrice - exitPrice) * pos.quantity;
    const totalFees = roundTo(pos.feesPaid + exitFee, 2);
    const realizedPnl = roundTo(grossPnl - totalFees, 2);
    const rMultiple = pos.riskAmount > 0 ? roundTo(realizedPnl / pos.riskAmount, 2) : 0;

    this.balance = roundTo(this.balance + realizedPnl, 2);

    const closed: ClosedTrade = {
      id: `tr_${crypto.randomUUID().slice(0, 8)}`,
      symbol: pos.symbol,
      broker: pos.broker,
      strategyId: pos.strategyId,
      side: pos.side,
      quantity: pos.quantity,
      entryPrice: pos.entryPrice,
      exitPrice,
      stopLoss: pos.stopLoss,
      takeProfit: pos.takeProfit,
      realizedPnl,
      rMultiple,
      fees: totalFees,
      exitReason,
      externalOrderId: pos.externalOrderId,
      openedAt: pos.openedAt,
      closedAt: Date.now(),
    };
    this.trades.unshift(closed);
    if (this.trades.length > 250) this.trades.length = 250;

    this.pushEvent(
      'ORDER_CLOSE',
      `Closed ${pos.side} ${pos.symbol} @ ${exitPrice} (${exitReason}) · PnL ${realizedPnl >= 0 ? '+' : ''}$${realizedPnl.toFixed(2)} (${rMultiple >= 0 ? '+' : ''}${rMultiple.toFixed(2)}R).`,
      pos.symbol,
    );
    if (pos.externalOrderId?.startsWith('DRV-') || pos.externalOrderId?.startsWith('EA-')) {
      void this.closeExternalPosition(pos);
    }
    return closed;
  }

  private async closeExternalPosition(pos: OpenPosition): Promise<void> {
    const res = await closeBrokerOrder(pos.broker, pos.externalOrderId, this.activeAccountLogin);
    this.pushEvent('BROKER', res.note, pos.symbol);
  }

  public async tryOpenOrder(
    symbol: string,
    side: TradeSide,
    strategyId: StrategyId | 'manual',
    referencePrice: number,
    atr: number,
    isManual: boolean,
    riskScale = 1.0,
    overrides?: { quantity?: number; riskPct?: number; stopLoss?: number; takeProfit?: number },
  ): Promise<{ ok: boolean; message: string; position?: OpenPosition }> {
    const spec = getInstrument(symbol);
    if (!spec) return { ok: false, message: `Unknown symbol ${symbol}.` };

    const allowHedge = isManual || strategyId === 'dual_side_hedge' || strategyId === 'scalp_hedge';
    const orderRisk: RiskConfig =
      strategyId === 'dual_side_hedge'
        ? {
            ...this.risk,
            atrStopMultiplier: this.strategyParams.dual_side_hedge.stopLossAtr,
            rewardToRisk:
              this.strategyParams.dual_side_hedge.takeProfitAtr /
              Math.max(this.strategyParams.dual_side_hedge.stopLossAtr, 0.2),
          }
        : strategyId === 'scalp_hedge'
          ? {
              ...this.risk,
              atrStopMultiplier: Math.max(this.risk.atrStopMultiplier, 2.8),
            }
          : overrides?.riskPct
            ? {
                ...this.risk,
                riskPerTradePct: overrides.riskPct,
              }
            : this.risk;

    const snap = this.currentSnapshot();
    const defaultLevels = calculateStopAndTarget(side, referencePrice, atr, orderRisk, spec.priceDecimals);
    const stopLoss = overrides?.stopLoss ? roundTo(overrides.stopLoss, spec.priceDecimals) : defaultLevels.stopLoss;
    const takeProfit = overrides?.takeProfit ? roundTo(overrides.takeProfit, spec.priceDecimals) : defaultLevels.takeProfit;

    if (side === 'LONG' && (stopLoss >= referencePrice || takeProfit <= referencePrice)) {
      return { ok: false, message: `For LONG ${symbol}, Stop Loss must be below ${referencePrice} and Take Profit above.` };
    }
    if (side === 'SHORT' && (stopLoss <= referencePrice || takeProfit >= referencePrice)) {
      return { ok: false, message: `For SHORT ${symbol}, Stop Loss must be above ${referencePrice} and Take Profit below.` };
    }

    const levels = { stopLoss, takeProfit };
    const useFixedLot = !overrides?.quantity && !overrides?.riskPct && this.risk.fixedLotSize > 0;
    const rawLotSize = (this.risk.fixedLotSize || 0.1) * riskScale;
    const computedLotSize = roundTo(Math.min(Math.max(rawLotSize, 0.01), 10), 2);
    const fixedUnits =
      spec.assetClass === 'forex'
        ? computedLotSize * 100_000
        : spec.assetClass === 'metal'
          ? computedLotSize * 100
          : computedLotSize;

    const sized = sizePosition(
      symbol,
      side,
      referencePrice,
      levels.stopLoss,
      levels.takeProfit,
      snap,
      this.positions,
      orderRisk,
      allowHedge,
      riskScale,
    );

    if (!sized.allowed && !overrides?.quantity && !useFixedLot) {
      if (isManual) {
        this.pushEvent('RISK_BLOCK', `Blocked ${side} ${symbol}: ${sized.reason}`, symbol);
      }
      return { ok: false, message: sized.reason || 'Risk engine rejected order.' };
    }

    if ((overrides?.quantity || useFixedLot) && snap.haltReason) {
      return { ok: false, message: snap.haltReason };
    }
    if ((overrides?.quantity || useFixedLot) && this.positions.length >= orderRisk.maxOpenPositions) {
      return { ok: false, message: `Max open positions cap (${orderRisk.maxOpenPositions}) reached.` };
    }
    if (overrides?.quantity || useFixedLot) {
      if (allowHedge) {
        if (this.positions.some((p) => p.symbol === symbol && p.side === side)) {
          return { ok: false, message: `Active ${side} position already open for ${symbol}.` };
        }
      } else if (this.positions.some((p) => p.symbol === symbol)) {
        return { ok: false, message: `Active position already open for ${symbol}.` };
      }
    }

    const finalQuantity = overrides?.quantity
      ? roundTo(overrides.quantity, Math.max(spec.qtyDecimals, 2))
      : useFixedLot
        ? roundTo(fixedUnits, Math.max(spec.qtyDecimals, 2))
        : sized.quantity;
    if (finalQuantity <= 0) {
      return { ok: false, message: 'Order quantity must be greater than zero.' };
    }
    const positionLotSize = useFixedLot
      ? computedLotSize
      : spec.assetClass === 'forex'
        ? roundTo(Math.min(Math.max(finalQuantity / 100_000, 0.01), 10), 2)
        : spec.assetClass === 'metal'
          ? roundTo(Math.min(Math.max(finalQuantity / 100, 0.01), 10), 2)
          : roundTo(Math.min(Math.max(finalQuantity, 0.01), 10), 2);
    const finalRiskUsd = roundTo(Math.abs(referencePrice - levels.stopLoss) * finalQuantity, 2);

    const exec = await routeBrokerOrder({
      broker: this.activeBroker,
      symbol,
      side,
      quantity: finalQuantity,
      lotSize: positionLotSize,
      referencePrice,
      stopLoss: levels.stopLoss,
      takeProfit: levels.takeProfit,
      riskAmountUsd: finalRiskUsd,
      slippageBps: this.risk.slippageBps,
      accountLogin: this.activeAccountLogin,
      accountServer: this.activeAccountServer,
      accountPassword: this.activeAccountPassword ?? undefined,
    });

    if (!exec.ok) {
      const now = Date.now();
      if (isManual || exec.note !== this.lastBrokerErrMsg || now - this.lastBrokerErrAt > 30_000) {
        this.lastBrokerErrMsg = exec.note;
        this.lastBrokerErrAt = now;
        this.pushEvent('BROKER', exec.note, symbol);
      }
      return { ok: false, message: exec.note };
    }

    const entryFee = roundTo(finalQuantity * exec.fillPrice * (this.risk.commissionPct / 100), 2);
    const position: OpenPosition = {
      id: `pos_${crypto.randomUUID().slice(0, 8)}`,
      symbol,
      broker: exec.executedBroker,
      strategyId,
      side,
      quantity: finalQuantity,
      lotSize: positionLotSize,
      entryPrice: exec.fillPrice,
      currentPrice: exec.fillPrice,
      initialStopLoss: levels.stopLoss,
      stopLoss: levels.stopLoss,
      takeProfit: levels.takeProfit,
      riskAmount: finalRiskUsd,
      unrealizedPnl: -entryFee,
      unrealizedPnlPct: 0,
      rMultiple: 0,
      feesPaid: entryFee,
      trailingActive: false,
      externalOrderId: exec.externalOrderId,
      openedAt: Date.now(),
    };
    this.positions.unshift(position);

    const orderRef = exec.externalOrderId ? ` [${exec.externalOrderId}]` : '';
    this.pushEvent(
      'ORDER_OPEN',
      `Opened ${side} ${positionLotSize} lots ${symbol} @ ${exec.fillPrice} · SL ${levels.stopLoss} / TP ${levels.takeProfit} (${exec.executedBroker.toUpperCase()}${orderRef}) · ${exec.note}`,
      symbol,
    );

    return { ok: true, message: exec.note, position };
  }

  public async openManualOrder(
    symbol: string,
    side: TradeSide,
    overrides?: { quantity?: number; riskPct?: number; stopLoss?: number; takeProfit?: number },
  ): Promise<{ ok: boolean; message: string; position?: OpenPosition }> {
    const pack = await getMarketCandles(symbol, this.timeframe, 120);
    const last = pack.candles[pack.candles.length - 1];
    const recentRange =
      pack.candles.slice(-14).reduce((s, b) => s + (b.high - b.low), 0) / 14;
    const atr = Math.max(recentRange, last.close * 0.006);
    return this.tryOpenOrder(symbol, side, 'manual', last.close, atr, true, 1.0, overrides);
  }

  public closePositionById(id: string): { ok: boolean; trade?: ClosedTrade; message: string } {
    const idx = this.positions.findIndex((p) => p.id === id);
    if (idx === -1) return { ok: false, message: 'Position not found.' };
    const pos = this.positions[idx];
    this.positions.splice(idx, 1);
    const trade = this.closePositionRecord(pos, pos.currentPrice, 'Manual Close', true);
    return { ok: true, trade, message: `Closed ${pos.symbol} position.` };
  }

  public flattenAll(reason = 'Emergency Flatten'): number {
    const count = this.positions.length;
    const snapshot = this.positions.slice();
    this.positions = [];
    for (const pos of snapshot) {
      this.closePositionRecord(pos, pos.currentPrice, reason, true);
    }
    this.status = 'paused';
    this.pushEvent('BOT_STATE', `Flattened ${count} open position${count === 1 ? '' : 's'} and paused engine.`);
    return count;
  }

  public setStatus(next: BotStatus): void {
    if (next === 'running' && this.haltReason) {
      return;
    }
    this.status = next;
    this.pushEvent(
      'BOT_STATE',
      next === 'running'
        ? `Autonomous trading started (${this.activeBroker.toUpperCase()} · analyzing ${this.watchlist.length} pairs and executing setups automatically).`
        : 'Automated trading paused.',
    );
    if (next === 'running') {
      void this.tick();
    }
  }

  public resetHalt(): void {
    this.haltReason = null;
    const snap = this.currentSnapshot();
    this.dailyStartEquity = snap.equity;
    this.peakEquity = Math.max(this.peakEquity, snap.equity);
    this.status = 'paused';
    this.pushEvent('BOT_STATE', 'Risk halt cleared and daily baseline reset. Engine ready in paused state.');
  }

  public updateStrategy(patch: {
    activeStrategy?: StrategyId;
    timeframe?: Timeframe;
    watchlist?: string[];
    params?: Partial<StrategyParameters>;
  }): void {
    if (patch.activeStrategy) this.activeStrategy = patch.activeStrategy;
    if (patch.timeframe) this.timeframe = patch.timeframe;
    if (patch.watchlist && patch.watchlist.length > 0) this.watchlist = patch.watchlist.slice(0, 8);
    if (patch.params) {
      this.strategyParams = {
        ema_vwap_scalp: { ...this.strategyParams.ema_vwap_scalp, ...(patch.params.ema_vwap_scalp ?? {}) },
        ema_adx_trend: { ...this.strategyParams.ema_adx_trend, ...(patch.params.ema_adx_trend ?? {}) },
        rsi_bollinger_mr: { ...this.strategyParams.rsi_bollinger_mr, ...(patch.params.rsi_bollinger_mr ?? {}) },
        donchian_breakout: { ...this.strategyParams.donchian_breakout, ...(patch.params.donchian_breakout ?? {}) },
        vwap_macd_reclaim: { ...this.strategyParams.vwap_macd_reclaim, ...(patch.params.vwap_macd_reclaim ?? {}) },
        dual_side_hedge: { ...this.strategyParams.dual_side_hedge, ...(patch.params.dual_side_hedge ?? {}) },
        scalp_hedge: { ...this.strategyParams.scalp_hedge, ...(patch.params.scalp_hedge ?? {}) },
      };
    }
    this.pushEvent('BOT_STATE', `Strategy configuration updated (${this.activeStrategy} · ${this.timeframe}).`);
    void this.tick();
  }

  public updateRisk(patch: Partial<RiskConfig>): void {
    this.risk = { ...this.risk, ...patch };
    this.pushEvent(
      'BOT_STATE',
      `Risk policy updated: Lot ${this.risk.fixedLotSize} · Max Pos ${this.risk.maxOpenPositions} · Scalp Exit ${this.risk.scalpFastExitEnabled ? `$${this.risk.scalpTargetUsd}` : 'Off'}.`,
    );
  }

  public setBroker(
    broker: BrokerId,
    accountLogin?: string,
    accountServer?: string,
    accountPassword?: string | null,
  ): void {
    this.activeBroker = broker;
    this.activeAccountLogin = accountLogin;
    this.activeAccountServer = accountServer;
    this.activeAccountPassword = accountPassword ?? null;
    const serverNote = accountServer ? ` · ${accountServer}` : '';
    this.pushEvent('BROKER', `Default order execution routed to ${broker.toUpperCase()}${serverNote}.`);
  }

  public resetAccount(startingBalance = 25_000): void {
    this.startingBalance = startingBalance;
    this.balance = startingBalance;
    this.peakEquity = startingBalance;
    this.dailyStartEquity = startingBalance;
    this.haltReason = null;
    this.positions = [];
    this.trades = [];
    this.status = 'paused';
    this.seedInitialHistory();
    this.pushEvent('BOT_STATE', `Paper account reset to $${startingBalance.toLocaleString('en-US', { minimumFractionDigits: 2 })}.`);
  }

  public getState(): BotStatePayload {
    return {
      status: this.status,
      activeBroker: this.activeBroker,
      activeStrategy: this.activeStrategy,
      enabledStrategies: this.enabledStrategies,
      watchlist: this.watchlist,
      timeframe: this.timeframe,
      risk: this.risk,
      strategyParams: this.strategyParams,
      account: this.currentSnapshot(),
      quotes: this.quotes,
      signals: this.signals,
      positions: this.positions,
      trades: this.trades,
      equityCurve: this.equityCurve,
      events: this.events,
      brokers: getBrokerStatuses(),
      activeTradingAccount: null,
      linkedAccountsCount: 0,
      lastTickAt: this.lastTickAt,
      feedMode: this.feedMode,
    };
  }
}

export const botEngine = new TradingBotEngine();
