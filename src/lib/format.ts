import { getInstrument } from '../../shared/types.ts';

export function formatCurrency(value: number, withSign = false): string {
  const abs = Math.abs(value);
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (value < 0) return `-$${formatted}`;
  if (withSign && value > 0) return `+$${formatted}`;
  return `$${formatted}`;
}

export function formatPrice(value: number, symbol: string): string {
  const spec = getInstrument(symbol);
  const decimals = spec?.priceDecimals ?? 2;
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatPct(value: number, withSign = true): string {
  const sign = withSign && value > 0 ? '+' : '';
  return `${sign}${value.toFixed(2)}%`;
}

export function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatShortTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatDateTime(ts: number): string {
  return new Date(ts).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatCompactUsd(value: number): string {
  if (value >= 1_000_000_000) return `$${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `$${(value / 1_000).toFixed(1)}K`;
  return `$${value.toFixed(0)}`;
}

export function brokerLabel(id: string): string {
  switch (id) {
    case 'binance':
      return 'Binance';
    case 'bybit':
      return 'Bybit';
    case 'coinbase':
      return 'Coinbase';
    case 'kraken':
      return 'Kraken';
    case 'okx':
      return 'OKX';
    case 'exness':
      return 'Exness';
    case 'deriv':
      return 'Deriv';
    case 'mt5':
      return 'MetaTrader 5';
    case 'mt4':
      return 'MetaTrader 4';
    case 'ic_markets':
      return 'IC Markets';
    case 'pepperstone':
      return 'Pepperstone';
    case 'xm':
      return 'XM';
    case 'octafx':
      return 'OctaFX';
    case 'oanda':
      return 'OANDA v20';
    case 'interactive_brokers':
      return 'Interactive Brokers';
    default:
      return 'Paper Desk';
  }
}

export function strategyLabel(id: string): string {
  switch (id) {
    case 'ema_vwap_scalp':
      return 'EMA & VWAP Scalping';
    case 'ema_adx_trend':
      return 'EMA & ADX Trend';
    case 'rsi_bollinger_mr':
      return 'RSI & Bollinger MR';
    case 'donchian_breakout':
      return 'Donchian Breakout';
    case 'vwap_macd_reclaim':
      return 'VWAP & MACD';
    case 'dual_side_hedge':
      return 'Dual-Side Hedge';
    case 'scalp_hedge':
      return 'Scalping Hedge';
    default:
      return 'Manual';
  }
}

export function feedLabel(source: string): string {
  if (source === 'binance_live') return 'Binance Live';
  if (source === 'mt5_bridge') return 'MT5 Bridge';
  return 'Simulated Feed';
}
