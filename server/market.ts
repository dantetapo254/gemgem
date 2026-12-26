import type { Candle, FeedSource, InstrumentSpec, TickerQuote, Timeframe } from '../shared/types.ts';
import { getInstrument, INSTRUMENTS, roundTo } from '../shared/types.ts';

interface CachedCandles {
  candles: Candle[];
  source: FeedSource;
  fetchedAt: number;
}

const BINANCE_BASE = 'https://api.binance.com/api/v3';
const candleCache = new Map<string, CachedCandles>();
const liveSimState = new Map<string, { candles: Candle[]; lastDriftAt: number; change24hPct: number }>();

const TIMEFRAME_MS: Record<Timeframe, number> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
};

// Deterministic pseudo-random helper so initial chart shapes look like genuine market regimes
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSymbol(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function gaussianRandom(rand: () => number): number {
  const u1 = Math.max(rand(), 1e-7);
  const u2 = rand();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function generateMarketSeries(spec: InstrumentSpec, timeframe: Timeframe, count: number): Candle[] {
  const stepMs = TIMEFRAME_MS[timeframe];
  const now = Math.floor(Date.now() / stepMs) * stepMs;
  const rand = mulberry32(hashSymbol(`${spec.symbol}_${timeframe}`));
  const barsPerYear = (365 * 24 * 3600 * 1000) / stepMs;
  const sigma = spec.annualVol / Math.sqrt(barsPerYear);

  const candles: Candle[] = [];
  let price = spec.basePrice * (0.94 + rand() * 0.12);
  let regimeDrift = 0;
  let volCluster = 1;

  for (let i = count - 1; i >= 0; i--) {
    if (i % 28 === 0) {
      regimeDrift = (rand() - 0.48) * sigma * 0.7;
    }
    volCluster = 0.75 * volCluster + 0.25 * (0.65 + rand() * 1.15);

    const ret = regimeDrift + gaussianRandom(rand) * sigma * volCluster;
    const open = price;
    const close = Math.max(open * Math.exp(ret), spec.basePrice * 0.25);
    const spread = Math.abs(close - open) + Math.abs(gaussianRandom(rand)) * open * sigma * volCluster * 0.7;
    const high = Math.max(open, close) + spread * (0.25 + rand() * 0.55);
    const low = Math.max(Math.min(open, close) - spread * (0.25 + rand() * 0.55), spec.basePrice * 0.2);

    const baseVol =
      spec.assetClass === 'crypto' ? 850 + rand() * 1900 : spec.assetClass === 'metal' ? 420 + rand() * 980 : 1200 + rand() * 2400;
    const volume = baseVol * (0.7 + volCluster * 0.9) * (1 + Math.abs(ret) / Math.max(sigma, 1e-6) * 0.35);

    candles.push({
      time: now - i * stepMs,
      open: roundTo(open, spec.priceDecimals),
      high: roundTo(high, spec.priceDecimals),
      low: roundTo(low, spec.priceDecimals),
      close: roundTo(close, spec.priceDecimals),
      volume: roundTo(volume, 2),
    });
    price = close;
  }

  return candles;
}

function advanceSimulatedCandle(spec: InstrumentSpec, timeframe: Timeframe, existing: Candle[]): Candle[] {
  const stepMs = TIMEFRAME_MS[timeframe];
  const barsPerYear = (365 * 24 * 3600 * 1000) / stepMs;
  const tickSigma = (spec.annualVol / Math.sqrt(barsPerYear)) * 0.32;
  const now = Date.now();
  const next = existing.slice();
  const last = next[next.length - 1];
  const randShock = (Math.random() + Math.random() + Math.random() - 1.5) * 1.15;
  const nextClose = roundTo(
    Math.max(last.close * (1 + randShock * tickSigma), spec.basePrice * 0.25),
    spec.priceDecimals,
  );
  const deltaVol = Math.round((40 + Math.random() * 120) * (1 + Math.abs(randShock) * 0.8));

  const bucketNow = Math.floor(now / stepMs) * stepMs;
  if (bucketNow > last.time) {
    next.push({
      time: bucketNow,
      open: last.close,
      high: Math.max(last.close, nextClose),
      low: Math.min(last.close, nextClose),
      close: nextClose,
      volume: deltaVol,
    });
    if (next.length > 360) next.shift();
  } else {
    next[next.length - 1] = {
      ...last,
      high: roundTo(Math.max(last.high, nextClose), spec.priceDecimals),
      low: roundTo(Math.min(last.low, nextClose), spec.priceDecimals),
      close: nextClose,
      volume: roundTo(last.volume + deltaVol * 0.15, 2),
    };
  }
  return next;
}

async function fetchBinanceKlines(symbol: string, timeframe: Timeframe, limit: number): Promise<Candle[] | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3200);
  try {
    const safeLimit = Math.min(Math.max(limit, 80), 500);
    const url = `${BINANCE_BASE}/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(timeframe)}&limit=${safeLimit}`;
    const res = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return null;
    const raw = (await res.json()) as unknown;
    if (!Array.isArray(raw) || raw.length < 60) return null;

    const candles: Candle[] = raw.map((row) => {
      const r = row as (string | number)[];
      return {
        time: Number(r[0]),
        open: Number(r[1]),
        high: Number(r[2]),
        low: Number(r[3]),
        close: Number(r[4]),
        volume: Number(r[5]),
      };
    });
    if (candles.some((c) => !Number.isFinite(c.close) || c.close <= 0)) return null;
    return candles;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function getMarketCandles(
  symbol: string,
  timeframe: Timeframe,
  limit = 220,
): Promise<{ candles: Candle[]; source: FeedSource }> {
  const spec = getInstrument(symbol);
  if (!spec) {
    throw new Error(`Unsupported symbol: ${symbol}`);
  }

  const cacheKey = `${symbol}:${timeframe}:${limit}`;
  const cached = candleCache.get(cacheKey);
  const ttlMs = spec.assetClass === 'crypto' ? 12_000 : 15_000;

  if (cached && Date.now() - cached.fetchedAt < ttlMs) {
    if (cached.source === 'market_sim') {
      const advanced = advanceSimulatedCandle(spec, timeframe, cached.candles);
      candleCache.set(cacheKey, { candles: advanced, source: 'market_sim', fetchedAt: Date.now() });
      return { candles: advanced, source: 'market_sim' };
    }
    return { candles: cached.candles, source: cached.source };
  }

  if (spec.assetClass === 'crypto') {
    const live = await fetchBinanceKlines(symbol, timeframe, limit);
    if (live) {
      candleCache.set(cacheKey, { candles: live, source: 'binance_live', fetchedAt: Date.now() });
      return { candles: live, source: 'binance_live' };
    }
  }

  // Simulated fallback (always used for FX/Metal when MT5 bridge is absent, or if Binance network is unreachable)
  const simKey = `${symbol}:${timeframe}`;
  const existing = liveSimState.get(simKey);
  let simCandles: Candle[];
  if (existing && existing.candles.length >= limit) {
    simCandles = advanceSimulatedCandle(spec, timeframe, existing.candles);
  } else {
    simCandles = generateMarketSeries(spec, timeframe, Math.max(limit, 260));
  }
  const firstClose = simCandles[Math.max(0, simCandles.length - 25)].close;
  const lastClose = simCandles[simCandles.length - 1].close;
  const change24hPct = firstClose > 0 ? ((lastClose - firstClose) / firstClose) * 100 : 0;

  liveSimState.set(simKey, {
    candles: simCandles,
    lastDriftAt: Date.now(),
    change24hPct,
  });

  const sliced = simCandles.slice(-limit);
  candleCache.set(cacheKey, { candles: sliced, source: 'market_sim', fetchedAt: Date.now() });
  return { candles: sliced, source: 'market_sim' };
}

export async function getAllQuotes(timeframe: Timeframe): Promise<{
  quotes: TickerQuote[];
  candlesBySymbol: Map<string, { candles: Candle[]; source: FeedSource }>;
}> {
  const candlesBySymbol = new Map<string, { candles: Candle[]; source: FeedSource }>();
  const quotes: TickerQuote[] = [];

  await Promise.all(
    INSTRUMENTS.map(async (spec) => {
      const data = await getMarketCandles(spec.symbol, timeframe, 180);
      candlesBySymbol.set(spec.symbol, data);

      const bars = data.candles;
      const last = bars[bars.length - 1];
      const lookbackIdx = Math.max(0, bars.length - 25);
      const refClose = bars[lookbackIdx].close;
      const change24hPct = refClose > 0 ? ((last.close - refClose) / refClose) * 100 : 0;
      const windowBars = bars.slice(lookbackIdx);
      const high24h = Math.max(...windowBars.map((b) => b.high));
      const low24h = Math.min(...windowBars.map((b) => b.low));
      const volume24h = windowBars.reduce((s, b) => s + b.volume * b.close, 0);

      quotes.push({
        symbol: spec.symbol,
        label: spec.label,
        assetClass: spec.assetClass,
        price: roundTo(last.close, spec.priceDecimals),
        change24hPct: roundTo(change24hPct, 2),
        high24h: roundTo(high24h, spec.priceDecimals),
        low24h: roundTo(low24h, spec.priceDecimals),
        volume24h: Math.round(volume24h),
        feedSource: data.source,
        updatedAt: Date.now(),
      });
    }),
  );

  // Preserve canonical instrument ordering
  const order = new Map(INSTRUMENTS.map((i, idx) => [i.symbol, idx]));
  quotes.sort((a, b) => (order.get(a.symbol) ?? 99) - (order.get(b.symbol) ?? 99));

  return { quotes, candlesBySymbol };
}
