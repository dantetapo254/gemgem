import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { BrokerId, LinkedBrokerAccountSummary } from '../shared/types.ts';
import { getBrokerStatuses } from './brokers.ts';

interface StoredBrokerAccount {
  id: string;
  userId: string;
  broker: BrokerId;
  login: string;
  loginMasked: string;
  server?: string;
  hasPassword?: boolean;
  encryptedPassword: string;
  iv: string;
  authTag: string;
  keyFingerprint: string;
  isActive: boolean;
  createdAt: number;
  lastUsedAt: number | null;
}

interface BrokerVaultData {
  accounts: StoredBrokerAccount[];
}

const STORE_DIR = path.resolve(process.cwd(), 'server-data');
const STORE_PATH = path.join(STORE_DIR, 'broker-accounts.json');

// Derive AES-256-GCM key from server env var when configured, otherwise use an ephemeral in-memory CSPRNG key.
const ENV_VAULT_KEY = process.env.BROKER_VAULT_KEY?.trim();
const ACTIVE_VAULT_KEY = ENV_VAULT_KEY
  ? crypto.createHash('sha256').update(ENV_VAULT_KEY).digest()
  : crypto.randomBytes(32);
const ACTIVE_KEY_FINGERPRINT = crypto
  .createHash('sha256')
  .update(ACTIVE_VAULT_KEY)
  .digest('hex')
  .slice(0, 12);

function maskLogin(raw: string): string {
  const clean = raw.trim();
  if (clean.length <= 4) {
    return `${'•'.repeat(Math.max(clean.length - 1, 1))}${clean.slice(-1)}`;
  }
  if (clean.includes('@')) {
    const [local, domain] = clean.split('@');
    const vis = local.slice(0, Math.min(2, local.length));
    return `${vis}•••@${domain}`;
  }
  return `••••${clean.slice(-4)}`;
}

function encryptSecret(plaintext: string): {
  encryptedPassword: string;
  iv: string;
  authTag: string;
  keyFingerprint: string;
} {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ACTIVE_VAULT_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    encryptedPassword: encrypted.toString('hex'),
    iv: iv.toString('hex'),
    authTag: cipher.getAuthTag().toString('hex'),
    keyFingerprint: ACTIVE_KEY_FINGERPRINT,
  };
}

function decryptSecret(record: StoredBrokerAccount): string | null {
  if (!record.encryptedPassword || !record.iv || !record.authTag) {
    return null;
  }
  if (record.keyFingerprint !== ACTIVE_KEY_FINGERPRINT) {
    return null;
  }
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      ACTIVE_VAULT_KEY,
      Buffer.from(record.iv, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(record.authTag, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(record.encryptedPassword, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

class BrokerAccountVault {
  private store: BrokerVaultData = { accounts: [] };

  constructor() {
    this.loadStore();
  }

  private loadStore(): void {
    try {
      if (fs.existsSync(STORE_PATH)) {
        const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) as BrokerVaultData;
        if (raw && Array.isArray(raw.accounts)) {
          this.store = { accounts: raw.accounts };
        }
      }
    } catch {
      this.store = { accounts: [] };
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

  private toSummary(record: StoredBrokerAccount): LinkedBrokerAccountSummary {
    const brokerStatus = getBrokerStatuses().find((b) => b.id === record.broker);
    return {
      id: record.id,
      broker: record.broker,
      loginMasked: record.loginMasked,
      ...(record.server ? { server: record.server } : {}),
      isActive: record.isActive,
      bridgeConfigured: Boolean(brokerStatus?.configured),
      needsReconnect: false,
      createdAt: record.createdAt,
      lastUsedAt: record.lastUsedAt,
    };
  }

  public listAccounts(userId: string): LinkedBrokerAccountSummary[] {
    return this.store.accounts
      .filter((a) => a.userId === userId)
      .sort((a, b) => Number(b.isActive) - Number(a.isActive) || b.createdAt - a.createdAt)
      .map((a) => this.toSummary(a));
  }

  public getActiveAccount(userId: string): LinkedBrokerAccountSummary | null {
    const found = this.store.accounts.find((a) => a.userId === userId && a.isActive);
    return found ? this.toSummary(found) : null;
  }

  public getActiveExecutionContext(userId: string): {
    broker: BrokerId;
    login: string;
    server?: string;
    password: string | null;
    needsReconnect: boolean;
  } | null {
    const found = this.store.accounts.find((a) => a.userId === userId && a.isActive);
    if (!found) return null;
    const password = decryptSecret(found);
    return {
      broker: found.broker,
      login: found.login,
      ...(found.server ? { server: found.server } : {}),
      password,
      needsReconnect: false,
    };
  }

  public addAccount(input: {
    userId: string;
    broker: BrokerId;
    login: string;
    password?: string;
    server?: string;
  }): { ok: boolean; error?: string; account?: LinkedBrokerAccountSummary; accounts: LinkedBrokerAccountSummary[] } {
    const cleanLogin = input.login.trim();
    const cleanServer = input.server?.trim() || undefined;
    const cleanPassword = input.password?.trim() || '';
    if (cleanLogin.length < 3) {
      return { ok: false, error: 'Enter a valid trading account login.', accounts: this.listAccounts(input.userId) };
    }
    if (input.broker === 'paper') {
      return { ok: false, error: 'Select a brokerage platform (e.g. Exness, Deriv, MT5, Binance).', accounts: this.listAccounts(input.userId) };
    }

    const existing = this.store.accounts.find(
      (a) =>
        a.userId === input.userId &&
        a.broker === input.broker &&
        a.login.toLowerCase() === cleanLogin.toLowerCase(),
    );
    const enc = cleanPassword
      ? encryptSecret(cleanPassword)
      : { encryptedPassword: '', iv: '', authTag: '', keyFingerprint: ACTIVE_KEY_FINGERPRINT };
    const now = Date.now();

    if (existing) {
      if (cleanPassword) {
        existing.hasPassword = true;
        existing.encryptedPassword = enc.encryptedPassword;
        existing.iv = enc.iv;
        existing.authTag = enc.authTag;
        existing.keyFingerprint = enc.keyFingerprint;
      }
      if (cleanServer) existing.server = cleanServer;
      existing.lastUsedAt = now;
      for (const a of this.store.accounts) {
        if (a.userId === input.userId) a.isActive = a.id === existing.id;
      }
      this.saveStore();
      return { ok: true, account: this.toSummary(existing), accounts: this.listAccounts(input.userId) };
    }

    for (const a of this.store.accounts) {
      if (a.userId === input.userId) a.isActive = false;
    }

    const record: StoredBrokerAccount = {
      id: `brk_${crypto.randomUUID().slice(0, 10)}`,
      userId: input.userId,
      broker: input.broker,
      login: cleanLogin,
      loginMasked: maskLogin(cleanLogin),
      ...(cleanServer ? { server: cleanServer } : {}),
      hasPassword: Boolean(cleanPassword),
      encryptedPassword: enc.encryptedPassword,
      iv: enc.iv,
      authTag: enc.authTag,
      keyFingerprint: enc.keyFingerprint,
      isActive: true,
      createdAt: now,
      lastUsedAt: now,
    };

    this.store.accounts.unshift(record);
    this.saveStore();
    return { ok: true, account: this.toSummary(record), accounts: this.listAccounts(input.userId) };
  }

  public setActiveAccount(
    userId: string,
    accountId: string,
  ): { ok: boolean; error?: string; account?: LinkedBrokerAccountSummary; accounts: LinkedBrokerAccountSummary[] } {
    const target = this.store.accounts.find((a) => a.id === accountId && a.userId === userId);
    if (!target) {
      return { ok: false, error: 'Trading account not found.', accounts: this.listAccounts(userId) };
    }
    for (const a of this.store.accounts) {
      if (a.userId === userId) a.isActive = a.id === target.id;
    }
    target.lastUsedAt = Date.now();
    this.saveStore();
    return { ok: true, account: this.toSummary(target), accounts: this.listAccounts(userId) };
  }

  public reconnectAccount(
    userId: string,
    accountId: string,
    password: string,
  ): { ok: boolean; error?: string; account?: LinkedBrokerAccountSummary; accounts: LinkedBrokerAccountSummary[] } {
    const target = this.store.accounts.find((a) => a.id === accountId && a.userId === userId);
    if (!target) {
      return { ok: false, error: 'Trading account not found.', accounts: this.listAccounts(userId) };
    }
    if (password.length < 4) {
      return { ok: false, error: 'Enter a valid account password.', accounts: this.listAccounts(userId) };
    }
    const enc = encryptSecret(password);
    target.encryptedPassword = enc.encryptedPassword;
    target.iv = enc.iv;
    target.authTag = enc.authTag;
    target.keyFingerprint = enc.keyFingerprint;
    target.lastUsedAt = Date.now();
    this.saveStore();
    return { ok: true, account: this.toSummary(target), accounts: this.listAccounts(userId) };
  }

  public removeAccount(
    userId: string,
    accountId: string,
  ): { ok: boolean; activeAccount: LinkedBrokerAccountSummary | null; accounts: LinkedBrokerAccountSummary[] } {
    const idx = this.store.accounts.findIndex((a) => a.id === accountId && a.userId === userId);
    if (idx === -1) {
      return {
        ok: false,
        activeAccount: this.getActiveAccount(userId),
        accounts: this.listAccounts(userId),
      };
    }
    const [removed] = this.store.accounts.splice(idx, 1);
    if (removed.isActive) {
      const next = this.store.accounts.find((a) => a.userId === userId);
      if (next) next.isActive = true;
    }
    this.saveStore();
    return {
      ok: true,
      activeAccount: this.getActiveAccount(userId),
      accounts: this.listAccounts(userId),
    };
  }

  public markUsed(userId: string, accountId: string): void {
    const found = this.store.accounts.find((a) => a.id === accountId && a.userId === userId);
    if (found) {
      found.lastUsedAt = Date.now();
    }
  }
}

export const brokerAccountVault = new BrokerAccountVault();
