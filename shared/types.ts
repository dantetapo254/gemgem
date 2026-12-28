export type BrokerId =
  | 'paper'
  | 'binance'
  | 'bybit'
  | 'coinbase'
  | 'kraken'
  | 'okx'
  | 'exness'
  | 'deriv'
  | 'mt5'
  | 'mt4'
  | 'ic_markets'
  | 'pepperstone'
  | 'xm'
  | 'octafx'
  | 'oanda'
  | 'interactive_brokers';

export type StrategyId =
  | 'ema_vwap_scalp'
  | 'ema_adx_trend'
  | 'rsi_bollinger_mr'
  | 'donchian_breakout'
  | 'vwap_macd_reclaim'
  | 'dual_side_hedge'
  | 'scalp_hedge';

export type Timeframe = '1m' | '5m' | '15m' | '1h' | '4h';

export type TradeSide = 'LONG' | 'SHORT';

export type BotStatus = 'running' | 'paused' | 'halted';

export type MarketAssetClass = 'crypto' | 'forex' | 'metal';

export type FeedSource = 'binance_live' | 'mt5_bridge' | 'market_sim';

export type UserRole = 'admin' | 'trader';

export interface AuthSessionUser {
  id: string;
  traderId: string;
  displayName: string;
  role: UserRole;
  assignedBroker: BrokerId;
  deviceId: string | null;
  deviceLabel: string | null;
  faceEnrolled: boolean;
  biometricEnrolled: boolean;
}

export interface ManagedTraderSummary {
  id: string;
  traderId: string;
  displayName: string;
  email?: string;
  notes: string;
  assignedBroker: BrokerId;
  status: 'active' | 'suspended';
  boundDeviceId: string | null;
  boundDeviceLabel: string | null;
  boundAt: number | null;
  faceEnrolled: boolean;
  biometricEnrolled: boolean;
  isOnline: boolean;
  lastActiveAt: number | null;
  sessionStartedAt: number | null;
  createdAt: number;
}

export interface BiometricCredentialSnapshot {
  credentialId: string;
  publicKeySpki: string;
  signCount: number;
  deviceId: string;
  createdAt: number;
}

export interface ManagedAccountSnapshot {
  id: string;
  traderId: string;
  displayName: string;
  email?: string;
  notes: string;
  assignedBroker: BrokerId;
  passwordSalt: string;
  passwordHash: string;
  status: 'active' | 'suspended';
  boundDeviceId: string | null;
  boundDeviceLabel: string | null;
  boundAt: number | null;
  faceDescriptor: number[] | null;
  faceEnrolledAt: number | null;
  biometricCredential: BiometricCredentialSnapshot | null;
  createdAt: number;
  lastActiveAt: number | null;
}

export interface LinkedBrokerAccountSummary {
  id: string;
  broker: BrokerId;
  loginMasked: string;
  server?: string;
  isActive: boolean;
  bridgeConfigured: boolean;
  needsReconnect: boolean;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface InstrumentSpec {
  symbol: string;
  label: string;
  assetClass: MarketAssetClass;
  defaultBroker: BrokerId;
  priceDecimals: number;
  qtyDecimals: number;
  basePrice: number;
  annualVol: number;
  pipValue?: number;
}

export interface TickerQuote {
  symbol: string;
  label: string;
  assetClass: MarketAssetClass;
  price: number;
  change24hPct: number;
  high24h: number;
  low24h: number;
  volume24h: number;
  feedSource: FeedSource;
  updatedAt: number;
}

export interface RiskConfig {
  riskPerTradePct: number;
  rewardToRisk: number;
  maxDailyLossPct: number;
  maxDrawdownPct: number;
  maxOpenPositions: number;
  maxAssetExposurePct: number;
  atrStopMultiplier: number;
  trailingStopEnabled: boolean;
  moveToBreakevenAt1R: boolean;
  slippageBps: number;
  commissionPct: number;
  fixedLotSize: number;
  scalpFastExitEnabled: boolean;
  scalpTargetUsd: number;
}

export interface StrategyParameters {
  ema_vwap_scalp: {
    fastEma: number;
    slowEma: number;
    rsiPeriod: number;
    vwapLookback: number;
    minPullbackVolume: number;
  };
  ema_adx_trend: {
    fastEma: number;
    slowEma: number;
    trendEma: number;
    adxThreshold: number;
    adxPeriod: number;
  };
  rsi_bollinger_mr: {
    rsiPeriod: number;
    rsiOversold: number;
    rsiOverbought: number;
    bbPeriod: number;
    bbStdDev: number;
  };
  donchian_breakout: {
    channelPeriod: number;
    volumeMultiplier: number;
    exitPeriod: number;
  };
  vwap_macd_reclaim: {
    macdFast: number;
    macdSlow: number;
    macdSignal: number;
    vwapLookback: number;
  };
  dual_side_hedge: {
    autoOpenBoth: boolean;
    hedgeTriggerAtr: number;
    hedgeLotRatio: number;
    stopLossAtr: number;
    takeProfitAtr: number;
  };
  scalp_hedge: {
    fastEma: number;
    slowEma: number;
    zoneAtr: number;
    recoveryMultiplier: number;
    basketTargetPct: number;
    maxLayers: number;
  };
}

export interface StrategyMeta {
  id: StrategyId;
  name: string;
  category: string;
  summary: string;
  bestRegime: string;
  rules: string[];
  typicalWinRate: string;
  avgRewardRisk: string;
}

export interface StrategySignal {
  symbol: string;
  strategyId: StrategyId;
  direction: TradeSide | 'HOLD';
  strength: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  atr: number;
  reason: string;
  indicators: Record<string, number>;
  timestamp: number;
}

export interface OpenPosition {
  id: string;
  symbol: string;
  broker: BrokerId;
  strategyId: StrategyId | 'manual';
  side: TradeSide;
  quantity: number;
  lotSize?: number;
  entryPrice: number;
  currentPrice: number;
  initialStopLoss: number;
  stopLoss: number;
  takeProfit: number;
  riskAmount: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  rMultiple: number;
  feesPaid: number;
  trailingActive: boolean;
  externalOrderId?: string;
  openedAt: number;
}

export interface ClosedTrade {
  id: string;
  symbol: string;
  broker: BrokerId;
  strategyId: StrategyId | 'manual';
  side: TradeSide;
  quantity: number;
  entryPrice: number;
  exitPrice: number;
  stopLoss: number;
  takeProfit: number;
  realizedPnl: number;
  rMultiple: number;
  fees: number;
  exitReason: string;
  externalOrderId?: string;
  openedAt: number;
  closedAt: number;
}

export interface EquityPoint {
  time: number;
  equity: number;
  balance: number;
  drawdownPct: number;
}

export interface ExecutionEvent {
  id: string;
  time: number;
  type: 'ORDER_OPEN' | 'ORDER_CLOSE' | 'STOP_TRAIL' | 'RISK_HALT' | 'RISK_BLOCK' | 'BOT_STATE' | 'BROKER';
  symbol?: string;
  message: string;
}

export interface BrokerStatusInfo {
  id: BrokerId;
  name: string;
  type: string;
  executionMode: 'paper' | 'testnet' | 'live';
  configured: boolean;
  envHint: string[];
  supportedClasses: MarketAssetClass[];
  notes: string;
}

export interface RiskSnapshot {
  startingBalance: number;
  balance: number;
  equity: number;
  peakEquity: number;
  dailyStartEquity: number;
  dailyPnl: number;
  dailyPnlPct: number;
  currentDrawdownPct: number;
  openExposureUsd: number;
  openExposurePct: number;
  openRiskUsd: number;
  openRiskPct: number;
  haltReason: string | null;
  dailyLossUtilizationPct: number;
  drawdownUtilizationPct: number;
}

export interface BotStatePayload {
  status: BotStatus;
  activeBroker: BrokerId;
  activeStrategy: StrategyId;
  enabledStrategies: StrategyId[];
  watchlist: string[];
  timeframe: Timeframe;
  risk: RiskConfig;
  strategyParams: StrategyParameters;
  account: RiskSnapshot;
  quotes: TickerQuote[];
  signals: StrategySignal[];
  positions: OpenPosition[];
  trades: ClosedTrade[];
  equityCurve: EquityPoint[];
  events: ExecutionEvent[];
  brokers: BrokerStatusInfo[];
  activeTradingAccount: LinkedBrokerAccountSummary | null;
  linkedAccountsCount: number;
  lastTickAt: number;
  feedMode: 'mixed' | 'live' | 'simulated';
}

export interface BacktestRequest {
  symbol: string;
  strategyId: StrategyId;
  timeframe: Timeframe;
  initialCapital: number;
  bars: number;
  risk: RiskConfig;
  params?: Partial<StrategyParameters[StrategyId]>;
}

export interface BacktestResult {
  symbol: string;
  strategyId: StrategyId;
  timeframe: Timeframe;
  feedSource: FeedSource;
  barsEvaluated: number;
  initialCapital: number;
  finalEquity: number;
  netReturnPct: number;
  maxDrawdownPct: number;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRatePct: number;
  profitFactor: number;
  expectancyR: number;
  sharpeRatio: number;
  avgWinUsd: number;
  avgLossUsd: number;
  equityCurve: { time: number; equity: number; price: number; drawdownPct: number }[];
  trades: ClosedTrade[];
}

export const INSTRUMENTS: InstrumentSpec[] = [
  {
    symbol: 'BTCUSDT',
    label: 'Bitcoin / Tether',
    assetClass: 'crypto',
    defaultBroker: 'binance',
    priceDecimals: 2,
    qtyDecimals: 4,
    basePrice: 94850,
    annualVol: 0.58,
  },
  {
    symbol: 'ETHUSDT',
    label: 'Ether / Tether',
    assetClass: 'crypto',
    defaultBroker: 'binance',
    priceDecimals: 2,
    qtyDecimals: 3,
    basePrice: 3420,
    annualVol: 0.66,
  },
  {
    symbol: 'SOLUSDT',
    label: 'Solana / Tether',
    assetClass: 'crypto',
    defaultBroker: 'bybit',
    priceDecimals: 2,
    qtyDecimals: 2,
    basePrice: 214.5,
    annualVol: 0.85,
  },
  {
    symbol: 'BNBUSDT',
    label: 'BNB / Tether',
    assetClass: 'crypto',
    defaultBroker: 'binance',
    priceDecimals: 2,
    qtyDecimals: 3,
    basePrice: 695.2,
    annualVol: 0.52,
  },
  {
    symbol: 'EURUSD',
    label: 'Euro / US Dollar',
    assetClass: 'forex',
    defaultBroker: 'mt5',
    priceDecimals: 5,
    qtyDecimals: 0,
    basePrice: 1.0842,
    annualVol: 0.085,
  },
  {
    symbol: 'GBPUSD',
    label: 'British Pound / USD',
    assetClass: 'forex',
    defaultBroker: 'oanda',
    priceDecimals: 5,
    qtyDecimals: 0,
    basePrice: 1.2674,
    annualVol: 0.095,
  },
  {
    symbol: 'USDJPY',
    label: 'US Dollar / Japanese Yen',
    assetClass: 'forex',
    defaultBroker: 'mt4',
    priceDecimals: 3,
    qtyDecimals: 0,
    basePrice: 152.38,
    annualVol: 0.11,
  },
  {
    symbol: 'XAUUSD',
    label: 'Spot Gold / US Dollar',
    assetClass: 'metal',
    defaultBroker: 'mt5',
    priceDecimals: 2,
    qtyDecimals: 2,
    basePrice: 2684.5,
    annualVol: 0.16,
  },
];

export const STRATEGY_CATALOG: StrategyMeta[] = [
  {
    id: 'ema_vwap_scalp',
    name: 'EMA Micro-Pullback Scalping',
    category: 'Scalping',
    summary: 'High-frequency intraday scalper capturing rapid pullbacks to fast EMA aligned with rolling VWAP and RSI momentum.',
    bestRegime: '1m – 5m liquid crypto, gold & FX sessions',
    rules: [
      'Long when EMA(fast) > EMA(slow), price holds above rolling VWAP after touching fast EMA, RSI sits between 48–72, and volume confirms.',
      'Short when EMA(fast) < EMA(slow), price rejects below rolling VWAP after touching fast EMA, RSI sits between 28–52, and volume confirms.',
      'Uses tight ATR stop placement and rapid breakeven lock to protect scalp equity against sudden reversals.',
    ],
    typicalWinRate: '54% – 64%',
    avgRewardRisk: '1.5R – 2.0R',
  },
  {
    id: 'ema_adx_trend',
    name: 'EMA Ribbon & ADX Trend',
    category: 'Trend Following',
    summary: 'Follows directional momentum when fast, slow, and trend moving averages align and ADX confirms trend strength.',
    bestRegime: 'Trending crypto & FX sessions',
    rules: [
      'Long when EMA(fast) crosses above EMA(slow), price is above EMA(trend), and ADX exceeds threshold.',
      'Short when EMA(fast) crosses below EMA(slow), price is below EMA(trend), and ADX exceeds threshold.',
      'Initial stop placed at ATR multiplier away from entry; profit target scaled by Reward-to-Risk ratio.',
    ],
    typicalWinRate: '42% – 50%',
    avgRewardRisk: '2.2R – 3.0R',
  },
  {
    id: 'rsi_bollinger_mr',
    name: 'RSI & Bollinger Mean Reversion',
    category: 'Mean Reversion',
    summary: 'Captures sharp statistical snapbacks when price pierces outer Bollinger Bands alongside exhausted RSI readings.',
    bestRegime: 'Range-bound & sideways consolidation',
    rules: [
      'Long when close finishes below lower Bollinger Band and RSI recovers from oversold zone.',
      'Short when close finishes above upper Bollinger Band and RSI fades from overbought zone.',
      'Hard ATR stop caps runaway breakout risk; target reverts toward band midpoint or configured R-multiple.',
    ],
    typicalWinRate: '56% – 66%',
    avgRewardRisk: '1.5R – 2.0R',
  },
  {
    id: 'donchian_breakout',
    name: 'Donchian Channel Breakout',
    category: 'Volatility Breakout',
    summary: 'Enters expansion moves breaking multi-bar highs or lows backed by above-average relative volume confirmation.',
    bestRegime: 'Session opens & macro catalysts',
    rules: [
      'Long on close above prior N-bar high with volume exceeding the relative volume multiplier.',
      'Short on close below prior N-bar low with volume confirmation.',
      'Protected by ATR stop-loss and optional breakeven ratchet after +1R excursion.',
    ],
    typicalWinRate: '38% – 46%',
    avgRewardRisk: '2.5R – 3.5R',
  },
  {
    id: 'vwap_macd_reclaim',
    name: 'VWAP & MACD Reclaim',
    category: 'Order Flow Momentum',
    summary: 'Trades institutional fair-value reclaims around rolling VWAP filtered by MACD histogram expansion.',
    bestRegime: 'Intraday liquidity cycles',
    rules: [
      'Long when price reclaims above rolling VWAP and MACD histogram flips positive and expands.',
      'Short when price rejects below rolling VWAP and MACD histogram turns negative and expands.',
      'Fixed-fractional sizing with hard stop and automated trailing ratchet on winner expansion.',
    ],
    typicalWinRate: '48% – 56%',
    avgRewardRisk: '1.9R – 2.4R',
  },
  {
    id: 'dual_side_hedge',
    name: 'Dual-Side Auto Hedge',
    category: 'Hedging',
    summary: 'Opens opposing Long and Short legs on the same instrument — simultaneously or on adverse ATR excursion — to cap directional drawdown and harvest swings.',
    bestRegime: 'Volatile, choppy & two-way FX, gold & crypto markets',
    rules: [
      'When Auto-Open Both Legs is enabled, immediately opens paired Long and Short positions on each watched symbol with independent ATR stops and targets.',
      'When triggered mode is used, opens the momentum leg first and automatically deploys an opposing hedge leg if price moves against the entry by Hedge Trigger ATR.',
      'Hedge Lot Ratio scales the opposing leg relative to base risk; each leg manages its own breakeven and trailing stop ratchet.',
    ],
    typicalWinRate: '58% – 70%',
    avgRewardRisk: '1.2R – 1.8R',
  },
  {
    id: 'scalp_hedge',
    name: 'Scalping Hedge (Zone Recovery)',
    category: 'Scalping Hedge',
    summary: 'Popular zone-recovery scalp method: enters fast micro-momentum scalps, deploys opposite hedge recovery legs when price enters the adverse ATR zone, and closes the basket together at target profit.',
    bestRegime: '1m – 15m volatile FX, XAUUSD & crypto sessions',
    rules: [
      'Opens an initial fast scalp leg aligned with EMA(fast) vs EMA(slow) micro-trend momentum.',
      'If price moves against the leg by Zone Width × ATR, automatically opens a hedged opposite leg scaled by the Recovery Multiplier (capped safely for risk control).',
      'Continuously sums open P&L across the symbol’s legs and closes the entire basket once combined profit hits Basket Target %.',
    ],
    typicalWinRate: '68% – 82%',
    avgRewardRisk: 'Basket Exit',
  },
];

export const DEFAULT_RISK_CONFIG: RiskConfig = {
  riskPerTradePct: 1.0,
  rewardToRisk: 2.0,
  maxDailyLossPct: 3.0,
  maxDrawdownPct: 10.0,
  maxOpenPositions: 6,
  maxAssetExposurePct: 35,
  atrStopMultiplier: 1.6,
  trailingStopEnabled: true,
  moveToBreakevenAt1R: true,
  slippageBps: 4,
  commissionPct: 0.06,
  fixedLotSize: 0.1,
  scalpFastExitEnabled: true,
  scalpTargetUsd: 2.0,
};

export const DEFAULT_STRATEGY_PARAMS: StrategyParameters = {
  ema_vwap_scalp: {
    fastEma: 5,
    slowEma: 13,
    rsiPeriod: 7,
    vwapLookback: 18,
    minPullbackVolume: 0.9,
  },
  ema_adx_trend: {
    fastEma: 9,
    slowEma: 21,
    trendEma: 50,
    adxThreshold: 20,
    adxPeriod: 14,
  },
  rsi_bollinger_mr: {
    rsiPeriod: 14,
    rsiOversold: 32,
    rsiOverbought: 68,
    bbPeriod: 20,
    bbStdDev: 2.0,
  },
  donchian_breakout: {
    channelPeriod: 20,
    volumeMultiplier: 1.25,
    exitPeriod: 10,
  },
  vwap_macd_reclaim: {
    macdFast: 12,
    macdSlow: 26,
    macdSignal: 9,
    vwapLookback: 24,
  },
  dual_side_hedge: {
    autoOpenBoth: true,
    hedgeTriggerAtr: 0.9,
    hedgeLotRatio: 1.0,
    stopLossAtr: 2.2,
    takeProfitAtr: 1.8,
  },
  scalp_hedge: {
    fastEma: 5,
    slowEma: 13,
    zoneAtr: 0.8,
    recoveryMultiplier: 1.4,
    basketTargetPct: 0.6,
    maxLayers: 4,
  },
};

export function getInstrument(symbol: string): InstrumentSpec | undefined {
  return INSTRUMENTS.find((i) => i.symbol === symbol);
}

export function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}
