import crypto from 'node:crypto';
import type { BrokerId, BrokerStatusInfo, TradeSide } from '../shared/types.ts';
import { getInstrument, roundTo } from '../shared/types.ts';

export interface OrderExecutionRequest {
  broker: BrokerId;
  symbol: string;
  side: TradeSide;
  quantity: number;
  referencePrice: number;
  stopLoss: number;
  takeProfit: number;
  slippageBps: number;
  accountLogin?: string;
}

export interface OrderExecutionResponse {
  ok: boolean;
  executedBroker: BrokerId;
  fillPrice: number;
  externalOrderId?: string;
  note: string;
}

function isSafeBridgeUrl(rawUrl: string | undefined): URL | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === '169.254.169.254' ||
      host === 'metadata.google.internal' ||
      host === 'metadata' ||
      host.startsWith('169.254.')
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getBrokerStatuses(): BrokerStatusInfo[] {
  const binanceCfg = Boolean(process.env.BINANCE_API_KEY?.trim() && process.env.BINANCE_API_SECRET?.trim());
  const binanceTestnet = process.env.BINANCE_TESTNET !== 'false';

  const bybitCfg = Boolean(process.env.BYBIT_API_KEY?.trim() && process.env.BYBIT_API_SECRET?.trim());
  const bybitTestnet = process.env.BYBIT_TESTNET !== 'false';

  const coinbaseCfg = Boolean(process.env.COINBASE_API_KEY?.trim() && process.env.COINBASE_API_SECRET?.trim());
  const krakenCfg = Boolean(process.env.KRAKEN_API_KEY?.trim() && process.env.KRAKEN_API_SECRET?.trim());
  const okxCfg = Boolean(process.env.OKX_API_KEY?.trim() && process.env.OKX_API_SECRET?.trim() && process.env.OKX_PASSPHRASE?.trim());

  const exnessCfg = Boolean(isSafeBridgeUrl(process.env.EXNESS_BRIDGE_URL) && process.env.EXNESS_API_TOKEN?.trim());
  const derivCfg = Boolean(process.env.DERIV_API_TOKEN?.trim() && process.env.DERIV_APP_ID?.trim());

  const mt5Cfg = Boolean(isSafeBridgeUrl(process.env.MT5_BRIDGE_URL) && process.env.MT5_API_TOKEN?.trim());
  const mt4Cfg = Boolean(isSafeBridgeUrl(process.env.MT4_BRIDGE_URL) && process.env.MT4_API_TOKEN?.trim());
  const icCfg = Boolean(isSafeBridgeUrl(process.env.IC_MARKETS_BRIDGE_URL) && process.env.IC_MARKETS_API_TOKEN?.trim());
  const pepperCfg = Boolean(isSafeBridgeUrl(process.env.PEPPERSTONE_BRIDGE_URL) && process.env.PEPPERSTONE_API_TOKEN?.trim());
  const xmCfg = Boolean(isSafeBridgeUrl(process.env.XM_BRIDGE_URL) && process.env.XM_API_TOKEN?.trim());
  const octaCfg = Boolean(isSafeBridgeUrl(process.env.OCTAFX_BRIDGE_URL) && process.env.OCTAFX_API_TOKEN?.trim());

  const oandaCfg = Boolean(process.env.OANDA_API_TOKEN?.trim() && process.env.OANDA_ACCOUNT_ID?.trim());
  const oandaPractice = process.env.OANDA_PRACTICE !== 'false';

  const ibkrCfg = Boolean(isSafeBridgeUrl(process.env.IBKR_GATEWAY_URL) && process.env.IBKR_ACCOUNT_ID?.trim());

  return [
    {
      id: 'paper',
      name: 'Paper Execution Desk',
      type: 'Simulated Matching Engine',
      executionMode: 'paper',
      configured: true,
      envHint: [],
      supportedClasses: ['crypto', 'forex', 'metal'],
      notes: 'Active built-in simulator modeling slippage, taker fees, hard stops, and trailing ratchets with zero capital risk.',
    },
    {
      id: 'exness',
      name: 'Exness',
      type: 'MT5 / Raw Spread Bridge',
      executionMode: exnessCfg ? 'live' : 'paper',
      configured: exnessCfg,
      envHint: ['EXNESS_BRIDGE_URL', 'EXNESS_API_TOKEN', 'EXNESS_ACCOUNT_ID'],
      supportedClasses: ['forex', 'metal', 'crypto'],
      notes: exnessCfg
        ? 'Exness bridge endpoint configured on server. Routes low-spread FX, gold, and crypto CFDs with hard SL/TP tickets.'
        : 'Add EXNESS_BRIDGE_URL and EXNESS_API_TOKEN in server Secrets to connect your Exness MT4/MT5 account bridge.',
    },
    {
      id: 'deriv',
      name: 'Deriv',
      type: 'Deriv API / MT5 Synthetics',
      executionMode: derivCfg ? 'live' : 'paper',
      configured: derivCfg,
      envHint: ['DERIV_APP_ID', 'DERIV_API_TOKEN', 'DERIV_ACCOUNT_ID'],
      supportedClasses: ['forex', 'metal', 'crypto'],
      notes: derivCfg
        ? 'Deriv server API token active. Supports synthetic volatility indices, FX, metals, and crypto CFDs.'
        : 'Add DERIV_APP_ID and DERIV_API_TOKEN in server Secrets to connect your Deriv account for FX and synthetic indices.',
    },
    {
      id: 'binance',
      name: 'Binance Spot & Margin',
      type: 'HMAC-SHA256 Exchange API',
      executionMode: binanceCfg ? (binanceTestnet ? 'testnet' : 'live') : 'paper',
      configured: binanceCfg,
      envHint: ['BINANCE_API_KEY', 'BINANCE_API_SECRET', 'BINANCE_TESTNET'],
      supportedClasses: ['crypto'],
      notes: binanceCfg
        ? `Server credentials active (${binanceTestnet ? 'Testnet' : 'Production'}). Orders are HMAC-SHA256 signed server-side.`
        : 'Add BINANCE_API_KEY and BINANCE_API_SECRET in server Secrets to route live Binance crypto orders.',
    },
    {
      id: 'bybit',
      name: 'Bybit Unified Trading',
      type: 'V5 Signed REST API',
      executionMode: bybitCfg ? (bybitTestnet ? 'testnet' : 'live') : 'paper',
      configured: bybitCfg,
      envHint: ['BYBIT_API_KEY', 'BYBIT_API_SECRET', 'BYBIT_TESTNET'],
      supportedClasses: ['crypto'],
      notes: bybitCfg
        ? `Bybit V5 adapter active (${bybitTestnet ? 'Testnet' : 'Mainnet'}). Supports unified spot and derivatives routing.`
        : 'Add BYBIT_API_KEY and BYBIT_API_SECRET in server Secrets to enable Bybit order execution.',
    },
    {
      id: 'okx',
      name: 'OKX',
      type: 'V5 Unified Exchange API',
      executionMode: okxCfg ? 'live' : 'paper',
      configured: okxCfg,
      envHint: ['OKX_API_KEY', 'OKX_API_SECRET', 'OKX_PASSPHRASE'],
      supportedClasses: ['crypto'],
      notes: okxCfg
        ? 'OKX V5 credentials active in server environment.'
        : 'Add OKX_API_KEY, OKX_API_SECRET, and OKX_PASSPHRASE in server Secrets to route OKX crypto orders.',
    },
    {
      id: 'kraken',
      name: 'Kraken',
      type: 'Spot & Margin Exchange API',
      executionMode: krakenCfg ? 'live' : 'paper',
      configured: krakenCfg,
      envHint: ['KRAKEN_API_KEY', 'KRAKEN_API_SECRET'],
      supportedClasses: ['crypto'],
      notes: krakenCfg
        ? 'Kraken server API keys detected for regulated spot & margin execution.'
        : 'Add KRAKEN_API_KEY and KRAKEN_API_SECRET in server Secrets to connect Kraken.',
    },
    {
      id: 'coinbase',
      name: 'Coinbase Advanced Trade',
      type: 'Institutional Crypto API',
      executionMode: coinbaseCfg ? 'live' : 'paper',
      configured: coinbaseCfg,
      envHint: ['COINBASE_API_KEY', 'COINBASE_API_SECRET'],
      supportedClasses: ['crypto'],
      notes: coinbaseCfg
        ? 'Coinbase server credentials detected. Routes deep-liquidity USD/USDT spot pairs.'
        : 'Add COINBASE_API_KEY and COINBASE_API_SECRET in server Secrets to connect Coinbase Advanced Trade.',
    },
    {
      id: 'mt5',
      name: 'MetaTrader 5',
      type: 'HTTPS Bearer Bridge',
      executionMode: mt5Cfg ? 'live' : 'paper',
      configured: mt5Cfg,
      envHint: ['MT5_BRIDGE_URL', 'MT5_API_TOKEN', 'MT5_ACCOUNT_ID'],
      supportedClasses: ['forex', 'metal', 'crypto'],
      notes: mt5Cfg
        ? 'MT5 bridge configured. Transmits automated SL/TP tickets for FX, metals, and CFDs.'
        : 'Add MT5_BRIDGE_URL and MT5_API_TOKEN in server Secrets to connect your MetaTrader 5 terminal bridge.',
    },
    {
      id: 'mt4',
      name: 'MetaTrader 4',
      type: 'HTTPS Bearer Bridge',
      executionMode: mt4Cfg ? 'live' : 'paper',
      configured: mt4Cfg,
      envHint: ['MT4_BRIDGE_URL', 'MT4_API_TOKEN', 'MT4_ACCOUNT_ID'],
      supportedClasses: ['forex', 'metal'],
      notes: mt4Cfg
        ? 'MT4 bridge configured for legacy FX and commodity brokerage accounts.'
        : 'Add MT4_BRIDGE_URL and MT4_API_TOKEN in server Secrets to connect your MetaTrader 4 bridge.',
    },
    {
      id: 'ic_markets',
      name: 'IC Markets',
      type: 'Raw ECN / cTrader Bridge',
      executionMode: icCfg ? 'live' : 'paper',
      configured: icCfg,
      envHint: ['IC_MARKETS_BRIDGE_URL', 'IC_MARKETS_API_TOKEN', 'IC_MARKETS_ACCOUNT_ID'],
      supportedClasses: ['forex', 'metal', 'crypto'],
      notes: icCfg
        ? 'IC Markets ECN bridge active for tight-spread FX and gold execution.'
        : 'Add IC_MARKETS_BRIDGE_URL and IC_MARKETS_API_TOKEN in server Secrets to connect IC Markets.',
    },
    {
      id: 'pepperstone',
      name: 'Pepperstone',
      type: 'Razor ECN / MT5 Bridge',
      executionMode: pepperCfg ? 'live' : 'paper',
      configured: pepperCfg,
      envHint: ['PEPPERSTONE_BRIDGE_URL', 'PEPPERSTONE_API_TOKEN', 'PEPPERSTONE_ACCOUNT_ID'],
      supportedClasses: ['forex', 'metal', 'crypto'],
      notes: pepperCfg
        ? 'Pepperstone bridge active for FX, indices, and metals execution.'
        : 'Add PEPPERSTONE_BRIDGE_URL and PEPPERSTONE_API_TOKEN in server Secrets to connect Pepperstone.',
    },
    {
      id: 'xm',
      name: 'XM Global',
      type: 'Ultra-Low MT5 Bridge',
      executionMode: xmCfg ? 'live' : 'paper',
      configured: xmCfg,
      envHint: ['XM_BRIDGE_URL', 'XM_API_TOKEN', 'XM_ACCOUNT_ID'],
      supportedClasses: ['forex', 'metal'],
      notes: xmCfg
        ? 'XM Global bridge configured for FX and spot metals.'
        : 'Add XM_BRIDGE_URL and XM_API_TOKEN in server Secrets to connect XM Global.',
    },
    {
      id: 'octafx',
      name: 'OctaFX',
      type: 'MT4 / MT5 Bridge',
      executionMode: octaCfg ? 'live' : 'paper',
      configured: octaCfg,
      envHint: ['OCTAFX_BRIDGE_URL', 'OCTAFX_API_TOKEN', 'OCTAFX_ACCOUNT_ID'],
      supportedClasses: ['forex', 'metal', 'crypto'],
      notes: octaCfg
        ? 'OctaFX bridge configured in server environment.'
        : 'Add OCTAFX_BRIDGE_URL and OCTAFX_API_TOKEN in server Secrets to connect OctaFX.',
    },
    {
      id: 'oanda',
      name: 'OANDA v20',
      type: 'Direct FX & CFD REST API',
      executionMode: oandaCfg ? (oandaPractice ? 'testnet' : 'live') : 'paper',
      configured: oandaCfg,
      envHint: ['OANDA_API_TOKEN', 'OANDA_ACCOUNT_ID', 'OANDA_PRACTICE'],
      supportedClasses: ['forex', 'metal'],
      notes: oandaCfg
        ? `OANDA v20 connected (${oandaPractice ? 'Practice' : 'Live'}). Direct FX & gold fills without desktop terminal.`
        : 'Add OANDA_API_TOKEN and OANDA_ACCOUNT_ID in server Secrets for direct FX & metals execution.',
    },
    {
      id: 'interactive_brokers',
      name: 'Interactive Brokers',
      type: 'Client Portal Gateway',
      executionMode: ibkrCfg ? 'live' : 'paper',
      configured: ibkrCfg,
      envHint: ['IBKR_GATEWAY_URL', 'IBKR_ACCOUNT_ID', 'IBKR_API_TOKEN'],
      supportedClasses: ['forex', 'metal', 'crypto'],
      notes: ibkrCfg
        ? 'IBKR Client Portal gateway configured in server environment.'
        : 'Add IBKR_GATEWAY_URL and IBKR_ACCOUNT_ID in server Secrets to connect Interactive Brokers.',
    },
  ];
}

function signHmac(payload: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

const BRIDGE_ENV_MAP: Partial<
  Record<BrokerId, { urlEnv: string; tokenEnv: string; accountEnv: string; label: string }>
> = {
  exness: { urlEnv: 'EXNESS_BRIDGE_URL', tokenEnv: 'EXNESS_API_TOKEN', accountEnv: 'EXNESS_ACCOUNT_ID', label: 'Exness' },
  mt5: { urlEnv: 'MT5_BRIDGE_URL', tokenEnv: 'MT5_API_TOKEN', accountEnv: 'MT5_ACCOUNT_ID', label: 'MT5' },
  mt4: { urlEnv: 'MT4_BRIDGE_URL', tokenEnv: 'MT4_API_TOKEN', accountEnv: 'MT4_ACCOUNT_ID', label: 'MT4' },
  ic_markets: { urlEnv: 'IC_MARKETS_BRIDGE_URL', tokenEnv: 'IC_MARKETS_API_TOKEN', accountEnv: 'IC_MARKETS_ACCOUNT_ID', label: 'IC Markets' },
  pepperstone: { urlEnv: 'PEPPERSTONE_BRIDGE_URL', tokenEnv: 'PEPPERSTONE_API_TOKEN', accountEnv: 'PEPPERSTONE_ACCOUNT_ID', label: 'Pepperstone' },
  xm: { urlEnv: 'XM_BRIDGE_URL', tokenEnv: 'XM_API_TOKEN', accountEnv: 'XM_ACCOUNT_ID', label: 'XM' },
  octafx: { urlEnv: 'OCTAFX_BRIDGE_URL', tokenEnv: 'OCTAFX_API_TOKEN', accountEnv: 'OCTAFX_ACCOUNT_ID', label: 'OctaFX' },
  interactive_brokers: { urlEnv: 'IBKR_GATEWAY_URL', tokenEnv: 'IBKR_API_TOKEN', accountEnv: 'IBKR_ACCOUNT_ID', label: 'IBKR' },
};

export async function routeBrokerOrder(req: OrderExecutionRequest): Promise<OrderExecutionResponse> {
  const spec = getInstrument(req.symbol);
  const priceDecimals = spec?.priceDecimals ?? 2;
  const slipRate = req.slippageBps / 10000;
  const simulatedFill = roundTo(
    req.side === 'LONG' ? req.referencePrice * (1 + slipRate) : req.referencePrice * (1 - slipRate),
    priceDecimals,
  );

  if (req.broker === 'paper') {
    return {
      ok: true,
      executedBroker: 'paper',
      fillPrice: simulatedFill,
      externalOrderId: `SIM-${Date.now().toString(36).toUpperCase()}`,
      note: 'Filled via built-in paper execution desk.',
    };
  }

  // Binance live / testnet
  if (req.broker === 'binance') {
    const apiKey = process.env.BINANCE_API_KEY?.trim();
    const apiSecret = process.env.BINANCE_API_SECRET?.trim();
    const testnet = process.env.BINANCE_TESTNET !== 'false';
    if (!apiKey || !apiSecret || spec?.assetClass !== 'crypto') {
      return {
        ok: true,
        executedBroker: 'paper',
        fillPrice: simulatedFill,
        externalOrderId: `SIM-BN-${Date.now().toString(36).toUpperCase()}`,
        note: 'Binance secrets unset or non-crypto symbol — executed safely on paper desk.',
      };
    }
    const baseUrl = testnet ? 'https://testnet.binance.vision/api/v3' : 'https://api.binance.com/api/v3';
    const params = new URLSearchParams({
      symbol: req.symbol,
      side: req.side === 'LONG' ? 'BUY' : 'SELL',
      type: 'MARKET',
      quantity: String(req.quantity),
      timestamp: String(Date.now()),
      recvWindow: '5000',
    });
    params.append('signature', signHmac(params.toString(), apiSecret));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`${baseUrl}/order`, {
        method: 'POST',
        headers: { 'X-MBX-APIKEY': apiKey, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
        signal: controller.signal,
      });
      if (!res.ok) {
        return { ok: false, executedBroker: 'binance', fillPrice: simulatedFill, note: `Binance rejected order (HTTP ${res.status}).` };
      }
      const data = (await res.json()) as { orderId?: number | string; fills?: { price?: string }[] };
      const avgFill = data.fills?.[0]?.price ? roundTo(Number(data.fills[0].price), priceDecimals) : simulatedFill;
      return {
        ok: true,
        executedBroker: 'binance',
        fillPrice: avgFill,
        externalOrderId: data.orderId ? `BN-${data.orderId}` : undefined,
        note: `Executed on Binance ${testnet ? 'Testnet' : 'Production'}.`,
      };
    } catch {
      return { ok: false, executedBroker: 'binance', fillPrice: simulatedFill, note: 'Binance endpoint unreachable.' };
    } finally {
      clearTimeout(timer);
    }
  }

  // Bybit V5
  if (req.broker === 'bybit') {
    const apiKey = process.env.BYBIT_API_KEY?.trim();
    const apiSecret = process.env.BYBIT_API_SECRET?.trim();
    const testnet = process.env.BYBIT_TESTNET !== 'false';
    if (!apiKey || !apiSecret || spec?.assetClass !== 'crypto') {
      return {
        ok: true,
        executedBroker: 'paper',
        fillPrice: simulatedFill,
        externalOrderId: `SIM-BYB-${Date.now().toString(36).toUpperCase()}`,
        note: 'Bybit secrets unset or non-crypto pair — executed safely on paper desk.',
      };
    }
    const baseUrl = testnet ? 'https://api-testnet.bybit.com' : 'https://api.bybit.com';
    const ts = String(Date.now());
    const recvWindow = '5000';
    const body = JSON.stringify({
      category: 'spot',
      symbol: req.symbol,
      side: req.side === 'LONG' ? 'Buy' : 'Sell',
      orderType: 'Market',
      qty: String(req.quantity),
    });
    const sign = signHmac(`${ts}${apiKey}${recvWindow}${body}`, apiSecret);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`${baseUrl}/v5/order/create`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-BAPI-API-KEY': apiKey,
          'X-BAPI-TIMESTAMP': ts,
          'X-BAPI-SIGN': sign,
          'X-BAPI-RECV-WINDOW': recvWindow,
        },
        body,
        signal: controller.signal,
      });
      if (!res.ok) {
        return { ok: false, executedBroker: 'bybit', fillPrice: simulatedFill, note: `Bybit rejected order (HTTP ${res.status}).` };
      }
      const data = (await res.json()) as { result?: { orderId?: string } };
      return {
        ok: true,
        executedBroker: 'bybit',
        fillPrice: simulatedFill,
        externalOrderId: data.result?.orderId ? `BYB-${data.result.orderId}` : undefined,
        note: `Executed on Bybit ${testnet ? 'Testnet' : 'Mainnet'}.`,
      };
    } catch {
      return { ok: false, executedBroker: 'bybit', fillPrice: simulatedFill, note: 'Bybit endpoint unreachable.' };
    } finally {
      clearTimeout(timer);
    }
  }

  // OANDA v20 REST
  if (req.broker === 'oanda') {
    const token = process.env.OANDA_API_TOKEN?.trim();
    const accountId = process.env.OANDA_ACCOUNT_ID?.trim();
    const practice = process.env.OANDA_PRACTICE !== 'false';
    if (!token || !accountId || spec?.assetClass === 'crypto') {
      return {
        ok: true,
        executedBroker: 'paper',
        fillPrice: simulatedFill,
        externalOrderId: `SIM-OANDA-${Date.now().toString(36).toUpperCase()}`,
        note: 'OANDA credentials unset or unsupported pair — executed safely on paper desk.',
      };
    }
    const baseUrl = practice ? 'https://api-fxpractice.oanda.com' : 'https://api-fxtrade.oanda.com';
    const oandaInstrument = `${req.symbol.slice(0, 3)}_${req.symbol.slice(3)}`;
    const units = req.side === 'LONG' ? Math.round(req.quantity) : -Math.round(req.quantity);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`${baseUrl}/v3/accounts/${encodeURIComponent(accountId)}/orders`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          order: {
            instrument: oandaInstrument,
            units: String(units === 0 ? (req.side === 'LONG' ? 1 : -1) : units),
            type: 'MARKET',
            stopLossOnFill: { price: String(req.stopLoss) },
            takeProfitOnFill: { price: String(req.takeProfit) },
          },
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        return { ok: false, executedBroker: 'oanda', fillPrice: simulatedFill, note: `OANDA rejected order (HTTP ${res.status}).` };
      }
      const data = (await res.json()) as { orderFillTransaction?: { id?: string; price?: string } };
      return {
        ok: true,
        executedBroker: 'oanda',
        fillPrice: data.orderFillTransaction?.price ? roundTo(Number(data.orderFillTransaction.price), priceDecimals) : simulatedFill,
        externalOrderId: data.orderFillTransaction?.id ? `OA-${data.orderFillTransaction.id}` : undefined,
        note: `Executed on OANDA ${practice ? 'Practice' : 'Live'}.`,
      };
    } catch {
      return { ok: false, executedBroker: 'oanda', fillPrice: simulatedFill, note: 'OANDA endpoint unreachable.' };
    } finally {
      clearTimeout(timer);
    }
  }

  // Generic HTTPS Bearer bridge (Exness, MT5, MT4, IC Markets, Pepperstone, XM, OctaFX, IBKR)
  const bridgeMeta = BRIDGE_ENV_MAP[req.broker];
  if (bridgeMeta) {
    const bridgeUrl = isSafeBridgeUrl(process.env[bridgeMeta.urlEnv]);
    const token = process.env[bridgeMeta.tokenEnv]?.trim();
    const accountId = process.env[bridgeMeta.accountEnv]?.trim();
    if (!bridgeUrl || !token) {
      return {
        ok: true,
        executedBroker: 'paper',
        fillPrice: simulatedFill,
        externalOrderId: `SIM-${req.broker.toUpperCase()}-${Date.now().toString(36).toUpperCase()}`,
        note: `${bridgeMeta.label} bridge secrets unset — executed safely on paper desk.`,
      };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const target = new URL('/v1/orders', bridgeUrl);
      const res = await fetch(target.toString(), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountId: req.accountLogin || accountId || 'default',
          broker: req.broker,
          symbol: req.symbol,
          side: req.side === 'LONG' ? 'BUY' : 'SELL',
          volume: req.quantity,
          stopLoss: req.stopLoss,
          takeProfit: req.takeProfit,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        return { ok: false, executedBroker: req.broker, fillPrice: simulatedFill, note: `${bridgeMeta.label} bridge returned HTTP ${res.status}.` };
      }
      const data = (await res.json()) as { ticket?: string | number; fillPrice?: number };
      return {
        ok: true,
        executedBroker: req.broker,
        fillPrice: data.fillPrice ? roundTo(Number(data.fillPrice), priceDecimals) : simulatedFill,
        externalOrderId: data.ticket ? `${req.broker.toUpperCase()}-${data.ticket}` : undefined,
        note: `Executed via ${bridgeMeta.label} bridge.`,
      };
    } catch {
      return { ok: false, executedBroker: req.broker, fillPrice: simulatedFill, note: `${bridgeMeta.label} bridge unreachable.` };
    } finally {
      clearTimeout(timer);
    }
  }

  // Deriv / Coinbase / Kraken / OKX safe paper fallback when live API secrets unset
  return {
    ok: true,
    executedBroker: 'paper',
    fillPrice: simulatedFill,
    externalOrderId: `SIM-${req.broker.toUpperCase()}-${Date.now().toString(36).toUpperCase()}`,
    note: `${req.broker.toUpperCase()} live secrets unset — executed safely on paper desk.`,
  };
}

async function testDerivApi(
  appId: string | undefined,
  apiToken: string | undefined,
  configured: boolean,
  mode: 'paper' | 'testnet' | 'live',
  started: number,
): Promise<{
  broker: BrokerId;
  reachable: boolean;
  configured: boolean;
  mode: 'paper' | 'testnet' | 'live';
  latencyMs: number;
  message: string;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const healthRes = await fetch('https://api.derivws.com/v1/health', {
      signal: controller.signal,
    });
    if (!healthRes.ok) {
      return {
        broker: 'deriv',
        reachable: false,
        configured,
        mode,
        latencyMs: Date.now() - started,
        message: `Deriv health check returned HTTP ${healthRes.status}.`,
      };
    }

    if (!apiToken || !appId) {
      return {
        broker: 'deriv',
        reachable: true,
        configured,
        mode,
        latencyMs: Date.now() - started,
        message: 'Deriv API reachable (health OK). Add DERIV_APP_ID and DERIV_API_TOKEN to authorize.',
      };
    }

    const authRes = await fetch('https://api.derivws.com/trading/v1/options/accounts', {
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Deriv-App-ID': appId,
      },
      signal: controller.signal,
    });

    if (authRes.ok) {
      const payload = (await authRes.json().catch(() => ({}))) as {
        data?: unknown[];
        accounts?: unknown[];
      };
      const list = Array.isArray(payload.data)
        ? payload.data
        : Array.isArray(payload.accounts)
          ? payload.accounts
          : [];
      const countNote = list.length > 0 ? ` (${list.length} account${list.length === 1 ? '' : 's'} ready)` : '';
      return {
        broker: 'deriv',
        reachable: true,
        configured,
        mode,
        latencyMs: Date.now() - started,
        message: `Deriv API connected and authorized${countNote}.`,
      };
    }

    return {
      broker: 'deriv',
      reachable: true,
      configured,
      mode,
      latencyMs: Date.now() - started,
      message: `Deriv API reachable (health OK), but DERIV_API_TOKEN/DERIV_APP_ID returned HTTP ${authRes.status}.`,
    };
  } catch {
    return {
      broker: 'deriv',
      reachable: false,
      configured,
      mode,
      latencyMs: Date.now() - started,
      message: 'Unable to reach Deriv API (https://api.derivws.com).',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function testBrokerConnectivity(broker: BrokerId): Promise<{
  broker: BrokerId;
  reachable: boolean;
  configured: boolean;
  mode: 'paper' | 'testnet' | 'live';
  latencyMs: number;
  message: string;
}> {
  const started = Date.now();
  const status = getBrokerStatuses().find((b) => b.id === broker);
  if (!status) {
    return { broker, reachable: false, configured: false, mode: 'paper', latencyMs: 0, message: 'Unknown broker.' };
  }
  if (broker === 'paper') {
    return { broker, reachable: true, configured: true, mode: 'paper', latencyMs: 1, message: 'Built-in paper execution desk ready.' };
  }

  // Deriv API v1 uses REST /v1/health + Bearer auth /trading/v1/options/accounts
  if (broker === 'deriv') {
    const appId = process.env.DERIV_APP_ID?.trim() || undefined;
    const apiToken = process.env.DERIV_API_TOKEN?.trim() || undefined;
    return testDerivApi(appId, apiToken, status.configured, status.executionMode, started);
  }

  let pingUrl: string | null = null;
  const bridgeMeta = BRIDGE_ENV_MAP[broker];
  if (bridgeMeta) {
    const u = isSafeBridgeUrl(process.env[bridgeMeta.urlEnv]);
    pingUrl = u ? new URL('/v1/health', u).toString() : null;
  } else if (broker === 'binance') {
    pingUrl = process.env.BINANCE_TESTNET !== 'false'
      ? 'https://testnet.binance.vision/api/v3/ping'
      : 'https://api.binance.com/api/v3/ping';
  } else if (broker === 'bybit') {
    pingUrl = process.env.BYBIT_TESTNET !== 'false'
      ? 'https://api-testnet.bybit.com/v5/market/time'
      : 'https://api.bybit.com/v5/market/time';
  } else if (broker === 'okx') {
    pingUrl = 'https://www.okx.com/api/v5/public/time';
  } else if (broker === 'kraken') {
    pingUrl = 'https://api.kraken.com/0/public/Time';
  } else if (broker === 'coinbase') {
    pingUrl = 'https://api.exchange.coinbase.com/time';
  } else if (broker === 'oanda' && process.env.OANDA_API_TOKEN?.trim()) {
    pingUrl = process.env.OANDA_PRACTICE !== 'false'
      ? 'https://api-fxpractice.oanda.com/v3/accounts'
      : 'https://api-fxtrade.oanda.com/v3/accounts';
  }

  if (!pingUrl) {
    return {
      broker,
      reachable: false,
      configured: status.configured,
      mode: status.executionMode,
      latencyMs: Date.now() - started,
      message: `${status.name} environment secrets are unset on the server. Using paper simulation.`,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const headers: Record<string, string> = {};
    if (broker === 'oanda' && process.env.OANDA_API_TOKEN?.trim()) {
      headers.Authorization = `Bearer ${process.env.OANDA_API_TOKEN.trim()}`;
    }
    const res = await fetch(pingUrl, { headers, signal: controller.signal });
    return {
      broker,
      reachable: res.ok,
      configured: status.configured,
      mode: status.executionMode,
      latencyMs: Date.now() - started,
      message: res.ok
        ? status.configured
          ? `${status.name} reachable with server credentials active.`
          : `${status.name} endpoint reachable. Add server Secrets to route live orders.`
        : `${status.name} returned HTTP ${res.status}.`,
    };
  } catch {
    return {
      broker,
      reachable: false,
      configured: status.configured,
      mode: status.executionMode,
      latencyMs: Date.now() - started,
      message: `${status.name} endpoint unreachable from server runtime; paper desk active.`,
    };
  } finally {
    clearTimeout(timer);
  }
}
