import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AuthSessionUser, BrokerId, ManagedTraderSummary, UserRole } from '../shared/types.ts';

interface StoredAccount {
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
  createdAt: number;
  lastActiveAt: number | null;
}

interface AuthStoreData {
  adminHash: { salt: string; hash: string } | null;
  accounts: StoredAccount[];
}

interface ActiveSession {
  token: string;
  userId: string;
  traderId: string;
  displayName: string;
  role: UserRole;
  assignedBroker: BrokerId;
  deviceId: string | null;
  deviceLabel: string | null;
  faceEnrolled: boolean;
  createdAt: number;
  lastActiveAt: number;
  expiresAt: number;
}

interface FaceChallenge {
  challengeToken: string;
  accountId: string;
  deviceId: string;
  deviceLabel: string;
  mode: 'enroll' | 'verify';
  expiresAt: number;
}

const STORE_DIR = path.resolve(process.cwd(), 'server-data');
const STORE_PATH = path.join(STORE_DIR, 'auth-store.json');
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const ONLINE_WINDOW_MS = 90 * 1000;
const FACE_MATCH_THRESHOLD = 0.84;

function hashPassword(password: string, saltHex?: string): { salt: string; hash: string } {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash: derived };
}

function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function timingSafeEqualString(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function generateTraderId(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[bytes[i] % chars.length];
  }
  return `KD-${code}`;
}

function generateStrongPassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(14);
  let out = '';
  for (let i = 0; i < 14; i++) {
    if (i === 4 || i === 9) out += '-';
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export function normalizeFaceVector(raw: number[]): number[] | null {
  if (!Array.isArray(raw) || raw.length !== 64) return null;
  if (raw.some((n) => typeof n !== 'number' || !Number.isFinite(n))) return null;
  const mean = raw.reduce((s, v) => s + v, 0) / raw.length;
  const centered = raw.map((v) => v - mean);
  const norm = Math.sqrt(centered.reduce((s, v) => s + v * v, 0));
  if (norm < 0.08) {
    // Reject flat/black/covered camera frames
    return null;
  }
  return centered.map((v) => v / norm);
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) return -1;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : -1;
}

class AuthManager {
  private store: AuthStoreData = { adminHash: null, accounts: [] };
  private sessions = new Map<string, ActiveSession>();
  private challenges = new Map<string, FaceChallenge>();
  private adminEmail = (process.env.ADMIN_EMAIL || 'tapodee93@gmail.com').trim().toLowerCase();

  constructor() {
    this.loadStore();
  }

  private loadStore(): void {
    try {
      if (fs.existsSync(STORE_PATH)) {
        const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) as AuthStoreData;
        if (raw && Array.isArray(raw.accounts)) {
          this.store = {
            adminHash: raw.adminHash ?? null,
            accounts: raw.accounts,
          };
        }
      }
    } catch {
      this.store = { adminHash: null, accounts: [] };
    }
  }

  private saveStore(): void {
    try {
      fs.mkdirSync(STORE_DIR, { recursive: true });
      fs.writeFileSync(STORE_PATH, JSON.stringify(this.store, null, 2), { mode: 0o600 });
    } catch {
      // Non-fatal in read-only runtimes; in-memory state stays active
    }
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [k, s] of this.sessions.entries()) {
      if (s.expiresAt <= now) this.sessions.delete(k);
    }
    for (const [k, c] of this.challenges.entries()) {
      if (c.expiresAt <= now) this.challenges.delete(k);
    }
  }

  private getFirebaseApiKey(): string | null {
    try {
      const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
      if (!fs.existsSync(cfgPath)) return null;
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { apiKey?: string };
      return cfg.apiKey?.trim() || null;
    } catch {
      return null;
    }
  }

  public getAuthBootstrapStatus(): {
    adminPasscodeConfigured: boolean;
    needsFirstRunAdminClaim: boolean;
    adminEmail: string;
    totalAccounts: number;
  } {
    const envPasscode = Boolean(process.env.ADMIN_PASSCODE?.trim());
    return {
      adminPasscodeConfigured: envPasscode || Boolean(this.store.adminHash),
      needsFirstRunAdminClaim: !envPasscode && !this.store.adminHash,
      adminEmail: this.adminEmail,
      totalAccounts: this.store.accounts.length,
    };
  }

  public claimAdminPassword(password: string): { ok: boolean; error?: string; token?: string; user?: AuthSessionUser } {
    if (process.env.ADMIN_PASSCODE?.trim()) {
      return { ok: false, error: 'Admin passcode is already managed via server environment secret.' };
    }
    if (this.store.adminHash) {
      return { ok: false, error: 'Admin account has already been claimed. Please sign in.' };
    }
    if (password.length < 8) {
      return { ok: false, error: 'Admin password must be at least 8 characters.' };
    }
    this.store.adminHash = hashPassword(password);
    this.saveStore();
    return this.createAdminSession('Admin');
  }

  public loginAdminWithPasscode(passcode: string): { ok: boolean; error?: string; token?: string; user?: AuthSessionUser } {
    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    if (envPasscode) {
      if (!timingSafeEqualString(passcode, envPasscode)) {
        return { ok: false, error: 'Invalid admin passcode.' };
      }
      return this.createAdminSession('Admin');
    }
    if (!this.store.adminHash) {
      return { ok: false, error: 'Admin password has not been set up yet.' };
    }
    if (!verifyPassword(passcode, this.store.adminHash.salt, this.store.adminHash.hash)) {
      return { ok: false, error: 'Invalid admin passcode.' };
    }
    return this.createAdminSession('Admin');
  }

  public async loginAdminWithFirebaseToken(idToken: string): Promise<{ ok: boolean; error?: string; token?: string; user?: AuthSessionUser }> {
    const apiKey = this.getFirebaseApiKey();
    if (!apiKey) {
      return { ok: false, error: 'Firebase configuration missing on server.' };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken }),
          signal: controller.signal,
        },
      );
      if (!res.ok) {
        return { ok: false, error: 'Unable to verify Google identity token.' };
      }
      const data = (await res.json()) as {
        users?: { email?: string; emailVerified?: boolean; displayName?: string }[];
      };
      const fbUser = data.users?.[0];
      if (!fbUser?.email || !fbUser.emailVerified) {
        return { ok: false, error: 'Google account email must be verified.' };
      }
      if (fbUser.email.toLowerCase() !== this.adminEmail) {
        return { ok: false, error: 'This Google account is not authorized as administrator.' };
      }
      return this.createAdminSession(fbUser.displayName || 'Admin');
    } catch {
      return { ok: false, error: 'Identity verification service temporarily unreachable.' };
    } finally {
      clearTimeout(timer);
    }
  }

  private createAdminSession(displayName: string): { ok: true; token: string; user: AuthSessionUser } {
    this.pruneExpired();
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const session: ActiveSession = {
      token,
      userId: 'admin_root',
      traderId: 'ADMIN',
      displayName,
      role: 'admin',
      assignedBroker: 'paper',
      deviceId: null,
      deviceLabel: 'Admin Console',
      faceEnrolled: true,
      createdAt: now,
      lastActiveAt: now,
      expiresAt: now + SESSION_TTL_MS,
    };
    this.sessions.set(token, session);
    return { ok: true, token, user: this.toSessionUser(session) };
  }

  public startTraderLogin(
    traderIdRaw: string,
    password: string,
    deviceIdRaw: string,
    deviceLabelRaw: string,
  ): {
    ok: boolean;
    error?: string;
    challengeToken?: string;
    faceMode?: 'enroll' | 'verify';
    displayName?: string;
  } {
    this.pruneExpired();
    const traderId = traderIdRaw.trim().toUpperCase();
    const deviceId = deviceIdRaw.trim().slice(0, 128);
    const deviceLabel = deviceLabelRaw.trim().slice(0, 80) || 'Browser Device';

    if (!deviceId || deviceId.length < 12) {
      return { ok: false, error: 'Valid device binding identifier is required.' };
    }

    const account = this.store.accounts.find((a) => a.traderId === traderId);
    if (!account) {
      return { ok: false, error: 'Invalid Trader ID or password.' };
    }
    if (account.status !== 'active') {
      return { ok: false, error: 'This account has been suspended by the administrator.' };
    }
    if (!verifyPassword(password, account.passwordSalt, account.passwordHash)) {
      return { ok: false, error: 'Invalid Trader ID or password.' };
    }

    // Rule 1: One account can only be bound to ONE device
    if (account.boundDeviceId && account.boundDeviceId !== deviceId) {
      return {
        ok: false,
        error: 'This account is already bound to another device. Only one device per account is permitted.',
      };
    }

    // Rule 2: One device / app installation can only be bound to ONE account
    const deviceOwner = this.store.accounts.find(
      (a) => a.boundDeviceId === deviceId && a.id !== account.id,
    );
    if (deviceOwner) {
      return {
        ok: false,
        error: `This device is already bound to account ${deviceOwner.traderId}. Only one account is allowed per device.`,
      };
    }

    const challengeToken = crypto.randomBytes(24).toString('hex');
    const mode: 'enroll' | 'verify' = account.faceDescriptor ? 'verify' : 'enroll';
    this.challenges.set(challengeToken, {
      challengeToken,
      accountId: account.id,
      deviceId,
      deviceLabel,
      mode,
      expiresAt: Date.now() + CHALLENGE_TTL_MS,
    });

    return {
      ok: true,
      challengeToken,
      faceMode: mode,
      displayName: account.displayName,
    };
  }

  public completeFaceVerification(
    challengeToken: string,
    rawDescriptor: number[],
  ): {
    ok: boolean;
    error?: string;
    similarity?: number;
    token?: string;
    user?: AuthSessionUser;
  } {
    this.pruneExpired();
    const challenge = this.challenges.get(challengeToken);
    if (!challenge) {
      return { ok: false, error: 'Face verification session expired. Please sign in again.' };
    }

    const account = this.store.accounts.find((a) => a.id === challenge.accountId);
    if (!account || account.status !== 'active') {
      this.challenges.delete(challengeToken);
      return { ok: false, error: 'Account unavailable or suspended.' };
    }

    const vector = normalizeFaceVector(rawDescriptor);
    if (!vector) {
      return {
        ok: false,
        error: 'Unable to detect a clear face in the frame. Improve lighting and center your face inside the guide.',
      };
    }

    let similarity = 1.0;
    if (challenge.mode === 'enroll') {
      account.faceDescriptor = vector;
      account.faceEnrolledAt = Date.now();
    } else {
      if (!account.faceDescriptor) {
        this.challenges.delete(challengeToken);
        return { ok: false, error: 'No face template enrolled. Contact administrator.' };
      }
      similarity = cosineSimilarity(account.faceDescriptor, vector);
      if (similarity < FACE_MATCH_THRESHOLD) {
        return {
          ok: false,
          similarity: Math.round(similarity * 1000) / 1000,
          error: `Face match score (${(similarity * 100).toFixed(0)}%) is below required threshold. Look directly at the camera in even lighting.`,
        };
      }
    }

    // Bind account ↔ device atomically on successful credential + facial verification
    if (!account.boundDeviceId) {
      account.boundDeviceId = challenge.deviceId;
      account.boundDeviceLabel = challenge.deviceLabel;
      account.boundAt = Date.now();
    }
    account.lastActiveAt = Date.now();
    this.saveStore();
    this.challenges.delete(challengeToken);

    // Enforce single active session per trader account
    for (const [tok, sess] of this.sessions.entries()) {
      if (sess.userId === account.id) this.sessions.delete(tok);
    }

    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const session: ActiveSession = {
      token,
      userId: account.id,
      traderId: account.traderId,
      displayName: account.displayName,
      role: 'trader',
      assignedBroker: account.assignedBroker,
      deviceId: account.boundDeviceId,
      deviceLabel: account.boundDeviceLabel,
      faceEnrolled: true,
      createdAt: now,
      lastActiveAt: now,
      expiresAt: now + SESSION_TTL_MS,
    };
    this.sessions.set(token, session);

    return {
      ok: true,
      similarity: Math.round(similarity * 1000) / 1000,
      token,
      user: this.toSessionUser(session),
    };
  }

  public verifyBearerToken(authHeader: string | undefined): ActiveSession | null {
    this.pruneExpired();
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.slice(7).trim();
    const session = this.sessions.get(token);
    if (!session) return null;

    if (session.role === 'trader') {
      const account = this.store.accounts.find((a) => a.id === session.userId);
      if (!account || account.status !== 'active') {
        this.sessions.delete(token);
        return null;
      }
      account.lastActiveAt = Date.now();
    }
    session.lastActiveAt = Date.now();
    return session;
  }

  public logout(authHeader: string | undefined): void {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return;
    this.sessions.delete(authHeader.slice(7).trim());
  }

  public toSessionUser(s: ActiveSession): AuthSessionUser {
    return {
      id: s.userId,
      traderId: s.traderId,
      displayName: s.displayName,
      role: s.role,
      assignedBroker: s.assignedBroker,
      deviceId: s.deviceId,
      deviceLabel: s.deviceLabel,
      faceEnrolled: s.faceEnrolled,
    };
  }

  public checkDeviceLock(deviceIdRaw: string): { bound: boolean; traderId?: string } {
    if (!deviceIdRaw || deviceIdRaw.length < 12) return { bound: false };
    const found = this.store.accounts.find((a) => a.boundDeviceId === deviceIdRaw.trim());
    return found ? { bound: true, traderId: found.traderId } : { bound: false };
  }

  // ------------------------------------------------------------------
  // Admin Account Management
  // ------------------------------------------------------------------
  public listTraders(): ManagedTraderSummary[] {
    this.pruneExpired();
    const now = Date.now();
    return this.store.accounts
      .map((a) => {
        const activeSession = Array.from(this.sessions.values()).find((s) => s.userId === a.id);
        const isOnline = Boolean(activeSession && now - activeSession.lastActiveAt < ONLINE_WINDOW_MS);
        return {
          id: a.id,
          traderId: a.traderId,
          displayName: a.displayName,
          email: a.email,
          notes: a.notes,
          assignedBroker: a.assignedBroker,
          status: a.status,
          boundDeviceId: a.boundDeviceId,
          boundDeviceLabel: a.boundDeviceLabel,
          boundAt: a.boundAt,
          faceEnrolled: Boolean(a.faceDescriptor),
          isOnline,
          lastActiveAt: activeSession?.lastActiveAt ?? a.lastActiveAt,
          sessionStartedAt: activeSession?.createdAt ?? null,
          createdAt: a.createdAt,
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  public createTraderAccount(input: {
    displayName: string;
    email?: string;
    notes?: string;
    assignedBroker: BrokerId;
  }): { account: ManagedTraderSummary; generatedPassword: string } {
    let traderId = generateTraderId();
    while (this.store.accounts.some((a) => a.traderId === traderId)) {
      traderId = generateTraderId();
    }
    const generatedPassword = generateStrongPassword();
    const { salt, hash } = hashPassword(generatedPassword);
    const id = `usr_${crypto.randomUUID().slice(0, 10)}`;
    const now = Date.now();

    const record: StoredAccount = {
      id,
      traderId,
      displayName: input.displayName.trim().slice(0, 60),
      email: input.email?.trim().slice(0, 120) || undefined,
      notes: input.notes?.trim().slice(0, 140) || '',
      assignedBroker: input.assignedBroker,
      passwordSalt: salt,
      passwordHash: hash,
      status: 'active',
      boundDeviceId: null,
      boundDeviceLabel: null,
      boundAt: null,
      faceDescriptor: null,
      faceEnrolledAt: null,
      createdAt: now,
      lastActiveAt: null,
    };
    this.store.accounts.unshift(record);
    this.saveStore();

    const summary = this.listTraders().find((t) => t.id === id)!;
    return { account: summary, generatedPassword };
  }

  public regeneratePassword(accountId: string): { ok: boolean; traderId?: string; generatedPassword?: string } {
    const account = this.store.accounts.find((a) => a.id === accountId);
    if (!account) return { ok: false };
    const generatedPassword = generateStrongPassword();
    const { salt, hash } = hashPassword(generatedPassword);
    account.passwordSalt = salt;
    account.passwordHash = hash;
    this.revokeAccountSessions(accountId);
    this.saveStore();
    return { ok: true, traderId: account.traderId, generatedPassword };
  }

  public resetDeviceBinding(accountId: string): boolean {
    const account = this.store.accounts.find((a) => a.id === accountId);
    if (!account) return false;
    account.boundDeviceId = null;
    account.boundDeviceLabel = null;
    account.boundAt = null;
    this.revokeAccountSessions(accountId);
    this.saveStore();
    return true;
  }

  public resetFaceEnrollment(accountId: string): boolean {
    const account = this.store.accounts.find((a) => a.id === accountId);
    if (!account) return false;
    account.faceDescriptor = null;
    account.faceEnrolledAt = null;
    this.revokeAccountSessions(accountId);
    this.saveStore();
    return true;
  }

  public setAccountStatus(accountId: string, status: 'active' | 'suspended'): boolean {
    const account = this.store.accounts.find((a) => a.id === accountId);
    if (!account) return false;
    account.status = status;
    if (status === 'suspended') this.revokeAccountSessions(accountId);
    this.saveStore();
    return true;
  }

  public revokeAccountSessions(accountId: string): number {
    let removed = 0;
    for (const [tok, sess] of this.sessions.entries()) {
      if (sess.userId === accountId) {
        this.sessions.delete(tok);
        removed++;
      }
    }
    return removed;
  }

  public deleteAccount(accountId: string): boolean {
    const idx = this.store.accounts.findIndex((a) => a.id === accountId);
    if (idx === -1) return false;
    this.revokeAccountSessions(accountId);
    this.store.accounts.splice(idx, 1);
    this.saveStore();
    return true;
  }
}

export const authManager = new AuthManager();
