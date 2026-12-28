import type {
  AuthSessionUser,
  BacktestRequest,
  BacktestResult,
  BotStatePayload,
  BrokerId,
  Candle,
  FeedSource,
  LinkedBrokerAccountSummary,
  ManagedTraderSummary,
  RiskConfig,
  StrategyId,
  StrategyParameters,
  Timeframe,
  TradeSide,
} from '../../shared/types.ts';

// Opaque auth token held strictly in JS memory (never localStorage / sessionStorage)
let inMemoryAuthToken: string | null = null;
let onUnauthorizedHandler: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryAuthToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryAuthToken;
}

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorizedHandler = fn;
}

async function requestJson<T>(url: string, init?: RequestInit, skipAuthRedirect = false): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'KestrelDesk',
    ...((init?.headers as Record<string, string> | undefined) ?? {}),
  };
  if (inMemoryAuthToken) {
    headers.Authorization = `Bearer ${inMemoryAuthToken}`;
  }
  const res = await fetch(url, { ...init, headers, credentials: 'include' });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (res.status === 401 && !skipAuthRedirect && onUnauthorizedHandler) {
    onUnauthorizedHandler();
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

// ------------------------------------------------------------------
// Auth, Session Restore & Biometric APIs
// ------------------------------------------------------------------
export function fetchAuthStatus(deviceId: string): Promise<{
  adminPasscodeConfigured: boolean;
  needsFirstRunAdminClaim: boolean;
  adminEmail: string;
  totalAccounts: number;
  deviceLock: {
    bound: boolean;
    traderId?: string;
    displayName?: string;
    faceEnrolled?: boolean;
    biometricEnrolled?: boolean;
  };
}> {
  const qs = new URLSearchParams({ deviceId });
  return requestJson(`/api/auth/status?${qs.toString()}`, undefined, true);
}

export function fetchCurrentSession(): Promise<{ user: AuthSessionUser | null }> {
  return requestJson('/api/auth/me', undefined, true);
}

export function claimAdminAccount(password: string): Promise<{ token: string; user: AuthSessionUser }> {
  return requestJson('/api/auth/admin/claim', { method: 'POST', body: JSON.stringify({ password }) }, true);
}

export function loginAdminPasscode(passcode: string): Promise<{ token: string; user: AuthSessionUser }> {
  return requestJson('/api/auth/admin/login', { method: 'POST', body: JSON.stringify({ passcode }) }, true);
}

export function loginAdminGoogle(idToken: string): Promise<{ token: string; user: AuthSessionUser }> {
  return requestJson('/api/auth/admin/google', { method: 'POST', body: JSON.stringify({ idToken }) }, true);
}

export function loginTraderCredentials(payload: {
  traderId: string;
  password: string;
  deviceId: string;
  deviceLabel: string;
}): Promise<{
  challengeToken: string;
  faceMode: 'enroll' | 'verify';
  displayName: string;
  biometricEnrolled?: boolean;
}> {
  return requestJson('/api/auth/login', { method: 'POST', body: JSON.stringify(payload) }, true);
}

export function verifyTraderFace(payload: {
  challengeToken: string;
  descriptor: number[];
}): Promise<{
  token: string;
  user: AuthSessionUser;
  similarity: number;
  needsBiometricEnroll?: boolean;
}> {
  return requestJson('/api/auth/verify-face', { method: 'POST', body: JSON.stringify(payload) }, true);
}

export function startBiometricRegister(): Promise<{
  challenge: string;
  rpId: string;
  userId: string;
  traderId: string;
  displayName: string;
}> {
  return requestJson('/api/auth/biometric/register/options', { method: 'POST' }, true);
}

export function completeBiometricRegister(payload: {
  challenge: string;
  credentialId: string;
  publicKeySpki: string;
  clientDataJSON: string;
  authenticatorData: string;
}): Promise<{ ok: boolean; user: AuthSessionUser }> {
  return requestJson('/api/auth/biometric/register/verify', { method: 'POST', body: JSON.stringify(payload) }, true);
}

export function startBiometricLogin(payload: {
  deviceId: string;
  traderId?: string;
}): Promise<{
  challenge: string;
  rpId: string;
  credentialId: string;
  traderId: string;
  displayName: string;
}> {
  return requestJson('/api/auth/biometric/login/options', { method: 'POST', body: JSON.stringify(payload) }, true);
}

export function completeBiometricLogin(payload: {
  challenge: string;
  credentialId: string;
  authenticatorData: string;
  clientDataJSON: string;
  signature: string;
  deviceId: string;
}): Promise<{ token: string; user: AuthSessionUser }> {
  return requestJson('/api/auth/biometric/login/verify', { method: 'POST', body: JSON.stringify(payload) }, true);
}

export function logoutSession(): Promise<{ ok: boolean }> {
  return requestJson('/api/auth/logout', { method: 'POST' }, true);
}

// ------------------------------------------------------------------
// Admin User & Device Licensing APIs
// ------------------------------------------------------------------
export function fetchManagedUsers(): Promise<{ users: ManagedTraderSummary[] }> {
  return requestJson('/api/admin/users');
}

export function createManagedUser(payload: {
  displayName: string;
  email?: string;
  notes?: string;
  assignedBroker?: BrokerId;
}): Promise<{ account: ManagedTraderSummary; generatedPassword: string }> {
  return requestJson('/api/admin/users', { method: 'POST', body: JSON.stringify(payload) });
}

export function regenerateUserPassword(id: string): Promise<{ ok: boolean; traderId: string; generatedPassword: string }> {
  return requestJson(`/api/admin/users/${encodeURIComponent(id)}/regenerate-password`, { method: 'POST' });
}

export function resetUserDevice(id: string): Promise<{ ok: boolean; users: ManagedTraderSummary[] }> {
  return requestJson(`/api/admin/users/${encodeURIComponent(id)}/reset-device`, { method: 'POST' });
}

export function resetUserFace(id: string): Promise<{ ok: boolean; users: ManagedTraderSummary[] }> {
  return requestJson(`/api/admin/users/${encodeURIComponent(id)}/reset-face`, { method: 'POST' });
}

export function resetUserBiometric(id: string): Promise<{ ok: boolean; users: ManagedTraderSummary[] }> {
  return requestJson(`/api/admin/users/${encodeURIComponent(id)}/reset-biometric`, { method: 'POST' });
}

export function setUserStatus(id: string, status: 'active' | 'suspended'): Promise<{ ok: boolean; users: ManagedTraderSummary[] }> {
  return requestJson(`/api/admin/users/${encodeURIComponent(id)}/status`, {
    method: 'POST',
    body: JSON.stringify({ status }),
  });
}

export function revokeUserSessions(id: string): Promise<{ ok: boolean; revoked: number; users: ManagedTraderSummary[] }> {
  return requestJson(`/api/admin/users/${encodeURIComponent(id)}/revoke`, { method: 'POST' });
}

export function deleteManagedUser(id: string): Promise<{ ok: boolean; users: ManagedTraderSummary[] }> {
  return requestJson(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function fetchManagedUsersBackup(): Promise<{
  version: number;
  exportedAt: number;
  accounts: import('../../shared/types.ts').ManagedAccountSnapshot[];
}> {
  return requestJson('/api/admin/users/backup');
}

export function restoreManagedUsersBackup(
  accounts: import('../../shared/types.ts').ManagedAccountSnapshot[],
): Promise<{
  ok: boolean;
  importedCount: number;
  updatedCount: number;
  totalCount: number;
  users: ManagedTraderSummary[];
}> {
  return requestJson('/api/admin/users/restore', {
    method: 'POST',
    body: JSON.stringify({ accounts }),
  });
}

// ------------------------------------------------------------------
// Protected Trading Desk APIs
// ------------------------------------------------------------------
export function fetchBotState(): Promise<BotStatePayload> {
  return requestJson<BotStatePayload>('/api/state');
}

export function fetchCandles(
  symbol: string,
  timeframe: Timeframe,
  limit = 140,
): Promise<{ symbol: string; timeframe: Timeframe; candles: Candle[]; source: FeedSource }> {
  const qs = new URLSearchParams({ symbol, timeframe, limit: String(limit) });
  return requestJson(`/api/market/candles?${qs.toString()}`);
}

export function startBot(): Promise<BotStatePayload> {
  return requestJson<BotStatePayload>('/api/bot/start', { method: 'POST' });
}

export function pauseBot(): Promise<BotStatePayload> {
  return requestJson<BotStatePayload>('/api/bot/pause', { method: 'POST' });
}

export function resetRiskHalt(): Promise<BotStatePayload> {
  return requestJson<BotStatePayload>('/api/bot/reset-halt', { method: 'POST' });
}

export function flattenAllPositions(): Promise<{ closedCount: number; state: BotStatePayload }> {
  return requestJson('/api/bot/flatten', { method: 'POST' });
}

export function placeManualOrder(
  symbol: string,
  side: TradeSide,
  options?: { quantity?: number; riskPct?: number; stopLoss?: number; takeProfit?: number },
): Promise<{ message: string; state: BotStatePayload }> {
  return requestJson('/api/orders/manual', {
    method: 'POST',
    body: JSON.stringify({ symbol, side, ...(options ?? {}) }),
  });
}

export function closePosition(id: string): Promise<{ message: string; state: BotStatePayload }> {
  return requestJson(`/api/positions/${encodeURIComponent(id)}/close`, { method: 'POST' });
}

export function updateStrategyConfig(payload: {
  activeStrategy?: StrategyId;
  timeframe?: Timeframe;
  watchlist?: string[];
  params?: Partial<{ [K in StrategyId]: Partial<StrategyParameters[K]> }>;
}): Promise<BotStatePayload> {
  return requestJson<BotStatePayload>('/api/strategy', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function updateRiskConfig(patch: Partial<RiskConfig>): Promise<BotStatePayload> {
  return requestJson<BotStatePayload>('/api/risk', {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

export function setActiveBroker(broker: BrokerId): Promise<BotStatePayload> {
  return requestJson<BotStatePayload>('/api/brokers/mode', {
    method: 'PUT',
    body: JSON.stringify({ broker }),
  });
}

export function testBrokerConnection(broker: BrokerId): Promise<{
  broker: BrokerId;
  reachable: boolean;
  configured: boolean;
  mode: 'paper' | 'testnet' | 'live';
  latencyMs: number;
  message: string;
}> {
  return requestJson('/api/brokers/test', {
    method: 'POST',
    body: JSON.stringify({ broker }),
  });
}

export function resetPaperAccount(startingBalance = 25000): Promise<BotStatePayload> {
  return requestJson<BotStatePayload>('/api/account/reset', {
    method: 'POST',
    body: JSON.stringify({ startingBalance }),
  });
}

export function executeBacktest(req: Omit<BacktestRequest, 'risk'>): Promise<BacktestResult> {
  return requestJson<BacktestResult>('/api/backtest', {
    method: 'POST',
    body: JSON.stringify(req),
  });
}

// ------------------------------------------------------------------
// User-Owned Trading Account Connections (Login & Password Only)
// ------------------------------------------------------------------
export function fetchLinkedAccounts(): Promise<{
  accounts: LinkedBrokerAccountSummary[];
  activeAccount: LinkedBrokerAccountSummary | null;
}> {
  return requestJson('/api/accounts');
}

export function addLinkedAccount(payload: {
  broker: BrokerId;
  login: string;
  server?: string;
  password?: string;
}): Promise<{
  account: LinkedBrokerAccountSummary;
  accounts: LinkedBrokerAccountSummary[];
  state: BotStatePayload;
}> {
  return requestJson('/api/accounts', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function activateLinkedAccount(id: string): Promise<{
  account: LinkedBrokerAccountSummary;
  accounts: LinkedBrokerAccountSummary[];
  state: BotStatePayload;
}> {
  return requestJson(`/api/accounts/${encodeURIComponent(id)}/activate`, {
    method: 'PUT',
  });
}

export function reconnectLinkedAccount(
  id: string,
  password: string,
): Promise<{
  account: LinkedBrokerAccountSummary;
  accounts: LinkedBrokerAccountSummary[];
  state: BotStatePayload;
}> {
  return requestJson(`/api/accounts/${encodeURIComponent(id)}/reconnect`, {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export function removeLinkedAccount(id: string): Promise<{
  ok: boolean;
  activeAccount: LinkedBrokerAccountSummary | null;
  accounts: LinkedBrokerAccountSummary[];
  state: BotStatePayload;
}> {
  return requestJson(`/api/accounts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// ------------------------------------------------------------------
// Free MT5 Expert Advisor (EA) HTTP Bridge APIs
// ------------------------------------------------------------------
export interface Mt5EaBridgeStatus {
  online: boolean;
  lastSeenAt: number | null;
  accountLogin: string | null;
  server: string | null;
  balance: number | null;
  equity: number | null;
  currency: string | null;
  openTickets: number;
  pendingCommands: number;
  pollCount: number;
  lastLatencyMs: number | null;
  envManaged: boolean;
  serverUrl: string;
  token: string;
}

export function fetchMt5EaStatus(): Promise<Mt5EaBridgeStatus> {
  return requestJson<Mt5EaBridgeStatus>('/api/mt5-ea/status');
}

export function rotateMt5EaToken(): Promise<Mt5EaBridgeStatus> {
  return requestJson<Mt5EaBridgeStatus>('/api/mt5-ea/rotate-token', { method: 'POST' });
}

export async function downloadMt5EaScript(): Promise<void> {
  const headers: Record<string, string> = { 'X-Requested-With': 'KestrelDesk' };
  if (inMemoryAuthToken) {
    headers.Authorization = `Bearer ${inMemoryAuthToken}`;
  }
  const res = await fetch('/api/mt5-ea/download', { headers, credentials: 'include' });
  if (!res.ok) {
    throw new Error(`Download failed (${res.status})`);
  }
  const text = await res.text();
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'KestrelBridge.mq5';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}


