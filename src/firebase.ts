import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import type { BrokerId, ClosedTrade, RiskConfig, StrategyId, Timeframe } from '../shared/types.ts';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

export const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
} as const;

export type OperationTypeValue = (typeof OperationType)[keyof typeof OperationType];

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationTypeValue;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationTypeValue,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export async function signInWithGoogle(): Promise<User | null> {
  const result = await signInWithPopup(auth, googleProvider);
  const user = result.user;
  if (user && user.email && user.emailVerified) {
    await ensureUserProfile(user);
  }
  return user;
}

export async function signOutAccount(): Promise<void> {
  await signOut(auth);
}

export interface SavedBotPreset {
  id: string;
  name: string;
  strategyId: StrategyId;
  broker: BrokerId;
  symbols: string[];
  timeframe: Timeframe;
  riskPerTradePct: number;
  rewardToRisk: number;
  maxDailyLossPct: number;
  maxDrawdownPct: number;
  maxOpenPositions: number;
  atrStopMultiplier: number;
  trailingStopEnabled: boolean;
  autoTradingEnabled: boolean;
  status: 'active' | 'paused' | 'halted';
}

function safeId(input: string): string {
  return input.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 100);
}

export async function ensureUserProfile(user: User): Promise<void> {
  const uid = user.uid;
  const path = `users/${uid}`;
  try {
    const ref = doc(db, 'users', uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: uid,
        displayName: (user.displayName || 'Trader').slice(0, 80),
        email: (user.email || 'user@example.com').slice(0, 160),
        theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
        defaultBroker: 'paper',
        baseCurrency: 'USD',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function loadSavedPresets(uid: string): Promise<SavedBotPreset[]> {
  const path = 'botConfigs';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      orderBy('updatedAt', 'desc'),
      limit(25),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        name: String(data.name || 'Preset'),
        strategyId: data.strategyId as StrategyId,
        broker: data.broker as BrokerId,
        symbols: Array.isArray(data.symbols) ? data.symbols.map(String) : ['BTCUSDT'],
        timeframe: (data.timeframe as Timeframe) || '15m',
        riskPerTradePct: Number(data.riskPerTradePct ?? 1),
        rewardToRisk: Number(data.rewardToRisk ?? 2),
        maxDailyLossPct: Number(data.maxDailyLossPct ?? 3),
        maxDrawdownPct: Number(data.maxDrawdownPct ?? 10),
        maxOpenPositions: Number(data.maxOpenPositions ?? 4),
        atrStopMultiplier: Number(data.atrStopMultiplier ?? 1.8),
        trailingStopEnabled: Boolean(data.trailingStopEnabled),
        autoTradingEnabled: Boolean(data.autoTradingEnabled),
        status: (data.status as SavedBotPreset['status']) || 'paused',
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveBotPreset(
  uid: string,
  input: {
    name: string;
    strategyId: StrategyId;
    broker: BrokerId;
    symbols: string[];
    timeframe: Timeframe;
    risk: RiskConfig;
    status: 'active' | 'paused' | 'halted';
  },
): Promise<SavedBotPreset> {
  const id = safeId(`preset_${Date.now().toString(36)}`);
  const path = `botConfigs/${id}`;
  const cleanSymbols = input.symbols.slice(0, 10).map((s) => s.toUpperCase().replace(/[^A-Z0-9/\-]/g, ''));
  const cleanName = input.name.trim().slice(0, 80) || 'Strategy Preset';
  const payload = {
    ownerId: uid,
    name: cleanName,
    strategyId: input.strategyId,
    broker: input.broker,
    symbols: cleanSymbols.length > 0 ? cleanSymbols : ['BTCUSDT'],
    timeframe: input.timeframe,
    riskPerTradePct: Math.min(10, Math.max(0.1, Number(input.risk.riskPerTradePct))),
    rewardToRisk: Math.min(10, Math.max(0.5, Number(input.risk.rewardToRisk))),
    maxDailyLossPct: Math.min(25, Math.max(0.5, Number(input.risk.maxDailyLossPct))),
    maxDrawdownPct: Math.min(50, Math.max(1, Number(input.risk.maxDrawdownPct))),
    maxOpenPositions: Math.min(20, Math.max(1, Math.round(Number(input.risk.maxOpenPositions)))),
    atrStopMultiplier: Math.min(6, Math.max(0.5, Number(input.risk.atrStopMultiplier))),
    trailingStopEnabled: Boolean(input.risk.trailingStopEnabled),
    autoTradingEnabled: input.status === 'active',
    status: input.status,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'botConfigs', id), payload);
    return {
      id,
      name: cleanName,
      strategyId: input.strategyId,
      broker: input.broker,
      symbols: payload.symbols,
      timeframe: input.timeframe,
      riskPerTradePct: payload.riskPerTradePct,
      rewardToRisk: payload.rewardToRisk,
      maxDailyLossPct: payload.maxDailyLossPct,
      maxDrawdownPct: payload.maxDrawdownPct,
      maxOpenPositions: payload.maxOpenPositions,
      atrStopMultiplier: payload.atrStopMultiplier,
      trailingStopEnabled: payload.trailingStopEnabled,
      autoTradingEnabled: payload.autoTradingEnabled,
      status: payload.status,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteBotPreset(presetId: string): Promise<void> {
  const path = `botConfigs/${safeId(presetId)}`;
  try {
    await deleteDoc(doc(db, 'botConfigs', safeId(presetId)));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function archiveClosedTrade(uid: string, trade: ClosedTrade): Promise<void> {
  const id = safeId(trade.id);
  const path = `trades/${id}`;
  try {
    const ref = doc(db, 'trades', id);
    const existing = await getDoc(ref);
    if (existing.exists()) return;

    await setDoc(ref, {
      ownerId: uid,
      symbol: trade.symbol.toUpperCase().replace(/[^A-Z0-9/\-]/g, '').slice(0, 20),
      broker: trade.broker,
      strategyId: trade.strategyId,
      side: trade.side,
      status: 'closed',
      quantity: Math.max(0.00001, trade.quantity),
      entryPrice: Math.max(0.00001, trade.entryPrice),
      exitPrice: Math.max(0.00001, trade.exitPrice),
      stopLoss: Math.max(0.00001, trade.stopLoss),
      takeProfit: Math.max(0.00001, trade.takeProfit),
      realizedPnl: trade.realizedPnl,
      rMultiple: Math.max(-100, Math.min(100, trade.rMultiple)),
      fees: Math.max(0, trade.fees),
      exitReason: trade.exitReason.slice(0, 64),
      ...(trade.externalOrderId ? { externalOrderId: trade.externalOrderId.slice(0, 80) } : {}),
      openedAt: Timestamp.fromMillis(trade.openedAt),
      closedAt: Timestamp.fromMillis(trade.closedAt),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function loadArchivedTrades(uid: string): Promise<ClosedTrade[]> {
  const path = 'trades';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', uid),
      orderBy('closedAt', 'desc'),
      limit(100),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        symbol: String(data.symbol),
        broker: data.broker as BrokerId,
        strategyId: data.strategyId as ClosedTrade['strategyId'],
        side: data.side as ClosedTrade['side'],
        quantity: Number(data.quantity),
        entryPrice: Number(data.entryPrice),
        exitPrice: Number(data.exitPrice ?? data.entryPrice),
        stopLoss: Number(data.stopLoss),
        takeProfit: Number(data.takeProfit),
        realizedPnl: Number(data.realizedPnl),
        rMultiple: Number(data.rMultiple),
        fees: Number(data.fees),
        exitReason: String(data.exitReason ?? 'Closed'),
        externalOrderId: data.externalOrderId ? String(data.externalOrderId) : undefined,
        openedAt: data.openedAt instanceof Timestamp ? data.openedAt.toMillis() : Date.now(),
        closedAt: data.closedAt instanceof Timestamp ? data.closedAt.toMillis() : Date.now(),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}
