import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AuthSessionUser,
  BrokerId,
  ManagedAccountSnapshot,
  ManagedTraderSummary,
  UserRole,
} from '../shared/types.ts';

interface BiometricCredentialRecord {
  credentialId: string; // base64url
  publicKeySpki: string; // base64url DER SPKI
  signCount: number;
  deviceId: string;
  createdAt: number;
}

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
  biometricCredential?: BiometricCredentialRecord | null;
  createdAt: number;
  lastActiveAt: number | null;
}

interface AuthStoreData {
  adminHash: { salt: string; hash: string } | null;
  accounts: StoredAccount[];
}

export interface ActiveSession {
  tokenHash: string;
  userId: string;
  traderId: string;
  displayName: string;
  role: UserRole;
  assignedBroker: BrokerId;
  deviceId: string | null;
  deviceLabel: string | null;
  faceEnrolled: boolean;
  biometricEnrolled: boolean;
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

interface BiometricChallenge {
  challenge: string; // base64url
  kind: 'register' | 'login';
  accountId: string;
  deviceId: string;
  rpId: string;
  expiresAt: number;
}

const STORE_DIR = path.resolve(process.cwd(), 'server-data');
const STORE_PATH = path.join(STORE_DIR, 'auth-store.json');
const STORE_BACKUP_PATH = path.join(STORE_DIR, 'auth-store.backup.json');
const SESSIONS_PATH = path.join(STORE_DIR, 'sessions.json');
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const ONLINE_WINDOW_MS = 90 * 1000;
const FACE_MATCH_THRESHOLD = 0.84;

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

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

function toBase64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(str: string): Buffer {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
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
  if (norm < 0.08) return null;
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

function parseClientDataJson(clientDataJSONBase64Url: string): {
  type?: string;
  challenge?: string;
  origin?: string;
} | null {
  try {
    const raw = fromBase64Url(clientDataJSONBase64Url).toString('utf8');
    return JSON.parse(raw) as { type?: string; challenge?: string; origin?: string };
  } catch {
    return null;
  }
}

function matchesExpectedOrigin(origin: string | undefined, expectedHost: string): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    const cleanExpected = expectedHost.trim().toLowerCase();
    const expectedHostname = cleanExpected.split(':')[0];
    return (
      parsed.host.toLowerCase() === cleanExpected ||
      parsed.hostname.toLowerCase() === expectedHostname
    );
  } catch {
    return false;
  }
}

function parseAuthDataHeader(authDataBuf: Buffer): {
  rpIdHash: Buffer;
  flags: number;
  userPresent: boolean;
  userVerified: boolean;
  signCount: number;
} | null {
  if (authDataBuf.length < 37) return null;
  const rpIdHash = authDataBuf.subarray(0, 32);
  const flags = authDataBuf[32];
  const signCount = authDataBuf.readUInt32BE(33);
  return {
    rpIdHash,
    flags,
    userPresent: (flags & 0x01) !== 0,
    userVerified: (flags & 0x04) !== 0,
    signCount,
  };
}

class AuthManager {
  private store: AuthStoreData = { adminHash: null, accounts: [] };
  private sessions = new Map<string, ActiveSession>(); // keyed by tokenHash
  private challenges = new Map<string, FaceChallenge>();
  private biometricChallenges = new Map<string, BiometricChallenge>();
  private adminEmail = (process.env.ADMIN_EMAIL || 'tapodee93@gmail.com').trim().toLowerCase();

  constructor() {
    this.loadStore();
    this.loadSessions();
  }

  private writeJsonAtomic(filePath: string, data: unknown): void {
    fs.mkdirSync(STORE_DIR, { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  }

  private tryReadStoreFile(filePath: string): AuthStoreData | null {
    try {
      if (!fs.existsSync(filePath)) return null;
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as AuthStoreData;
      if (raw && Array.isArray(raw.accounts)) {
        return {
          adminHash: raw.adminHash ?? null,
          accounts: raw.accounts,
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  private loadStore(): void {
    const primary = this.tryReadStoreFile(STORE_PATH);
    const backup = this.tryReadStoreFile(STORE_BACKUP_PATH);

    if (primary) {
      this.store = primary;
      // Recover any accounts present only in the rolling backup
      if (backup && backup.accounts.length > primary.accounts.length) {
        const knownIds = new Set(primary.accounts.map((a) => a.id));
        let restored = 0;
        for (const acc of backup.accounts) {
          if (!knownIds.has(acc.id)) {
            this.store.accounts.push(acc);
            restored++;
          }
        }
        if (!this.store.adminHash && backup.adminHash) {
          this.store.adminHash = backup.adminHash;
        }
        if (restored > 0) {
          this.saveStore();
        }
      }
      return;
    }

    if (backup) {
      this.store = backup;
      this.saveStore();
      return;
    }

    this.store = { adminHash: null, accounts: [] };
  }

  private saveStore(): void {
    try {
      this.writeJsonAtomic(STORE_PATH, this.store);
      this.writeJsonAtomic(STORE_BACKUP_PATH, this.store);
    } catch (err) {
      console.error('[auth] Failed to persist auth store:', err instanceof Error ? err.message : err);
    }
  }

  private loadSessions(): void {
    try {
      if (!fs.existsSync(SESSIONS_PATH)) return;
      const raw = JSON.parse(fs.readFileSync(SESSIONS_PATH, 'utf8')) as ActiveSession[];
      if (!Array.isArray(raw)) return;
      const now = Date.now();
      for (const sess of raw) {
        if (sess && typeof sess.tokenHash === 'string' && sess.expiresAt > now) {
          this.sessions.set(sess.tokenHash, sess);
        }
      }
    } catch {
      this.sessions.clear();
    }
  }

  private saveSessions(): void {
    try {
      const list = Array.from(this.sessions.values());
      this.writeJsonAtomic(SESSIONS_PATH, list);
    } catch (err) {
      console.error('[auth] Failed to persist sessions:', err instanceof Error ? err.message : err);
    }
  }

  private pruneExpired(): void {
    const now = Date.now();
    let changed = false;
    for (const [k, s] of this.sessions.entries()) {
      if (s.expiresAt <= now) {
        this.sessions.delete(k);
        changed = true;
      }
    }
    if (changed) this.saveSessions();
    for (const [k, c] of this.challenges.entries()) {
      if (c.expiresAt <= now) this.challenges.delete(k);
    }
    for (const [k, c] of this.biometricChallenges.entries()) {
      if (c.expiresAt <= now) this.biometricChallenges.delete(k);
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
    const tokenHash = hashToken(token);
    const now = Date.now();
    const session: ActiveSession = {
      tokenHash,
      userId: 'admin_root',
      traderId: 'ADMIN',
      displayName,
      role: 'admin',
      assignedBroker: 'paper',
      deviceId: null,
      deviceLabel: 'Admin Console',
      faceEnrolled: true,
      biometricEnrolled: false,
      createdAt: now,
      lastActiveAt: now,
      expiresAt: now + SESSION_TTL_MS,
    };
    this.sessions.set(tokenHash, session);
    this.saveSessions();
    return { ok: true, token, user: this.toSessionUser(session) };
  }

  private issueTraderSession(account: StoredAccount): { token: string; user: AuthSessionUser } {
    for (const [tokHash, sess] of this.sessions.entries()) {
      if (sess.userId === account.id) this.sessions.delete(tokHash);
    }
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashToken(token);
    const now = Date.now();
    const session: ActiveSession = {
      tokenHash,
      userId: account.id,
      traderId: account.traderId,
      displayName: account.displayName,
      role: 'trader',
      assignedBroker: account.assignedBroker,
      deviceId: account.boundDeviceId,
      deviceLabel: account.boundDeviceLabel,
      faceEnrolled: Boolean(account.faceDescriptor),
      biometricEnrolled: Boolean(account.biometricCredential),
      createdAt: now,
      lastActiveAt: now,
      expiresAt: now + SESSION_TTL_MS,
    };
    this.sessions.set(tokenHash, session);
    this.saveSessions();
    return { token, user: this.toSessionUser(session) };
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
    biometricEnrolled?: boolean;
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

    if (account.boundDeviceId && account.boundDeviceId !== deviceId) {
      return {
        ok: false,
        error: 'This account is already bound to another device. Only one device per account is permitted.',
      };
    }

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
      biometricEnrolled: Boolean(account.biometricCredential),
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
    needsBiometricEnroll?: boolean;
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

    if (!account.boundDeviceId) {
      account.boundDeviceId = challenge.deviceId;
      account.boundDeviceLabel = challenge.deviceLabel;
      account.boundAt = Date.now();
    }
    account.lastActiveAt = Date.now();
    this.saveStore();
    this.challenges.delete(challengeToken);

    const { token, user } = this.issueTraderSession(account);
    return {
      ok: true,
      similarity: Math.round(similarity * 1000) / 1000,
      token,
      user,
      needsBiometricEnroll: !account.biometricCredential,
    };
  }

  // ------------------------------------------------------------------
  // WebAuthn Platform Biometric (Fingerprint / Touch ID / Face ID / Hello)
  // ------------------------------------------------------------------
  public startBiometricRegistration(
    session: ActiveSession,
    rpIdRaw: string,
  ): {
    ok: boolean;
    error?: string;
    challenge?: string;
    rpId?: string;
    userId?: string;
    traderId?: string;
    displayName?: string;
  } {
    this.pruneExpired();
    if (session.role !== 'trader') {
      return { ok: false, error: 'Biometric enrollment is for trader accounts.' };
    }
    const account = this.store.accounts.find((a) => a.id === session.userId);
    if (!account || account.status !== 'active') {
      return { ok: false, error: 'Account unavailable.' };
    }
    if (!account.boundDeviceId) {
      return { ok: false, error: 'Complete Face ID verification first to bind your device.' };
    }
    const rpId = rpIdRaw.trim().toLowerCase().split(':')[0];
    if (!rpId) {
      return { ok: false, error: 'Invalid host for biometric registration.' };
    }
    const challenge = toBase64Url(crypto.randomBytes(32));
    this.biometricChallenges.set(challenge, {
      challenge,
      kind: 'register',
      accountId: account.id,
      deviceId: account.boundDeviceId,
      rpId,
      expiresAt: Date.now() + CHALLENGE_TTL_MS,
    });
    return {
      ok: true,
      challenge,
      rpId,
      userId: toBase64Url(Buffer.from(account.id, 'utf8')),
      traderId: account.traderId,
      displayName: account.displayName,
    };
  }

  public completeBiometricRegistration(
    session: ActiveSession,
    input: {
      challenge: string;
      credentialId: string;
      publicKeySpki: string;
      clientDataJSON: string;
      authenticatorData: string;
    },
    expectedHost: string,
  ): { ok: boolean; error?: string; user?: AuthSessionUser } {
    this.pruneExpired();
    const rec = this.biometricChallenges.get(input.challenge);
    if (!rec || rec.kind !== 'register' || rec.accountId !== session.userId) {
      return { ok: false, error: 'Biometric enrollment challenge expired. Please try again.' };
    }
    this.biometricChallenges.delete(input.challenge);

    const account = this.store.accounts.find((a) => a.id === session.userId);
    if (!account || account.status !== 'active') {
      return { ok: false, error: 'Account unavailable.' };
    }

    const clientData = parseClientDataJson(input.clientDataJSON);
    if (
      !clientData ||
      clientData.type !== 'webauthn.create' ||
      clientData.challenge !== input.challenge ||
      !matchesExpectedOrigin(clientData.origin, expectedHost)
    ) {
      return { ok: false, error: 'Biometric enrollment origin or challenge validation failed.' };
    }

    let authHeader;
    try {
      authHeader = parseAuthDataHeader(fromBase64Url(input.authenticatorData));
    } catch {
      authHeader = null;
    }
    if (!authHeader || !authHeader.userPresent) {
      return { ok: false, error: 'Invalid biometric authenticator data.' };
    }
    const expectedRpHash = crypto.createHash('sha256').update(rec.rpId, 'utf8').digest();
    if (!crypto.timingSafeEqual(authHeader.rpIdHash, expectedRpHash)) {
      return { ok: false, error: 'Biometric domain verification mismatch.' };
    }

    try {
      crypto.createPublicKey({
        key: fromBase64Url(input.publicKeySpki),
        format: 'der',
        type: 'spki',
      });
    } catch {
      return { ok: false, error: 'Unsupported biometric public key format.' };
    }

    account.biometricCredential = {
      credentialId: input.credentialId,
      publicKeySpki: input.publicKeySpki,
      signCount: authHeader.signCount,
      deviceId: rec.deviceId,
      createdAt: Date.now(),
    };
    account.lastActiveAt = Date.now();
    this.saveStore();

    session.biometricEnrolled = true;
    this.saveSessions();

    return { ok: true, user: this.toSessionUser(session) };
  }

  public startBiometricLogin(
    deviceIdRaw: string,
    rpIdRaw: string,
    traderIdRaw?: string,
  ): {
    ok: boolean;
    error?: string;
    challenge?: string;
    rpId?: string;
    credentialId?: string;
    traderId?: string;
    displayName?: string;
  } {
    this.pruneExpired();
    const deviceId = deviceIdRaw.trim().slice(0, 128);
    if (!deviceId || deviceId.length < 12) {
      return { ok: false, error: 'Valid device identifier required.' };
    }
    const traderId = traderIdRaw?.trim().toUpperCase();
    const account = traderId
      ? this.store.accounts.find((a) => a.traderId === traderId)
      : this.store.accounts.find((a) => a.boundDeviceId === deviceId);

    if (!account) {
      return { ok: false, error: 'No biometric account bound to this device yet. Sign in with your Trader ID and password first.' };
    }
    if (account.status !== 'active') {
      return { ok: false, error: 'This account has been suspended by the administrator.' };
    }
    if (account.boundDeviceId !== deviceId) {
      return { ok: false, error: 'This account is bound to a different device.' };
    }
    if (!account.biometricCredential || account.biometricCredential.deviceId !== deviceId) {
      return { ok: false, error: 'Biometric login is not enrolled for this account yet. Sign in with password & Face ID to set it up.' };
    }

    const rpId = rpIdRaw.trim().toLowerCase().split(':')[0];
    const challenge = toBase64Url(crypto.randomBytes(32));
    this.biometricChallenges.set(challenge, {
      challenge,
      kind: 'login',
      accountId: account.id,
      deviceId,
      rpId,
      expiresAt: Date.now() + CHALLENGE_TTL_MS,
    });

    return {
      ok: true,
      challenge,
      rpId,
      credentialId: account.biometricCredential.credentialId,
      traderId: account.traderId,
      displayName: account.displayName,
    };
  }

  public completeBiometricLogin(
    input: {
      challenge: string;
      credentialId: string;
      authenticatorData: string;
      clientDataJSON: string;
      signature: string;
      deviceId: string;
    },
    expectedHost: string,
  ): { ok: boolean; error?: string; token?: string; user?: AuthSessionUser } {
    this.pruneExpired();
    const rec = this.biometricChallenges.get(input.challenge);
    if (!rec || rec.kind !== 'login') {
      return { ok: false, error: 'Biometric login challenge expired. Please try again.' };
    }
    this.biometricChallenges.delete(input.challenge);

    if (rec.deviceId !== input.deviceId.trim()) {
      return { ok: false, error: 'Device mismatch during biometric sign-in.' };
    }

    const account = this.store.accounts.find((a) => a.id === rec.accountId);
    if (!account || account.status !== 'active' || !account.biometricCredential) {
      return { ok: false, error: 'Biometric account unavailable.' };
    }
    const cred = account.biometricCredential;
    if (!timingSafeEqualString(cred.credentialId, input.credentialId)) {
      return { ok: false, error: 'Biometric credential does not match this account.' };
    }

    const clientData = parseClientDataJson(input.clientDataJSON);
    if (
      !clientData ||
      clientData.type !== 'webauthn.get' ||
      clientData.challenge !== input.challenge ||
      !matchesExpectedOrigin(clientData.origin, expectedHost)
    ) {
      return { ok: false, error: 'Biometric login challenge or origin check failed.' };
    }

    let authDataBuf: Buffer;
    let sigBuf: Buffer;
    try {
      authDataBuf = fromBase64Url(input.authenticatorData);
      sigBuf = fromBase64Url(input.signature);
    } catch {
      return { ok: false, error: 'Malformed biometric assertion.' };
    }
    const authHeader = parseAuthDataHeader(authDataBuf);
    if (!authHeader || !authHeader.userPresent) {
      return { ok: false, error: 'Biometric presence verification failed.' };
    }
    const expectedRpHash = crypto.createHash('sha256').update(rec.rpId, 'utf8').digest();
    if (!crypto.timingSafeEqual(authHeader.rpIdHash, expectedRpHash)) {
      return { ok: false, error: 'Biometric domain mismatch.' };
    }
    if (cred.signCount > 0 && authHeader.signCount > 0 && authHeader.signCount <= cred.signCount) {
      return { ok: false, error: 'Biometric authenticator counter validation failed.' };
    }

    const clientDataHash = crypto.createHash('sha256').update(fromBase64Url(input.clientDataJSON)).digest();
    const signedData = Buffer.concat([authDataBuf, clientDataHash]);
    let verified = false;
    try {
      const pubKey = crypto.createPublicKey({
        key: fromBase64Url(cred.publicKeySpki),
        format: 'der',
        type: 'spki',
      });
      const algo = pubKey.asymmetricKeyType === 'ed25519' ? null : 'sha256';
      verified = crypto.verify(algo, signedData, pubKey, sigBuf);
    } catch {
      verified = false;
    }
    if (!verified) {
      return { ok: false, error: 'Biometric signature verification failed.' };
    }

    cred.signCount = Math.max(cred.signCount, authHeader.signCount);
    account.lastActiveAt = Date.now();
    this.saveStore();

    const { token, user } = this.issueTraderSession(account);
    return { ok: true, token, user };
  }

  public verifyRawToken(rawToken: string | undefined | null): ActiveSession | null {
    this.pruneExpired();
    if (!rawToken || rawToken.trim().length < 20) return null;
    const tokenHash = hashToken(rawToken.trim());
    const session = this.sessions.get(tokenHash);
    if (!session) return null;

    if (session.role === 'trader') {
      const account = this.store.accounts.find((a) => a.id === session.userId);
      if (!account || account.status !== 'active') {
        this.sessions.delete(tokenHash);
        this.saveSessions();
        return null;
      }
      account.lastActiveAt = Date.now();
      session.biometricEnrolled = Boolean(account.biometricCredential);
      session.faceEnrolled = Boolean(account.faceDescriptor);
    }
    session.lastActiveAt = Date.now();
    return session;
  }

  public verifyBearerToken(authHeader: string | undefined): ActiveSession | null {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    return this.verifyRawToken(authHeader.slice(7).trim());
  }

  public logoutRawToken(rawToken: string | undefined | null): void {
    if (!rawToken) return;
    if (this.sessions.delete(hashToken(rawToken.trim()))) {
      this.saveSessions();
    }
  }

  public logout(authHeader: string | undefined): void {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return;
    this.logoutRawToken(authHeader.slice(7).trim());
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
      biometricEnrolled: s.biometricEnrolled,
    };
  }

  public checkDeviceLock(deviceIdRaw: string): {
    bound: boolean;
    traderId?: string;
    displayName?: string;
    faceEnrolled?: boolean;
    biometricEnrolled?: boolean;
  } {
    if (!deviceIdRaw || deviceIdRaw.length < 12) return { bound: false };
    const found = this.store.accounts.find((a) => a.boundDeviceId === deviceIdRaw.trim());
    if (!found) return { bound: false };
    return {
      bound: true,
      traderId: found.traderId,
      displayName: found.displayName,
      faceEnrolled: Boolean(found.faceDescriptor),
      biometricEnrolled: Boolean(found.biometricCredential && found.biometricCredential.deviceId === found.boundDeviceId),
    };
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
          biometricEnrolled: Boolean(a.biometricCredential),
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
      biometricCredential: null,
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
    account.biometricCredential = null;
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

  public resetBiometricEnrollment(accountId: string): boolean {
    const account = this.store.accounts.find((a) => a.id === accountId);
    if (!account) return false;
    account.biometricCredential = null;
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
    for (const [tokHash, sess] of this.sessions.entries()) {
      if (sess.userId === accountId) {
        this.sessions.delete(tokHash);
        removed++;
      }
    }
    if (removed > 0) this.saveSessions();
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

  public exportAccountsSnapshot(): ManagedAccountSnapshot[] {
    return this.store.accounts.map((a) => ({
      id: a.id,
      traderId: a.traderId,
      displayName: a.displayName,
      email: a.email,
      notes: a.notes,
      assignedBroker: a.assignedBroker,
      passwordSalt: a.passwordSalt,
      passwordHash: a.passwordHash,
      status: a.status,
      boundDeviceId: a.boundDeviceId,
      boundDeviceLabel: a.boundDeviceLabel,
      boundAt: a.boundAt,
      faceDescriptor: a.faceDescriptor ? [...a.faceDescriptor] : null,
      faceEnrolledAt: a.faceEnrolledAt,
      biometricCredential: a.biometricCredential ? { ...a.biometricCredential } : null,
      createdAt: a.createdAt,
      lastActiveAt: a.lastActiveAt,
    }));
  }

  public importAccountsSnapshot(incoming: ManagedAccountSnapshot[]): {
    importedCount: number;
    updatedCount: number;
    totalCount: number;
  } {
    let importedCount = 0;
    let updatedCount = 0;

    for (const item of incoming) {
      const existingIdx = this.store.accounts.findIndex(
        (a) => a.id === item.id || a.traderId === item.traderId.toUpperCase(),
      );
      const record: StoredAccount = {
        id: item.id,
        traderId: item.traderId.toUpperCase(),
        displayName: item.displayName.trim().slice(0, 60),
        email: item.email?.trim().slice(0, 120) || undefined,
        notes: item.notes.trim().slice(0, 140),
        assignedBroker: item.assignedBroker,
        passwordSalt: item.passwordSalt,
        passwordHash: item.passwordHash,
        status: item.status,
        boundDeviceId: item.boundDeviceId,
        boundDeviceLabel: item.boundDeviceLabel,
        boundAt: item.boundAt,
        faceDescriptor:
          Array.isArray(item.faceDescriptor) && item.faceDescriptor.length === 64
            ? item.faceDescriptor
            : null,
        faceEnrolledAt: item.faceEnrolledAt,
        biometricCredential: item.biometricCredential ? { ...item.biometricCredential } : null,
        createdAt: item.createdAt,
        lastActiveAt: item.lastActiveAt,
      };

      if (existingIdx === -1) {
        this.store.accounts.push(record);
        importedCount++;
      } else {
        const current = this.store.accounts[existingIdx];
        const incomingNewer = (item.lastActiveAt ?? 0) > (current.lastActiveAt ?? 0);
        // Merge safely without wiping existing enrollments if the incoming record is older
        this.store.accounts[existingIdx] = {
          ...current,
          displayName: incomingNewer ? record.displayName : current.displayName,
          email: current.email || record.email,
          notes: current.notes || record.notes,
          boundDeviceId: current.boundDeviceId || record.boundDeviceId,
          boundDeviceLabel: current.boundDeviceLabel || record.boundDeviceLabel,
          boundAt: current.boundAt || record.boundAt,
          faceDescriptor: current.faceDescriptor || record.faceDescriptor,
          faceEnrolledAt: current.faceEnrolledAt || record.faceEnrolledAt,
          biometricCredential: current.biometricCredential || record.biometricCredential,
          lastActiveAt: Math.max(current.lastActiveAt ?? 0, record.lastActiveAt ?? 0) || null,
        };
        updatedCount++;
      }
    }

    if (importedCount > 0 || updatedCount > 0) {
      this.store.accounts.sort((a, b) => b.createdAt - a.createdAt);
      this.saveStore();
    }

    return {
      importedCount,
      updatedCount,
      totalCount: this.store.accounts.length,
    };
  }
}

export const authManager = new AuthManager();
