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
import { getBrokerStatuses, routeBrokerOrder } from './brokers.ts';

class TradingBotEngine {
  private status: BotStatus = 'paused';
  private activeBroker: BrokerId = 'paper';
  private activeStrategy: StrategyId = 'ema_adx_trend';
  private enabledStrategies: StrategyId[] = ['ema_adx_trend', 'rsi_bollinger_mr', 'donchian_breakout'];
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
    }, 5_000);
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

        const grossPnl =
          pos.side === 'LONG' ? (price - pos.entryPrice) * pos.quantity : (pos.entryPrice - price) * pos.quantity;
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

      // 3. Evaluate strategies across watched instruments
      const nextSignals: StrategySignal[] = [];
      for (const symbol of this.watchlist) {
        const pack = candlesBySymbol.get(symbol);
        if (!pack || pack.candles.length < 62) continue;
        const sig = evaluateStrategyAtIndex(
          symbol,
          this.activeStrategy,
          pack.candles,
          pack.candles.length - 1,
          this.risk,
          this.strategyParams,
        );
        nextSignals.push(sig);
      }
      this.signals = nextSignals;

      // 4. Auto-execute qualifying signals when running
      if (this.status === 'running' && !this.haltReason) {
        for (const sig of nextSignals) {
          if (sig.direction === 'LONG' || sig.direction === 'SHORT') {
            await this.tryOpenOrder(
              sig.symbol,
              sig.direction,
              sig.strategyId,
              sig.entryPrice,
              sig.atr,
              false,
            );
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
    return closed;
  }

  public async tryOpenOrder(
    symbol: string,
    side: TradeSide,
    strategyId: StrategyId | 'manual',
    referencePrice: number,
    atr: number,
    isManual: boolean,
  ): Promise<{ ok: boolean; message: string; position?: OpenPosition }> {
    const spec = getInstrument(symbol);
    if (!spec) return { ok: false, message: `Unknown symbol ${symbol}.` };

    const snap = this.currentSnapshot();
    const levels = calculateStopAndTarget(side, referencePrice, atr, this.risk, spec.priceDecimals);
    const sized = sizePosition(
      symbol,
      side,
      referencePrice,
      levels.stopLoss,
      levels.takeProfit,
      snap,
      this.positions,
      this.risk,
    );

    if (!sized.allowed) {
      if (isManual) {
        this.pushEvent('RISK_BLOCK', `Blocked ${side} ${symbol}: ${sized.reason}`, symbol);
      }
      return { ok: false, message: sized.reason || 'Risk engine rejected order.' };
    }

    const exec = await routeBrokerOrder({
      broker: this.activeBroker,
      symbol,
      side,
      quantity: sized.quantity,
      referencePrice,
      stopLoss: levels.stopLoss,
      takeProfit: levels.takeProfit,
      slippageBps: this.risk.slippageBps,
      accountLogin: this.activeAccountLogin,
    });

    if (!exec.ok) {
      this.pushEvent('BROKER', exec.note, symbol);
      return { ok: false, message: exec.note };
    }

    const entryFee = roundTo(sized.quantity * exec.fillPrice * (this.risk.commissionPct / 100), 2);
    const position: OpenPosition = {
      id: `pos_${crypto.randomUUID().slice(0, 8)}`,
      symbol,
      broker: exec.executedBroker,
      strategyId,
      side,
      quantity: sized.quantity,
      entryPrice: exec.fillPrice,
      currentPrice: exec.fillPrice,
      initialStopLoss: levels.stopLoss,
      stopLoss: levels.stopLoss,
      takeProfit: levels.takeProfit,
      riskAmount: roundTo(sized.riskAmountUsd, 2),
      unrealizedPnl: -entryFee,
      unrealizedPnlPct: 0,
      rMultiple: 0,
      feesPaid: entryFee,
      trailingActive: false,
      externalOrderId: exec.externalOrderId,
      openedAt: Date.now(),
    };
    this.positions.unshift(position);

    this.pushEvent(
      'ORDER_OPEN',
      `Opened ${side} ${sized.quantity} ${symbol} @ ${exec.fillPrice} · SL ${levels.stopLoss} / TP ${levels.takeProfit} (${exec.executedBroker.toUpperCase()}).`,
      symbol,
    );

    return { ok: true, message: exec.note, position };
  }

  public async openManualOrder(symbol: string, side: TradeSide): Promise<{ ok: boolean; message: string; position?: OpenPosition }> {
    const pack = await getMarketCandles(symbol, this.timeframe, 120);
    const last = pack.candles[pack.candles.length - 1];
    const recentRange =
      pack.candles.slice(-14).reduce((s, b) => s + (b.high - b.low), 0) / 14;
    const atr = Math.max(recentRange, last.close * 0.006);
    return this.tryOpenOrder(symbol, side, 'manual', last.close, atr, true);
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
    this.pushEvent('BOT_STATE', next === 'running' ? 'Automated trading resumed.' : 'Automated trading paused.');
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
      };
    }
    this.pushEvent('BOT_STATE', `Strategy configuration updated (${this.activeStrategy} · ${this.timeframe}).`);
    void this.tick();
  }

  public updateRisk(patch: Partial<RiskConfig>): void {
    this.risk = { ...this.risk, ...patch };
    this.pushEvent(
      'BOT_STATE',
      `Risk policy updated: ${this.risk.riskPerTradePct}%/trade · 1:${this.risk.rewardToRisk} R:R · Max daily loss ${this.risk.maxDailyLossPct}%.`,
    );
  }

  public setBroker(broker: BrokerId, accountLogin?: string): void {
    this.activeBroker = broker;
    this.activeAccountLogin = accountLogin;
    this.pushEvent('BROKER', `Default order execution routed to ${broker.toUpperCase()}.`);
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
