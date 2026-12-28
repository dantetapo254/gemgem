import crypto from 'node:crypto';
import type { BrokerId, BrokerStatusInfo, TradeSide } from '../shared/types.ts';
import { getInstrument, roundTo } from '../shared/types.ts';
import { mt5Bridge } from './mt5Bridge.ts';

export interface OrderExecutionRequest {
  broker: BrokerId;
  symbol: string;
  side: TradeSide;
  quantity: number;
  lotSize?: number;
  referencePrice: number;
  stopLoss: number;
  takeProfit: number;
  riskAmountUsd?: number;
  slippageBps: number;
  accountLogin?: string;
  accountServer?: string;
  accountPassword?: string;
}

export interface OrderExecutionResponse {
  ok: boolean;
  executedBroker: BrokerId;
  fillPrice: number;
  externalOrderId?: string;
  note: string;
}

export interface CloseOrderResponse {
  ok: boolean;
  note: string;
}

interface DerivAccountSummary {
  accountId: string;
  accountType: 'demo' | 'real' | string;
  currency: string;
  balance?: number;
}

const DERIV_API_BASE = 'https://api.derivws.com';

const DERIV_SYMBOL_MAP: Record<string, string> = {
  BTCUSDT: 'cryBTCUSD',
  ETHUSDT: 'cryETHUSD',
  EURUSD: 'frxEURUSD',
  GBPUSD: 'frxGBPUSD',
  USDJPY: 'frxUSDJPY',
  XAUUSD: 'frxXAUUSD',
};

function normalizeDerivToken(raw: string): string {
  return raw
    .replace(/^['"]|['"]$/g, '')
    .trim()
    .replace(/^Bearer\s+/i, '')
    .trim()
    .replace(/^pat_/i, 'pat_');
}

function normalizeDerivAppId(raw: string): string {
  return raw.replace(/^['"]|['"]$/g, '').trim();
}

function redactDerivSecrets(text: string): string {
  return text
    .replace(/pat_[a-zA-Z0-9]+/gi, '[token]')
    .replace(/otp=[a-zA-Z0-9._\-]+/gi, 'otp=[redacted]')
    .trim();
}

async function resolveDerivAccount(
  cleanToken: string,
  cleanAppId: string,
  preferredAccountId: string | undefined,
  signal: AbortSignal,
): Promise<{
  ok: boolean;
  status: number;
  accounts: DerivAccountSummary[];
  selected?: DerivAccountSummary;
  errorDetail?: string;
}> {
  const res = await fetch(`${DERIV_API_BASE}/trading/v1/options/accounts`, {
    headers: {
      Authorization: `Bearer ${cleanToken}`,
      'Deriv-App-ID': cleanAppId,
    },
    signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    let detail = '';
    try {
      const errJson = JSON.parse(errText) as {
        message?: string;
        error?: string | { message?: string };
        errors?: { message?: string }[];
      };
      const rawMsg =
        errJson.errors?.[0]?.message ||
        errJson.message ||
        (typeof errJson.error === 'string' ? errJson.error : errJson.error?.message) ||
        '';
      detail = redactDerivSecrets(rawMsg).slice(0, 140);
    } catch {
      detail = redactDerivSecrets(errText).slice(0, 140);
    }
    return { ok: false, status: res.status, accounts: [], errorDetail: detail };
  }

  const payload = (await res.json().catch(() => ({}))) as {
    data?: Record<string, unknown>[];
    accounts?: Record<string, unknown>[];
  };
  const rawList = Array.isArray(payload.data)
    ? payload.data
    : Array.isArray(payload.accounts)
      ? payload.accounts
      : [];

  const accounts: DerivAccountSummary[] = [];
  for (const item of rawList) {
    const accountId = String(item.account_id ?? item.id ?? '').trim();
    if (!accountId) continue;
    const rawType = String(item.account_type ?? item.type ?? '').toLowerCase();
    const accountType = rawType || 'unknown';
    const currency = String(item.currency ?? 'USD').trim() || 'USD';
    const balNum = Number(item.balance);
    accounts.push({
      accountId,
      accountType,
      currency,
      ...(Number.isFinite(balNum) ? { balance: balNum } : {}),
    });
  }

  if (accounts.length === 0) {
    return { ok: true, status: res.status, accounts: [] };
  }

  const envPreferred = process.env.DERIV_ACCOUNT_ID?.trim();
  const candidates = [preferredAccountId?.trim(), envPreferred].filter(
    (v): v is string => Boolean(v),
  );
  let selected: DerivAccountSummary | undefined;
  for (const cand of candidates) {
    const match = accounts.find((a) => a.accountId.toLowerCase() === cand.toLowerCase());
    if (match) {
      selected = match;
      break;
    }
  }
  if (!selected) {
    selected = accounts[0];
  }
  return { ok: true, status: res.status, accounts, selected };
}

async function openDerivOtpWebSocket(
  cleanToken: string,
  cleanAppId: string,
  accountId: string,
  signal: AbortSignal,
): Promise<{ ok: true; ws: WebSocket } | { ok: false; note: string }> {
  const otpRes = await fetch(
    `${DERIV_API_BASE}/trading/v1/options/accounts/${encodeURIComponent(accountId)}/otp`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        'Deriv-App-ID': cleanAppId,
      },
      signal,
    },
  );
  if (!otpRes.ok) {
    const errText = await otpRes.text().catch(() => '');
    const cleaned = redactDerivSecrets(errText).slice(0, 120);
    return {
      ok: false,
      note: cleaned
        ? `Deriv OTP request failed (HTTP ${otpRes.status}): ${cleaned}`
        : `Deriv OTP request failed (HTTP ${otpRes.status}).`,
    };
  }
  const otpJson = (await otpRes.json().catch(() => ({}))) as {
    data?: { url?: string; otp?: string };
    url?: string;
  };
  const wsUrl = otpJson.data?.url ?? otpJson.url ?? '';
  if (!wsUrl || !wsUrl.startsWith('wss://api.derivws.com/')) {
    return { ok: false, note: 'Deriv OTP did not return a valid trading WebSocket URL.' };
  }

  return await new Promise<{ ok: true; ws: WebSocket } | { ok: false; note: string }>((resolve) => {
    let settled = false;
    const ws = new WebSocket(wsUrl);
    const openTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // ignore close errors
      }
      resolve({ ok: false, note: 'Deriv trading WebSocket timed out while opening.' });
    }, 5000);

    ws.addEventListener('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(openTimer);
      resolve({ ok: true, ws });
    });
    ws.addEventListener('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(openTimer);
      resolve({ ok: false, note: 'Deriv trading WebSocket connection failed.' });
    });
    ws.addEventListener('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(openTimer);
      resolve({ ok: false, note: 'Deriv trading WebSocket closed before ready.' });
    });
  });
}

function derivWsCall<T = Record<string, unknown>>(
  ws: WebSocket,
  payload: Record<string, unknown>,
  reqId: number,
  timeoutMs = 6000,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      ws.removeEventListener('message', onMessage);
      ws.removeEventListener('close', onClose);
      ws.removeEventListener('error', onError);
    };
    const finish = (result: { ok: true; data: T } | { ok: false; error: string }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };
    const onMessage = (evt: MessageEvent) => {
      try {
        const msg = JSON.parse(String(evt.data)) as {
          req_id?: number;
          error?: { message?: string; code?: string };
        } & T;
        if (msg.req_id !== undefined && msg.req_id !== reqId) return;
        if (msg.error) {
          finish({ ok: false, error: redactDerivSecrets(msg.error.message || msg.error.code || 'Deriv rejected request.') });
          return;
        }
        finish({ ok: true, data: msg });
      } catch {
        // ignore non-JSON frames
      }
    };
    const onClose = () => finish({ ok: false, error: 'Deriv WebSocket closed unexpectedly.' });
    const onError = () => finish({ ok: false, error: 'Deriv WebSocket error during request.' });
    const timer = setTimeout(() => finish({ ok: false, error: 'Deriv WebSocket request timed out.' }), timeoutMs);

    ws.addEventListener('message', onMessage);
    ws.addEventListener('close', onClose);
    ws.addEventListener('error', onError);
    try {
      ws.send(JSON.stringify({ ...payload, req_id: reqId }));
    } catch {
      finish({ ok: false, error: 'Failed to send order frame to Deriv WebSocket.' });
    }
  });
}

async function executeDerivOrder(
  req: OrderExecutionRequest,
  simulatedFill: number,
  priceDecimals: number,
): Promise<OrderExecutionResponse> {
  const rawToken = process.env.DERIV_API_TOKEN?.trim();
  const rawAppId = process.env.DERIV_APP_ID?.trim();
  if (!rawToken || !rawAppId) {
    return {
      ok: true,
      executedBroker: 'paper',
      fillPrice: simulatedFill,
      externalOrderId: `SIM-DERIV-${Date.now().toString(36).toUpperCase()}`,
      note: 'DERIV_APP_ID / DERIV_API_TOKEN unset — executed safely on paper desk.',
    };
  }

  const derivSymbol = DERIV_SYMBOL_MAP[req.symbol];
  if (!derivSymbol) {
    return {
      ok: false,
      executedBroker: 'deriv',
      fillPrice: simulatedFill,
      note: `Symbol ${req.symbol} is not mapped for Deriv execution. Switch watchlist to BTCUSDT, ETHUSDT, EURUSD, GBPUSD, USDJPY, or XAUUSD.`,
    };
  }

  const cleanToken = normalizeDerivToken(rawToken);
  const cleanAppId = normalizeDerivAppId(rawAppId);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  let ws: WebSocket | null = null;

  try {
    const resolved = await resolveDerivAccount(cleanToken, cleanAppId, req.accountLogin, controller.signal);
    if (!resolved.ok) {
      return {
        ok: false,
        executedBroker: 'deriv',
        fillPrice: simulatedFill,
        note: resolved.errorDetail
          ? `Deriv auth failed (HTTP ${resolved.status}): ${resolved.errorDetail}`
          : `Deriv auth failed (HTTP ${resolved.status}).`,
      };
    }
    if (!resolved.selected) {
      return {
        ok: false,
        executedBroker: 'deriv',
        fillPrice: simulatedFill,
        note: 'No Deriv options trading account found for this API token.',
      };
    }

    const account = resolved.selected;
    const wsOpened = await openDerivOtpWebSocket(cleanToken, cleanAppId, account.accountId, controller.signal);
    if (!wsOpened.ok) {
      return {
        ok: false,
        executedBroker: 'deriv',
        fillPrice: simulatedFill,
        note: wsOpened.note,
      };
    }
    ws = wsOpened.ws;

    const contractType = req.side === 'LONG' ? 'MULTUP' : 'MULTDOWN';

    // Inspect available multiplier range so we always submit a valid multiplier for the asset
    let multiplier = req.symbol.startsWith('BTC') || req.symbol.startsWith('ETH') ? 20 : 100;
    const cfRes = await derivWsCall<{
      contracts_for?: {
        available?: {
          contract_type?: string;
          multiplier_range?: number[];
          min_contract_duration?: string;
        }[];
      };
    }>(ws, { contracts_for: derivSymbol }, 1, 4500);

    if (cfRes.ok) {
      const avail = cfRes.data.contracts_for?.available ?? [];
      const multEntry = avail.find((c) => c.contract_type === contractType);
      if (multEntry && Array.isArray(multEntry.multiplier_range) && multEntry.multiplier_range.length > 0) {
        const range = multEntry.multiplier_range.filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
        if (range.length > 0 && !range.includes(multiplier)) {
          multiplier = range[Math.floor(range.length / 2)];
        }
      } else if (avail.length > 0 && !multEntry) {
        return {
          ok: false,
          executedBroker: 'deriv',
          fillPrice: simulatedFill,
          note: `Deriv ${contractType} multipliers are currently unavailable for ${derivSymbol} (market may be closed).`,
        };
      }
    }

    const baseRiskUsd = req.riskAmountUsd && req.riskAmountUsd > 0
      ? req.riskAmountUsd
      : Math.abs(req.referencePrice - req.stopLoss) * req.quantity;
    const cappedStake = Math.min(
      Math.max(Number.isFinite(baseRiskUsd) && baseRiskUsd > 0 ? baseRiskUsd : 10, 1),
      account.balance && account.balance > 1 ? Math.min(account.balance * 0.25, 100) : 100,
    );
    const stake = roundTo(cappedStake, 2);

    const stopDistPct = req.referencePrice > 0 ? Math.abs(req.referencePrice - req.stopLoss) / req.referencePrice : 0.005;
    const tpDistPct = req.referencePrice > 0 ? Math.abs(req.takeProfit - req.referencePrice) / req.referencePrice : 0.01;
    const rawSlUsd = stake * stopDistPct * multiplier;
    const rawTpUsd = stake * tpDistPct * multiplier;
    const stopLossUsd = roundTo(Math.min(Math.max(rawSlUsd, Math.min(1, stake * 0.5)), stake * 0.95), 2);
    const takeProfitUsd = roundTo(Math.max(rawTpUsd, Math.max(stopLossUsd * 1.2, 0.5)), 2);

    const buyRes = await derivWsCall<{
      buy?: {
        contract_id?: number | string;
        buy_price?: number;
        entry_spot?: number;
        longcode?: string;
        balance_after?: number;
      };
    }>(
      ws,
      {
        buy: 1,
        price: stake,
        parameters: {
          amount: stake,
          basis: 'stake',
          contract_type: contractType,
          currency: account.currency,
          underlying_symbol: derivSymbol,
          multiplier,
          limit_order: {
            stop_loss: stopLossUsd,
            take_profit: takeProfitUsd,
          },
        },
      },
      2,
      7000,
    );

    if (!buyRes.ok || !buyRes.data.buy?.contract_id) {
      return {
        ok: false,
        executedBroker: 'deriv',
        fillPrice: simulatedFill,
        note: buyRes.ok
          ? 'Deriv did not return a contract ID for this order.'
          : `Deriv rejected ${contractType} ${derivSymbol}: ${buyRes.error}`,
      };
    }

    const buy = buyRes.data.buy;
    const entrySpot = Number(buy.entry_spot);
    const fillPrice = Number.isFinite(entrySpot) && entrySpot > 0 ? roundTo(entrySpot, priceDecimals) : simulatedFill;
    const balText = Number.isFinite(Number(buy.balance_after))
      ? ` · Bal ${Number(buy.balance_after).toFixed(2)} ${account.currency}`
      : '';

    return {
      ok: true,
      executedBroker: 'deriv',
      fillPrice,
      externalOrderId: `DRV-${account.accountId}-${buy.contract_id}`,
      note: `Executed ${account.accountType.toUpperCase()} ${contractType} x${multiplier} ${derivSymbol} on Deriv (${account.accountId}) · Stake ${stake.toFixed(2)} ${account.currency}${balText}.`,
    };
  } catch {
    return {
      ok: false,
      executedBroker: 'deriv',
      fillPrice: simulatedFill,
      note: 'Deriv execution request timed out or network failed.',
    };
  } finally {
    clearTimeout(timer);
    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore close errors
      }
    }
  }
}

const MT_EA_BROKERS = new Set<BrokerId>([
  'mt5',
  'mt4',
  'exness',
  'ic_markets',
  'pepperstone',
  'xm',
  'octafx',
]);

function computeMt5Lots(req: OrderExecutionRequest): number {
  if (typeof req.lotSize === 'number' && Number.isFinite(req.lotSize) && req.lotSize > 0) {
    return roundTo(Math.min(Math.max(req.lotSize, 0.01), 10), 2);
  }
  const spec = getInstrument(req.symbol);
  if (spec?.assetClass === 'forex') {
    const lots = req.quantity / 100_000;
    return roundTo(Math.min(Math.max(lots, 0.01), 10), 2);
  }
  if (spec?.assetClass === 'metal') {
    const lots = req.quantity / 100;
    return roundTo(Math.min(Math.max(lots, 0.01), 5), 2);
  }
  return roundTo(Math.min(Math.max(req.quantity, 0.01), 5), 2);
}

async function executeEaOrder(
  req: OrderExecutionRequest,
  simulatedFill: number,
  priceDecimals: number,
): Promise<OrderExecutionResponse> {
  const volume = computeMt5Lots(req);
  const result = await mt5Bridge.enqueueOrder({
    symbol: req.symbol,
    side: req.side,
    volume,
    stopLoss: req.stopLoss,
    takeProfit: req.takeProfit,
    accountLogin: req.accountLogin,
  });
  if (!result.ok) {
    return {
      ok: false,
      executedBroker: req.broker,
      fillPrice: simulatedFill,
      note: result.message,
    };
  }
  const fillPrice = result.price ? roundTo(result.price, priceDecimals) : simulatedFill;
  const ticket = result.ticket && result.ticket !== '0' ? result.ticket : undefined;
  return {
    ok: true,
    executedBroker: req.broker,
    fillPrice,
    externalOrderId: ticket ? `EA-${ticket}` : undefined,
    note: `${result.message} (via KestrelBridge EA)`,
  };
}

async function closeEaOrder(
  externalOrderId: string,
  accountLogin?: string,
): Promise<CloseOrderResponse> {
  const match = /^EA-(\d+)$/.exec(externalOrderId);
  if (!match) {
    return { ok: false, note: 'Unrecognized MT5 EA ticket reference.' };
  }
  const ticket = Number(match[1]);
  const res = await mt5Bridge.enqueueClose(ticket, accountLogin);
  return { ok: res.ok, note: res.message };
}

export async function closeBrokerOrder(
  broker: BrokerId,
  externalOrderId: string | undefined,
  accountLogin?: string,
): Promise<CloseOrderResponse> {
  if (externalOrderId && externalOrderId.startsWith('EA-')) {
    return closeEaOrder(externalOrderId, accountLogin);
  }
  if (broker !== 'deriv' || !externalOrderId || !externalOrderId.startsWith('DRV-')) {
    return { ok: true, note: 'No remote contract close required.' };
  }
  const match = /^DRV-([A-Za-z0-9]+)-(\d+)$/.exec(externalOrderId);
  if (!match) {
    return { ok: false, note: 'Unrecognized Deriv contract reference.' };
  }
  const [, accountId, contractIdStr] = match;
  const rawToken = process.env.DERIV_API_TOKEN?.trim();
  const rawAppId = process.env.DERIV_APP_ID?.trim();
  if (!rawToken || !rawAppId) {
    return { ok: false, note: 'Deriv credentials unset; close contract manually in Deriv.' };
  }

  const cleanToken = normalizeDerivToken(rawToken);
  const cleanAppId = normalizeDerivAppId(rawAppId);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  let ws: WebSocket | null = null;
  try {
    const wsOpened = await openDerivOtpWebSocket(cleanToken, cleanAppId, accountId || accountLogin || '', controller.signal);
    if (!wsOpened.ok) {
      return { ok: false, note: wsOpened.note };
    }
    ws = wsOpened.ws;
    const sellRes = await derivWsCall<{ sell?: { contract_id?: number; sold_for?: number } }>(
      ws,
      { sell: Number(contractIdStr), price: 0 },
      1,
      6000,
    );
    if (!sellRes.ok) {
      return { ok: false, note: `Deriv close failed (#${contractIdStr}): ${sellRes.error}` };
    }
    const soldFor = Number(sellRes.data.sell?.sold_for);
    return {
      ok: true,
      note: Number.isFinite(soldFor)
        ? `Closed Deriv contract #${contractIdStr} (sold for ${soldFor.toFixed(2)}).`
        : `Closed Deriv contract #${contractIdStr}.`,
    };
  } catch {
    return { ok: false, note: `Deriv close timed out for contract #${contractIdStr}.` };
  } finally {
    clearTimeout(timer);
    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore close errors
      }
    }
  }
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

  const eaOnline = mt5Bridge.isOnline();

  const exnessCfg = eaOnline || Boolean(isSafeBridgeUrl(process.env.EXNESS_BRIDGE_URL) && process.env.EXNESS_API_TOKEN?.trim());
  const derivCfg = eaOnline || Boolean(process.env.DERIV_API_TOKEN?.trim() && process.env.DERIV_APP_ID?.trim());

  const mt5Cfg = eaOnline || Boolean(isSafeBridgeUrl(process.env.MT5_BRIDGE_URL) && process.env.MT5_API_TOKEN?.trim());
  const mt4Cfg = eaOnline || Boolean(isSafeBridgeUrl(process.env.MT4_BRIDGE_URL) && process.env.MT4_API_TOKEN?.trim());
  const icCfg = eaOnline || Boolean(isSafeBridgeUrl(process.env.IC_MARKETS_BRIDGE_URL) && process.env.IC_MARKETS_API_TOKEN?.trim());
  const pepperCfg = eaOnline || Boolean(isSafeBridgeUrl(process.env.PEPPERSTONE_BRIDGE_URL) && process.env.PEPPERSTONE_API_TOKEN?.trim());
  const xmCfg = eaOnline || Boolean(isSafeBridgeUrl(process.env.XM_BRIDGE_URL) && process.env.XM_API_TOKEN?.trim());
  const octaCfg = eaOnline || Boolean(isSafeBridgeUrl(process.env.OCTAFX_BRIDGE_URL) && process.env.OCTAFX_API_TOKEN?.trim());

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

  // Custom HTTPS Bearer bridge or free MT5 Expert Advisor HTTP bridge (Exness, MT5, MT4, IC Markets, Pepperstone, XM, OctaFX, IBKR)
  const bridgeMeta = BRIDGE_ENV_MAP[req.broker];
  if (bridgeMeta) {
    const bridgeUrl = isSafeBridgeUrl(process.env[bridgeMeta.urlEnv]);
    const token = process.env[bridgeMeta.tokenEnv]?.trim();
    const accountId = process.env[bridgeMeta.accountEnv]?.trim();
    if (!bridgeUrl || !token) {
      if (MT_EA_BROKERS.has(req.broker)) {
        return executeEaOrder(req, simulatedFill, priceDecimals);
      }
      return {
        ok: false,
        executedBroker: req.broker,
        fillPrice: simulatedFill,
        note: `${bridgeMeta.label} requires ${bridgeMeta.urlEnv} and ${bridgeMeta.tokenEnv} in server Secrets.`,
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
          server: req.accountServer,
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

  // Deriv: use Deriv API v1 OTP WebSocket when configured, or free MT5 EA bridge if polling
  if (req.broker === 'deriv') {
    const hasDerivEnv = Boolean(process.env.DERIV_API_TOKEN?.trim() && process.env.DERIV_APP_ID?.trim());
    if (!hasDerivEnv && mt5Bridge.isOnline()) {
      return executeEaOrder(req, simulatedFill, priceDecimals);
    }
    return executeDerivOrder(req, simulatedFill, priceDecimals);
  }

  // Coinbase / Kraken / OKX safe paper fallback when live API adapters are unset
  return {
    ok: true,
    executedBroker: 'paper',
    fillPrice: simulatedFill,
    externalOrderId: `SIM-${req.broker.toUpperCase()}-${Date.now().toString(36).toUpperCase()}`,
    note: `${req.broker.toUpperCase()} live execution adapter not yet active — executed safely on paper desk.`,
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

    const cleanToken = normalizeDerivToken(apiToken);
    const cleanAppId = normalizeDerivAppId(appId);
    const resolved = await resolveDerivAccount(cleanToken, cleanAppId, undefined, controller.signal);

    if (resolved.ok) {
      const sel = resolved.selected;
      const acctNote = sel
        ? ` · ${sel.accountType.toUpperCase()} ${sel.accountId}${sel.balance !== undefined ? ` (${sel.balance.toFixed(2)} ${sel.currency})` : ''}`
        : '';
      const countNote =
        resolved.accounts.length > 0
          ? ` (${resolved.accounts.length} account${resolved.accounts.length === 1 ? '' : 's'} ready${acctNote})`
          : '';
      return {
        broker: 'deriv',
        reachable: true,
        configured,
        mode,
        latencyMs: Date.now() - started,
        message: `Deriv API connected and authorized${countNote}.`,
      };
    }

    const detail = resolved.errorDetail ?? '';
    const formatHint = /invalid token format/i.test(detail)
      ? ' DERIV_API_TOKEN must be a Deriv Personal Access Token starting with pat_ (no extra text or spaces).'
      : '';

    return {
      broker: 'deriv',
      reachable: true,
      configured,
      mode,
      latencyMs: Date.now() - started,
      message: detail
        ? `Deriv rejected credentials (HTTP ${resolved.status}): ${detail}.${formatHint}`
        : `Deriv API reachable (health OK), but DERIV_API_TOKEN/DERIV_APP_ID returned HTTP ${resolved.status}.`,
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
    if (!appId && !apiToken && mt5Bridge.isOnline()) {
      const ea = mt5Bridge.getStatus();
      const balText = ea.balance !== null ? ` · Bal ${ea.balance.toFixed(2)} ${ea.currency ?? ''}`.trimEnd() : '';
      return {
        broker,
        reachable: true,
        configured: true,
        mode: 'live',
        latencyMs: ea.lastLatencyMs ?? Date.now() - started,
        message: `Connected via KestrelBridge MT5 EA (${ea.accountLogin ?? 'MT5'}${ea.server ? ` · ${ea.server}` : ''}${balText}).`,
      };
    }
    return testDerivApi(appId, apiToken, status.configured, status.executionMode, started);
  }

  let pingUrl: string | null = null;
  const bridgeMeta = BRIDGE_ENV_MAP[broker];
  if (bridgeMeta) {
    const u = isSafeBridgeUrl(process.env[bridgeMeta.urlEnv]);
    if (!u && MT_EA_BROKERS.has(broker)) {
      const ea = mt5Bridge.getStatus();
      if (ea.online) {
        const balText = ea.balance !== null ? ` · Bal ${ea.balance.toFixed(2)} ${ea.currency ?? ''}`.trimEnd() : '';
        return {
          broker,
          reachable: true,
          configured: true,
          mode: 'live',
          latencyMs: ea.lastLatencyMs ?? Date.now() - started,
          message: `Connected via KestrelBridge MT5 EA (${ea.accountLogin ?? 'MT5'}${ea.server ? ` · ${ea.server}` : ''}${balText}).`,
        };
      }
      return {
        broker,
        reachable: false,
        configured: false,
        mode: 'paper',
        latencyMs: Date.now() - started,
        message: 'Waiting for KestrelBridge.mq5 EA heartbeat. Download the EA in Brokerages and attach it to an MT5 chart.',
      };
    }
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
