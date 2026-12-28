import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { createServer as createViteServer } from 'vite';
import { authManager } from './server/auth.ts';
import { brokerAccountVault } from './server/accounts.ts';
import { botEngine } from './server/engine.ts';
import { getMarketCandles } from './server/market.ts';
import { testBrokerConnectivity } from './server/brokers.ts';
import { buildMql5ExpertSource, mt5Bridge } from './server/mt5Bridge.ts';
import { runBacktest } from './shared/strategies.ts';
import {
  DEFAULT_STRATEGY_PARAMS,
  INSTRUMENTS,
  type BrokerId,
  type StrategyId,
  type Timeframe,
} from './shared/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const validSymbols = new Set(INSTRUMENTS.map((i) => i.symbol));
const strategySchema = z.enum([
  'ema_vwap_scalp',
  'ema_adx_trend',
  'rsi_bollinger_mr',
  'donchian_breakout',
  'vwap_macd_reclaim',
  'dual_side_hedge',
  'scalp_hedge',
]);
const brokerSchema = z.enum([
  'paper',
  'binance',
  'bybit',
  'coinbase',
  'kraken',
  'okx',
  'exness',
  'deriv',
  'mt5',
  'mt4',
  'ic_markets',
  'pepperstone',
  'xm',
  'octafx',
  'oanda',
  'interactive_brokers',
]);
const timeframeSchema = z.enum(['1m', '5m', '15m', '1h', '4h']);
const symbolSchema = z.string().refine((s) => validSymbols.has(s), {
  message: 'Unsupported trading symbol.',
});

const riskPatchSchema = z.object({
  riskPerTradePct: z.number().min(0.1).max(10).optional(),
  rewardToRisk: z.number().min(0.5).max(10).optional(),
  maxDailyLossPct: z.number().min(0.5).max(25).optional(),
  maxDrawdownPct: z.number().min(1).max(50).optional(),
  maxOpenPositions: z.number().int().min(1).max(20).optional(),
  maxAssetExposurePct: z.number().min(5).max(100).optional(),
  atrStopMultiplier: z.number().min(0.5).max(6).optional(),
  trailingStopEnabled: z.boolean().optional(),
  moveToBreakevenAt1R: z.boolean().optional(),
  slippageBps: z.number().min(0).max(100).optional(),
  commissionPct: z.number().min(0).max(1).optional(),
  fixedLotSize: z.number().min(0.01).max(10).optional(),
  scalpFastExitEnabled: z.boolean().optional(),
  scalpTargetUsd: z.number().min(0.1).max(500).optional(),
});

const strategyUpdateSchema = z.object({
  activeStrategy: strategySchema.optional(),
  timeframe: timeframeSchema.optional(),
  watchlist: z.array(symbolSchema).min(1).max(8).optional(),
  params: z
    .object({
      ema_vwap_scalp: z
        .object({
          fastEma: z.number().int().min(3).max(20).optional(),
          slowEma: z.number().int().min(8).max(40).optional(),
          rsiPeriod: z.number().int().min(4).max(20).optional(),
          vwapLookback: z.number().int().min(8).max(48).optional(),
          minPullbackVolume: z.number().min(0.4).max(3).optional(),
        })
        .optional(),
      ema_adx_trend: z
        .object({
          fastEma: z.number().int().min(3).max(50).optional(),
          slowEma: z.number().int().min(8).max(100).optional(),
          trendEma: z.number().int().min(20).max(200).optional(),
          adxThreshold: z.number().min(10).max(50).optional(),
          adxPeriod: z.number().int().min(5).max(40).optional(),
        })
        .optional(),
      rsi_bollinger_mr: z
        .object({
          rsiPeriod: z.number().int().min(5).max(30).optional(),
          rsiOversold: z.number().min(10).max(45).optional(),
          rsiOverbought: z.number().min(55).max(90).optional(),
          bbPeriod: z.number().int().min(10).max(50).optional(),
          bbStdDev: z.number().min(1).max(3.5).optional(),
        })
        .optional(),
      donchian_breakout: z
        .object({
          channelPeriod: z.number().int().min(8).max(60).optional(),
          volumeMultiplier: z.number().min(0.5).max(4).optional(),
          exitPeriod: z.number().int().min(4).max(40).optional(),
        })
        .optional(),
      vwap_macd_reclaim: z
        .object({
          macdFast: z.number().int().min(5).max(24).optional(),
          macdSlow: z.number().int().min(15).max(50).optional(),
          macdSignal: z.number().int().min(4).max(20).optional(),
          vwapLookback: z.number().int().min(10).max(60).optional(),
        })
        .optional(),
      dual_side_hedge: z
        .object({
          autoOpenBoth: z.boolean().optional(),
          hedgeTriggerAtr: z.number().min(0.2).max(4).optional(),
          hedgeLotRatio: z.number().min(0.2).max(2).optional(),
          stopLossAtr: z.number().min(0.5).max(6).optional(),
          takeProfitAtr: z.number().min(0.5).max(6).optional(),
        })
        .optional(),
      scalp_hedge: z
        .object({
          fastEma: z.number().int().min(3).max(20).optional(),
          slowEma: z.number().int().min(8).max(40).optional(),
          zoneAtr: z.number().min(0.3).max(3.5).optional(),
          recoveryMultiplier: z.number().min(1.0).max(2.0).optional(),
          basketTargetPct: z.number().min(0.1).max(5).optional(),
          maxLayers: z.number().int().min(2).max(6).optional(),
        })
        .optional(),
    })
    .optional(),
});

const manualOrderSchema = z.object({
  symbol: symbolSchema,
  side: z.enum(['LONG', 'SHORT']),
  quantity: z.number().positive().max(1_000_000).optional(),
  riskPct: z.number().min(0.1).max(10).optional(),
  stopLoss: z.number().positive().max(100_000_000).optional(),
  takeProfit: z.number().positive().max(100_000_000).optional(),
});

const backtestSchema = z.object({
  symbol: symbolSchema,
  strategyId: strategySchema,
  timeframe: timeframeSchema,
  initialCapital: z.number().min(500).max(10_000_000),
  bars: z.number().int().min(120).max(500),
});

const SESSION_COOKIE_NAME = 'kestrel_session';
const SESSION_COOKIE_MAX_AGE_SEC = 7 * 24 * 60 * 60;

function isSecureRequest(req: Request): boolean {
  const fwdProto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim().toLowerCase();
  if (fwdProto === 'https') return true;
  if (req.secure) return true;
  const host = String(req.headers['x-forwarded-host'] ?? req.get('host') ?? '').toLowerCase();
  return !host.startsWith('localhost') && !host.startsWith('127.0.0.1');
}

function getRequestHost(req: Request): string {
  return String(req.headers['x-forwarded-host'] ?? req.get('host') ?? 'localhost:3000').split(',')[0].trim();
}

function readCookieValue(req: Request, name: string): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const secure = isSecureRequest(req);
  const attrs = secure
    ? `Path=/; HttpOnly; Max-Age=${SESSION_COOKIE_MAX_AGE_SEC}; SameSite=None; Secure; Partitioned`
    : `Path=/; HttpOnly; Max-Age=${SESSION_COOKIE_MAX_AGE_SEC}; SameSite=Lax`;
  res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; ${attrs}`);
}

function clearSessionCookie(req: Request, res: Response): void {
  const secure = isSecureRequest(req);
  const attrs = secure
    ? 'Path=/; HttpOnly; Max-Age=0; SameSite=None; Secure; Partitioned'
    : 'Path=/; HttpOnly; Max-Age=0; SameSite=Lax';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=; ${attrs}`);
}

function extractSessionFromReq(req: Request): { session: ReturnType<typeof authManager.verifyBearerToken>; viaCookie: boolean; rawToken: string | null } {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const rawToken = authHeader.slice(7).trim();
    return { session: authManager.verifyRawToken(rawToken), viaCookie: false, rawToken };
  }
  const cookieToken = readCookieValue(req, SESSION_COOKIE_NAME);
  if (cookieToken) {
    return { session: authManager.verifyRawToken(cookieToken), viaCookie: true, rawToken: cookieToken };
  }
  return { session: null, viaCookie: false, rawToken: null };
}

function passesCookieCsrfCheck(req: Request): boolean {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return true;
  if (req.headers['x-requested-with'] === 'KestrelDesk') return true;
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const expectedHost = getRequestHost(req).toLowerCase();
    return originHost === expectedHost;
  } catch {
    return false;
  }
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const { session, viaCookie } = extractSessionFromReq(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required. Please log in.' });
    return;
  }
  if (viaCookie && !passesCookieCsrfCheck(req)) {
    res.status(403).json({ error: 'Cross-origin request blocked.' });
    return;
  }
  (req as Request & { authSession?: typeof session }).authSession = session;
  next();
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const { session, viaCookie } = extractSessionFromReq(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (viaCookie && !passesCookieCsrfCheck(req)) {
    res.status(403).json({ error: 'Cross-origin request blocked.' });
    return;
  }
  if (session.role !== 'admin') {
    res.status(403).json({ error: 'Administrator access required.' });
    return;
  }
  (req as Request & { authSession?: typeof session }).authSession = session;
  next();
}

function getReqSession(req: Request) {
  return (req as Request & { authSession?: ReturnType<typeof authManager.verifyBearerToken> }).authSession ?? null;
}

function buildUserState(userId: string) {
  const base = botEngine.getState();
  const accounts = brokerAccountVault.listAccounts(userId);
  const active = accounts.find((a) => a.isActive) ?? null;
  return {
    ...base,
    activeTradingAccount: active,
    linkedAccountsCount: accounts.length,
  };
}

const linkAccountSchema = z.object({
  broker: brokerSchema.refine((b) => b !== 'paper', {
    message: 'Select a brokerage platform (e.g. Exness, Deriv, MT5, Binance).',
  }),
  login: z.string().trim().min(3, 'Enter your trading account login.').max(80),
  server: z.string().trim().max(80).optional(),
  password: z.string().max(128).optional(),
});

const reconnectAccountSchema = z.object({
  password: z.string().min(4, 'Enter your trading account password.').max(128),
});

const app = express();
app.use(express.json({ limit: '128kb' }));
app.disable('x-powered-by');

// ------------------------------------------------------------------
// Public Authentication & Device Check Routes (No Signup!)
// ------------------------------------------------------------------
app.get('/api/auth/status', (req, res) => {
  const deviceId = String(req.query.deviceId ?? '');
  res.json({
    ...authManager.getAuthBootstrapStatus(),
    deviceLock: authManager.checkDeviceLock(deviceId),
  });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  const session = getReqSession(req);
  res.json({ user: session ? authManager.toSessionUser(session) : null });
});

app.post('/api/auth/logout', (req, res) => {
  const { rawToken } = extractSessionFromReq(req);
  authManager.logoutRawToken(rawToken);
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

// Admin bootstrap claim (only enabled when ADMIN_PASSCODE env is unset & no admin claimed)
app.post('/api/auth/admin/claim', (req, res) => {
  const parsed = z.object({ password: z.string().min(8).max(128) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Password must be at least 8 characters.' });
    return;
  }
  const result = authManager.claimAdminPassword(parsed.data.password);
  if (!result.ok || !result.token) {
    res.status(409).json({ error: result.error });
    return;
  }
  setSessionCookie(req, res, result.token);
  res.json({ token: result.token, user: result.user });
});

app.post('/api/auth/admin/login', (req, res) => {
  const parsed = z.object({ passcode: z.string().min(1).max(128) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Passcode is required.' });
    return;
  }
  const result = authManager.loginAdminWithPasscode(parsed.data.passcode);
  if (!result.ok || !result.token) {
    res.status(401).json({ error: result.error });
    return;
  }
  setSessionCookie(req, res, result.token);
  res.json({ token: result.token, user: result.user });
});

app.post('/api/auth/admin/google', async (req, res) => {
  const parsed = z.object({ idToken: z.string().min(20).max(4096) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid Google sign-in token.' });
    return;
  }
  const result = await authManager.loginAdminWithFirebaseToken(parsed.data.idToken);
  if (!result.ok || !result.token) {
    res.status(403).json({ error: result.error });
    return;
  }
  setSessionCookie(req, res, result.token);
  res.json({ token: result.token, user: result.user });
});

// Trader Login Step 1: Credentials + Single-Device Binding check
app.post('/api/auth/login', (req, res) => {
  const parsed = z
    .object({
      traderId: z.string().min(3).max(32),
      password: z.string().min(4).max(128),
      deviceId: z.string().min(12).max(128),
      deviceLabel: z.string().max(80).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter your Trader ID and password.' });
    return;
  }
  const result = authManager.startTraderLogin(
    parsed.data.traderId,
    parsed.data.password,
    parsed.data.deviceId,
    parsed.data.deviceLabel || 'Installed Device',
  );
  if (!result.ok) {
    const status = result.error?.includes('bound') || result.error?.includes('suspended') ? 403 : 401;
    res.status(status).json({ error: result.error });
    return;
  }
  res.json(result);
});

// Trader Login Step 2: Mandatory Server-Verified Facial Recognition Gate
app.post('/api/auth/verify-face', (req, res) => {
  const parsed = z
    .object({
      challengeToken: z.string().min(20).max(128),
      descriptor: z.array(z.number().finite()).length(64),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid facial capture descriptor is required.' });
    return;
  }
  const result = authManager.completeFaceVerification(
    parsed.data.challengeToken,
    parsed.data.descriptor,
  );
  if (!result.ok || !result.token) {
    res.status(403).json({ error: result.error, similarity: result.similarity });
    return;
  }
  setSessionCookie(req, res, result.token);
  res.json({
    token: result.token,
    user: result.user,
    similarity: result.similarity,
    needsBiometricEnroll: result.needsBiometricEnroll,
  });
});

// WebAuthn Biometric Enrollment (bound to authenticated trader account + device)
app.post('/api/auth/biometric/register/options', requireAuth, (req, res) => {
  const session = getReqSession(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const rpId = getRequestHost(req).split(':')[0];
  const result = authManager.startBiometricRegistration(session, rpId);
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json(result);
});

app.post('/api/auth/biometric/register/verify', requireAuth, (req, res) => {
  const session = getReqSession(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const parsed = z
    .object({
      challenge: z.string().min(20).max(256),
      credentialId: z.string().min(10).max(1024),
      publicKeySpki: z.string().min(20).max(2048),
      clientDataJSON: z.string().min(20).max(4096),
      authenticatorData: z.string().min(20).max(2048),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid biometric registration payload.' });
    return;
  }
  const result = authManager.completeBiometricRegistration(session, parsed.data, getRequestHost(req));
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json({ ok: true, user: result.user });
});

// WebAuthn Biometric Login for returning traders on bound device
app.post('/api/auth/biometric/login/options', (req, res) => {
  const parsed = z
    .object({
      deviceId: z.string().min(12).max(128),
      traderId: z.string().max(32).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid device identifier is required.' });
    return;
  }
  const rpId = getRequestHost(req).split(':')[0];
  const result = authManager.startBiometricLogin(parsed.data.deviceId, rpId, parsed.data.traderId);
  if (!result.ok) {
    res.status(404).json({ error: result.error });
    return;
  }
  res.json(result);
});

app.post('/api/auth/biometric/login/verify', (req, res) => {
  const parsed = z
    .object({
      challenge: z.string().min(20).max(256),
      credentialId: z.string().min(10).max(1024),
      authenticatorData: z.string().min(20).max(2048),
      clientDataJSON: z.string().min(20).max(4096),
      signature: z.string().min(20).max(2048),
      deviceId: z.string().min(12).max(128),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid biometric assertion.' });
    return;
  }
  const result = authManager.completeBiometricLogin(parsed.data, getRequestHost(req));
  if (!result.ok || !result.token) {
    res.status(403).json({ error: result.error });
    return;
  }
  setSessionCookie(req, res, result.token);
  res.json({ token: result.token, user: result.user });
});

// ------------------------------------------------------------------
// Admin-Only User & Device Licensing Routes
// ------------------------------------------------------------------
app.get('/api/admin/users', requireAdmin, (_req, res) => {
  res.json({ users: authManager.listTraders() });
});

app.post('/api/admin/users', requireAdmin, (req, res) => {
  const parsed = z
    .object({
      displayName: z.string().min(2).max(60),
      email: z.string().email().max(120).optional().or(z.literal('')),
      notes: z.string().max(140).optional(),
      assignedBroker: brokerSchema.default('paper'),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a valid trader name and broker.' });
    return;
  }
  const created = authManager.createTraderAccount({
    displayName: parsed.data.displayName,
    email: parsed.data.email || undefined,
    notes: parsed.data.notes,
    assignedBroker: parsed.data.assignedBroker as BrokerId,
  });
  res.status(201).json(created);
});

app.post('/api/admin/users/:id/regenerate-password', requireAdmin, (req, res) => {
  const result = authManager.regeneratePassword(String(req.params.id ?? ''));
  if (!result.ok) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  res.json(result);
});

app.post('/api/admin/users/:id/reset-device', requireAdmin, (req, res) => {
  if (!authManager.resetDeviceBinding(String(req.params.id ?? ''))) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  res.json({ ok: true, users: authManager.listTraders() });
});

app.post('/api/admin/users/:id/reset-face', requireAdmin, (req, res) => {
  if (!authManager.resetFaceEnrollment(String(req.params.id ?? ''))) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  res.json({ ok: true, users: authManager.listTraders() });
});

app.post('/api/admin/users/:id/reset-biometric', requireAdmin, (req, res) => {
  if (!authManager.resetBiometricEnrollment(String(req.params.id ?? ''))) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  res.json({ ok: true, users: authManager.listTraders() });
});

app.post('/api/admin/users/:id/status', requireAdmin, (req, res) => {
  const parsed = z.object({ status: z.enum(['active', 'suspended']) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid status.' });
    return;
  }
  if (!authManager.setAccountStatus(String(req.params.id ?? ''), parsed.data.status)) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  res.json({ ok: true, users: authManager.listTraders() });
});

app.post('/api/admin/users/:id/revoke', requireAdmin, (req, res) => {
  const count = authManager.revokeAccountSessions(String(req.params.id ?? ''));
  res.json({ ok: true, revoked: count, users: authManager.listTraders() });
});

app.delete('/api/admin/users/:id', requireAdmin, (req, res) => {
  if (!authManager.deleteAccount(String(req.params.id ?? ''))) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  res.json({ ok: true, users: authManager.listTraders() });
});

const accountSnapshotSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_\-]{3,128}$/),
  traderId: z.string().min(4).max(32),
  displayName: z.string().min(1).max(60),
  email: z.string().max(120).optional(),
  notes: z.string().max(140).default(''),
  assignedBroker: brokerSchema.default('paper'),
  passwordSalt: z.string().min(8).max(128),
  passwordHash: z.string().min(32).max(256),
  status: z.enum(['active', 'suspended']).default('active'),
  boundDeviceId: z.string().max(128).nullable().default(null),
  boundDeviceLabel: z.string().max(80).nullable().default(null),
  boundAt: z.number().finite().nullable().default(null),
  faceDescriptor: z.array(z.number().finite()).length(64).nullable().default(null),
  faceEnrolledAt: z.number().finite().nullable().default(null),
  biometricCredential: z
    .object({
      credentialId: z.string().min(8).max(512),
      publicKeySpki: z.string().min(16).max(2048),
      signCount: z.number().int().min(0),
      deviceId: z.string().min(8).max(128),
      createdAt: z.number().finite(),
    })
    .nullable()
    .default(null),
  createdAt: z.number().finite(),
  lastActiveAt: z.number().finite().nullable().default(null),
});

app.get('/api/admin/users/backup', requireAdmin, (_req, res) => {
  res.json({
    version: 1,
    exportedAt: Date.now(),
    accounts: authManager.exportAccountsSnapshot(),
  });
});

app.post('/api/admin/users/restore', requireAdmin, (req, res) => {
  const parsed = z
    .object({
      accounts: z.array(accountSnapshotSchema).max(500),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid account backup file format.' });
    return;
  }
  const result = authManager.importAccountsSnapshot(
    parsed.data.accounts.map((a) => ({
      ...a,
      assignedBroker: a.assignedBroker as BrokerId,
    })),
  );
  res.json({
    ok: true,
    ...result,
    users: authManager.listTraders(),
  });
});

// ------------------------------------------------------------------
// User-Owned Trading Account Connections (Login & Password Only)
// ------------------------------------------------------------------
app.get('/api/accounts', requireAuth, (req, res) => {
  const session = getReqSession(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const accounts = brokerAccountVault.listAccounts(session.userId);
  res.json({
    accounts,
    activeAccount: accounts.find((a) => a.isActive) ?? null,
  });
});

app.post('/api/accounts', requireAuth, (req, res) => {
  const session = getReqSession(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const parsed = linkAccountSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstMsg = parsed.error.issues[0]?.message || 'Enter a valid broker, login, and password.';
    res.status(400).json({ error: firstMsg });
    return;
  }
  const result = brokerAccountVault.addAccount({
    userId: session.userId,
    broker: parsed.data.broker as BrokerId,
    login: parsed.data.login,
    server: parsed.data.server,
    password: parsed.data.password,
  });
  if (!result.ok || !result.account) {
    res.status(400).json({ error: result.error || 'Unable to connect trading account.' });
    return;
  }
  const ctx = brokerAccountVault.getActiveExecutionContext(session.userId);
  botEngine.setBroker(result.account.broker, ctx?.login, ctx?.server, ctx?.password);
  res.status(201).json({
    account: result.account,
    accounts: result.accounts,
    state: buildUserState(session.userId),
  });
});

app.put('/api/accounts/:id/activate', requireAuth, (req, res) => {
  const session = getReqSession(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const id = String(req.params.id ?? '');
  const result = brokerAccountVault.setActiveAccount(session.userId, id);
  if (!result.ok || !result.account) {
    res.status(404).json({ error: result.error || 'Account not found.' });
    return;
  }
  const ctx = brokerAccountVault.getActiveExecutionContext(session.userId);
  botEngine.setBroker(result.account.broker, ctx?.login, ctx?.server, ctx?.password);
  res.json({
    account: result.account,
    accounts: result.accounts,
    state: buildUserState(session.userId),
  });
});

app.post('/api/accounts/:id/reconnect', requireAuth, (req, res) => {
  const session = getReqSession(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const parsed = reconnectAccountSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter your trading account password.' });
    return;
  }
  const id = String(req.params.id ?? '');
  const result = brokerAccountVault.reconnectAccount(session.userId, id, parsed.data.password);
  if (!result.ok || !result.account) {
    res.status(404).json({ error: result.error || 'Account not found.' });
    return;
  }
  const ctx = brokerAccountVault.getActiveExecutionContext(session.userId);
  if (ctx) {
    botEngine.setBroker(ctx.broker, ctx.login, ctx.server, ctx.password);
  }
  res.json({
    account: result.account,
    accounts: result.accounts,
    state: buildUserState(session.userId),
  });
});

app.delete('/api/accounts/:id', requireAuth, (req, res) => {
  const session = getReqSession(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const id = String(req.params.id ?? '');
  const result = brokerAccountVault.removeAccount(session.userId, id);
  if (!result.ok) {
    res.status(404).json({ error: 'Trading account not found.' });
    return;
  }
  if (!result.activeAccount) {
    botEngine.setStatus('paused');
    botEngine.setBroker('paper');
  } else {
    const ctx = brokerAccountVault.getActiveExecutionContext(session.userId);
    botEngine.setBroker(result.activeAccount.broker, ctx?.login, ctx?.server, ctx?.password);
  }
  res.json({
    ok: true,
    activeAccount: result.activeAccount,
    accounts: result.accounts,
    state: buildUserState(session.userId),
  });
});

// ------------------------------------------------------------------
// Protected Trading Bot API Routes (Require Verified Login + Face Auth)
// ------------------------------------------------------------------
app.get('/api/state', requireAuth, async (req, res) => {
  const session = getReqSession(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (botEngine.getState().quotes.length === 0) {
    await botEngine.tick();
  }
  res.json(buildUserState(session.userId));
});

app.get('/api/market/candles', requireAuth, async (req, res) => {
  const symbol = String(req.query.symbol ?? 'BTCUSDT');
  const timeframe = String(req.query.timeframe ?? '15m');
  const limitRaw = Number(req.query.limit ?? 180);

  if (!validSymbols.has(symbol)) {
    res.status(400).json({ error: 'Unsupported symbol.' });
    return;
  }
  const tfParsed = timeframeSchema.safeParse(timeframe);
  if (!tfParsed.success) {
    res.status(400).json({ error: 'Unsupported timeframe.' });
    return;
  }
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.round(limitRaw), 60), 400) : 180;
  try {
    const data = await getMarketCandles(symbol, tfParsed.data as Timeframe, limit);
    res.json({ symbol, timeframe: tfParsed.data, ...data });
  } catch {
    res.status(500).json({ error: 'Failed to load market candles.' });
  }
});

app.post('/api/bot/start', requireAuth, (req, res) => {
  const session = getReqSession(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const activeAccount = brokerAccountVault.getActiveAccount(session.userId);
  if (!activeAccount) {
    res.status(403).json({
      error: 'Connect a trading account in Brokerages before starting the bot.',
      code: 'TRADING_ACCOUNT_REQUIRED',
      state: buildUserState(session.userId),
    });
    return;
  }
  const state = botEngine.getState();
  if (state.account.haltReason) {
    res.status(409).json({
      error: 'Risk circuit breaker is active. Clear the halt before resuming.',
      state: buildUserState(session.userId),
    });
    return;
  }
  const ctx = brokerAccountVault.getActiveExecutionContext(session.userId);
  botEngine.setBroker(activeAccount.broker, ctx?.login, ctx?.server, ctx?.password);
  brokerAccountVault.markUsed(session.userId, activeAccount.id);
  botEngine.setStatus('running');
  res.json(buildUserState(session.userId));
});

app.post('/api/bot/pause', requireAuth, (req, res) => {
  const session = getReqSession(req);
  botEngine.setStatus('paused');
  res.json(session ? buildUserState(session.userId) : botEngine.getState());
});

app.post('/api/bot/reset-halt', requireAuth, (req, res) => {
  const session = getReqSession(req);
  botEngine.resetHalt();
  res.json(session ? buildUserState(session.userId) : botEngine.getState());
});

app.post('/api/bot/flatten', requireAuth, (req, res) => {
  const session = getReqSession(req);
  const closedCount = botEngine.flattenAll('Emergency Flatten');
  res.json({ closedCount, state: session ? buildUserState(session.userId) : botEngine.getState() });
});

app.post('/api/orders/manual', requireAuth, async (req, res) => {
  const session = getReqSession(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const activeAccount = brokerAccountVault.getActiveAccount(session.userId);
  if (!activeAccount) {
    res.status(403).json({
      error: 'Connect a trading account in Brokerages before opening trades.',
      code: 'TRADING_ACCOUNT_REQUIRED',
      state: buildUserState(session.userId),
    });
    return;
  }
  const parsed = manualOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid manual order parameters.' });
    return;
  }
  const ctx = brokerAccountVault.getActiveExecutionContext(session.userId);
  botEngine.setBroker(activeAccount.broker, ctx?.login, ctx?.server, ctx?.password);
  brokerAccountVault.markUsed(session.userId, activeAccount.id);
  const result = await botEngine.openManualOrder(parsed.data.symbol, parsed.data.side, {
    quantity: parsed.data.quantity,
    riskPct: parsed.data.riskPct,
    stopLoss: parsed.data.stopLoss,
    takeProfit: parsed.data.takeProfit,
  });
  if (!result.ok) {
    res.status(409).json({ error: result.message, state: buildUserState(session.userId) });
    return;
  }
  res.json({ message: result.message, position: result.position, state: buildUserState(session.userId) });
});

app.post('/api/positions/:id/close', requireAuth, (req, res) => {
  const id = String(req.params.id ?? '');
  if (!/^[a-zA-Z0-9_\-]+$/.test(id)) {
    res.status(400).json({ error: 'Invalid position identifier.' });
    return;
  }
  const result = botEngine.closePositionById(id);
  if (!result.ok) {
    res.status(404).json({ error: result.message });
    return;
  }
  res.json({ message: result.message, trade: result.trade, state: botEngine.getState() });
});

app.put('/api/strategy', requireAuth, (req, res) => {
  const parsed = strategyUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid strategy configuration.' });
    return;
  }
  const current = botEngine.getState().strategyParams;
  const p = parsed.data.params;
  botEngine.updateStrategy({
    activeStrategy: parsed.data.activeStrategy as StrategyId | undefined,
    timeframe: parsed.data.timeframe as Timeframe | undefined,
    watchlist: parsed.data.watchlist,
    params: p
      ? {
          ema_vwap_scalp: { ...current.ema_vwap_scalp, ...(p.ema_vwap_scalp ?? {}) },
          ema_adx_trend: { ...current.ema_adx_trend, ...(p.ema_adx_trend ?? {}) },
          rsi_bollinger_mr: { ...current.rsi_bollinger_mr, ...(p.rsi_bollinger_mr ?? {}) },
          donchian_breakout: { ...current.donchian_breakout, ...(p.donchian_breakout ?? {}) },
          vwap_macd_reclaim: { ...current.vwap_macd_reclaim, ...(p.vwap_macd_reclaim ?? {}) },
          dual_side_hedge: { ...current.dual_side_hedge, ...(p.dual_side_hedge ?? {}) },
          scalp_hedge: { ...current.scalp_hedge, ...(p.scalp_hedge ?? {}) },
        }
      : undefined,
  });
  res.json(botEngine.getState());
});

app.put('/api/risk', requireAuth, (req, res) => {
  const parsed = riskPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid risk parameter values.' });
    return;
  }
  botEngine.updateRisk(parsed.data);
  res.json(botEngine.getState());
});

app.put('/api/brokers/mode', requireAuth, (req, res) => {
  const session = getReqSession(req);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const parsed = z.object({ broker: brokerSchema }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid broker selection.' });
    return;
  }
  const accounts = brokerAccountVault.listAccounts(session.userId);
  const matching = accounts.find((a) => a.broker === parsed.data.broker);
  if (!matching) {
    res.status(403).json({
      error: `Connect your ${parsed.data.broker.toUpperCase()} account with login and password first.`,
      code: 'TRADING_ACCOUNT_REQUIRED',
    });
    return;
  }
  brokerAccountVault.setActiveAccount(session.userId, matching.id);
  const ctx = brokerAccountVault.getActiveExecutionContext(session.userId);
  botEngine.setBroker(matching.broker, ctx?.login, ctx?.server, ctx?.password);
  res.json(buildUserState(session.userId));
});

app.post('/api/brokers/test', requireAdmin, async (req, res) => {
  const parsed = z.object({ broker: brokerSchema }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid broker identifier.' });
    return;
  }
  const result = await testBrokerConnectivity(parsed.data.broker as BrokerId);
  res.json(result);
});

app.post('/api/account/reset', requireAdmin, (req, res) => {
  const session = getReqSession(req);
  const parsed = z.object({ startingBalance: z.number().min(1000).max(10_000_000).optional() }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid starting balance.' });
    return;
  }
  botEngine.resetAccount(parsed.data.startingBalance ?? 25_000);
  res.json(session ? buildUserState(session.userId) : botEngine.getState());
});

app.post('/api/backtest', requireAuth, async (req, res) => {
  const parsed = backtestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid backtest parameters.' });
    return;
  }
  try {
    const state = botEngine.getState();
    const { candles, source } = await getMarketCandles(
      parsed.data.symbol,
      parsed.data.timeframe as Timeframe,
      parsed.data.bars,
    );
    const result = runBacktest(
      parsed.data.symbol,
      parsed.data.strategyId as StrategyId,
      parsed.data.timeframe as Timeframe,
      candles,
      source,
      parsed.data.initialCapital,
      state.risk,
      state.strategyParams ?? DEFAULT_STRATEGY_PARAMS,
    );
    res.json(result);
  } catch {
    res.status(500).json({ error: 'Backtest execution failed.' });
  }
});

// ------------------------------------------------------------------
// Free MT5 Expert Advisor (EA) HTTP Bridge Routes
// ------------------------------------------------------------------
function resolvePublicBaseUrl(req: Request): string {
  const configured = process.env.APP_URL?.trim();
  if (configured && configured !== 'MY_APP_URL' && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, '');
  }
  const rawProto = String(req.headers['x-forwarded-proto'] ?? req.protocol ?? 'http').split(',')[0].trim();
  const proto = rawProto === 'https' ? 'https' : 'http';
  const rawHost = String(req.headers['x-forwarded-host'] ?? req.get('host') ?? 'localhost:3000').split(',')[0].trim();
  const safeHost = rawHost.replace(/[^a-zA-Z0-9.:\-[\]]/g, '') || 'localhost:3000';
  return `${proto}://${safeHost}`;
}

const eaFormParser = express.urlencoded({ extended: false, limit: '32kb' });

const eaPollSchema = z.object({
  token: z.string().max(256).optional(),
  login: z.string().max(64).optional(),
  server: z.string().max(120).optional(),
  balance: z.coerce.number().finite().optional(),
  equity: z.coerce.number().finite().optional(),
  currency: z.string().max(16).optional(),
  openTickets: z.coerce.number().int().min(0).max(5000).optional(),
});

const eaAckSchema = z.object({
  token: z.string().max(256).optional(),
  id: z.string().min(4).max(64),
  ok: z.union([z.boolean(), z.string()]).transform((v) => v === true || v === '1' || v === 'true'),
  ticket: z.union([z.string(), z.number()]).optional().transform((v) => (v !== undefined ? String(v) : undefined)),
  price: z.coerce.number().finite().optional(),
  message: z.string().max(240).optional(),
});

app.get('/api/mt5-ea/status', requireAdmin, (req, res) => {
  res.json({
    ...mt5Bridge.getStatus(),
    serverUrl: resolvePublicBaseUrl(req),
    token: mt5Bridge.getToken(),
  });
});

app.post('/api/mt5-ea/rotate-token', requireAdmin, (req, res) => {
  const result = mt5Bridge.rotateToken();
  if (!result.ok) {
    res.status(409).json({ error: result.error });
    return;
  }
  res.json({
    ...mt5Bridge.getStatus(),
    serverUrl: resolvePublicBaseUrl(req),
    token: result.token,
  });
});

app.get('/api/mt5-ea/download', requireAdmin, (req, res) => {
  const baseUrl = resolvePublicBaseUrl(req);
  const source = buildMql5ExpertSource(baseUrl);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="KestrelBridge.mq5"');
  res.setHeader('Cache-Control', 'no-store');
  res.send(source);
});

app.post('/api/mt5-ea/poll', eaFormParser, (req, res) => {
  const parsed = eaPollSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).type('text/plain').send('ERR|INVALID_PAYLOAD');
    return;
  }
  if (!mt5Bridge.verifyRequestToken(req.headers.authorization, parsed.data.token)) {
    res.status(401).type('text/plain').send('ERR|UNAUTHORIZED');
    return;
  }
  mt5Bridge.recordHeartbeat({
    login: parsed.data.login,
    server: parsed.data.server,
    balance: parsed.data.balance,
    equity: parsed.data.equity,
    currency: parsed.data.currency,
    openTickets: parsed.data.openTickets,
  });
  const commands = mt5Bridge.pullPendingCommands(parsed.data.login);
  const accept = String(req.headers.accept ?? '');
  if (accept.includes('application/json') && !accept.includes('text/plain')) {
    res.json({ ok: true, commands });
    return;
  }
  res.type('text/plain').send(mt5Bridge.formatCommandsPipe(commands));
});

app.post('/api/mt5-ea/ack', eaFormParser, (req, res) => {
  const parsed = eaAckSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ ok: false, error: 'Invalid ack payload.' });
    return;
  }
  if (!mt5Bridge.verifyRequestToken(req.headers.authorization, parsed.data.token)) {
    res.status(401).json({ ok: false, error: 'Unauthorized.' });
    return;
  }
  const matched = mt5Bridge.ackCommand({
    id: parsed.data.id,
    ok: parsed.data.ok,
    ticket: parsed.data.ticket,
    price: parsed.data.price,
    message: parsed.data.message,
  });
  res.json({ ok: true, matched });
});

async function bootstrap(): Promise<void> {
  botEngine.startLoop();

  const isProd = process.env.NODE_ENV === 'production';
  const port = Number(process.env.PORT ?? 3000);

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    // Vite 8.3 still emits transport.connect(...) inside /@vite/client when middlewareMode has hmr:false.
    // Skip only the HMR socket connect so all CSS/style/module helpers keep working with zero WS errors.
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const transformed = await vite.transformRequest('/@vite/client');
        if (!transformed?.code) {
          next();
          return;
        }
        const patched = transformed.code
          .replace(
            'transport.connect(createHMRHandler(handleMessage));',
            '/* HMR WebSocket disabled */',
          )
          .replace(
            'else throw new SendBeforeConnectError("send was called before connect");',
            'else return;',
          )
          .replace(
            'else throw new SendBeforeConnectError("invoke was called before connect");',
            'else return;',
          );
        res.setHeader('Cache-Control', 'no-store');
        res.type('application/javascript').send(patched);
      } catch {
        next();
      }
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Kestrel Desk listening on http://localhost:${port}`);
  });
}

void bootstrap();
