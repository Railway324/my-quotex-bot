import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import type { BankrollConfig } from '../engine/bankrollManager';
import {
  mergeAiKnowledgeStates,
  normalizeAiKnowledgeState,
  type AiKnowledgeSyncStatus,
  type PersistentAiKnowledgeState,
} from '../engine/aiKnowledgeEngine';
import { getAnalytics, isSupported as isAnalyticsSupported } from 'firebase/analytics';
import {
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
  type Auth,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getFirestore,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';

// Client Firebase config supplied by the user for project "otcfeed"
const firebaseConfig = {
  apiKey: 'AIzaSyAb7iODiMGQKf5J8ofVeGdoIw6d-XhTx28',
  authDomain: 'otcfeed.firebaseapp.com',
  projectId: 'otcfeed',
  storageBucket: 'otcfeed.firebasestorage.app',
  messagingSenderId: '613423958649',
  appId: '1:613423958649:web:841b8db6355167fc77a2a8',
  measurementId: 'G-TDP25LW5ND',
};

const app: FirebaseApp = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
export const auth: Auth = getAuth(app);
export const db: Firestore = getFirestore(app);

// Keep sessions signed in across reloads inside browser storage
void setPersistence(auth, browserLocalPersistence).catch(() => {
  // Ignore if browser restricts persistence
});

let analyticsInitStarted = false;
export function initAnalyticsSafely(): void {
  if (analyticsInitStarted || typeof window === 'undefined') return;
  analyticsInitStarted = true;
  void isAnalyticsSupported()
    .then((supported) => {
      if (supported) {
        getAnalytics(app);
      }
    })
    .catch(() => {
      // Analytics is optional and must never break app startup
    });
}

export type SignalOutcome = 'PENDING' | 'DIRECT_WIN' | 'MTG_WIN' | 'LOSS' | 'DRAW';
export type FirestoreSyncState = 'IDLE' | 'SYNCING' | 'SYNCED' | 'PERMISSION_DENIED' | 'ERROR';
export type SignalFrequencyMode = 'auto_ai';
export type AppLanguage = 'en' | 'bn';

export interface SavedOtcSignal {
  id: string;
  symbol: string;
  marketName: string;
  marketType: 'OTC' | 'REAL';
  direction: 'CALL' | 'PUT';
  entryTimeSec: number;
  mtgTimeSec: number;
  expiryTimeSec: number;
  entryPrice: number;
  exitPrice: number | null;
  mtgExitPrice: number | null;
  confidence: number;
  accuracyScore: number;
  payout: number;
  mode: 'FUNNEL_10M' | 'EVERY_1M' | 'AUTO_AI' | 'EARLY_HIGH_ACCURACY' | 'GUARANTEED_10M';
  trendLabel: string;
  reason: string;
  confirmations: string[];
  setupType?: string;
  snrZone?: string;
  candlePattern?: string;
  trendContext?: string;
  volatilityRegime?: string;
  marketQuality?: string;
  momentumLabel?: string;
  mtfTrends?: Partial<Record<'1m' | '5m' | '15m' | '30m' | '1h' | '4h', 'BULLISH' | 'BEARISH' | 'RANGING'>>;
  analysisSummaryBn?: string;
  directOutcome: 'PENDING' | 'WIN' | 'LOSS' | 'DRAW';
  mtgOutcome: 'NOT_NEEDED' | 'PENDING' | 'WIN' | 'LOSS' | 'DRAW';
  finalOutcome: SignalOutcome;
  netPnl: number;
  mtgEnabled: boolean;
  stakeAmount?: number;
  mtgStakeAmount?: number;
  stakeTier?: string;
  stakeRationale?: string;
  lossBreakdown?: {
    whyLost: string;
    whatWouldPrevent: string;
    whatToFix: string;
  };
  resultUnverified?: boolean;
  createdAtMs: number;
  settledAtMs: number | null;
}

export type AccountStatus = 'Pending' | 'Active';

export const ADMIN_EMAIL = 'rmd474915@gmail.com';
export const ADMIN_EMAILS: readonly string[] = ['rmd474915@gmail.com', 'nmr47107@gmail.com'];
export const PENDING_APPROVAL_MESSAGE = 'Wait for admin login.';

export interface AccountProfile {
  uid: string;
  name: string;
  email: string;
  status?: AccountStatus | string;
  role?: 'ADMIN' | 'USER';
  createdAtMs: number;
}

export function isAdminEmail(email: string | null | undefined): boolean {
  const normalized = (email ?? '').trim().toLowerCase();
  return ADMIN_EMAILS.includes(normalized);
}

export function isAccountStatusActive(
  email: string | null | undefined,
  profileData: Record<string, unknown> | null | undefined
): boolean {
  if (isAdminEmail(email)) return true;
  if (!profileData || typeof profileData !== 'object') return false;
  const raw = String(profileData.status ?? '').trim().toLowerCase();
  return raw === 'active' || raw === 'approved';
}

let pendingAuthFlowGuard = false;
const activeAuthListeners = new Set<(user: User | null) => void>();

async function verifyUserApprovalInFirestore(user: User): Promise<boolean> {
  if (isAdminEmail(user.email)) return true;
  try {
    const snap = await getDoc(doc(db, 'users', user.uid));
    if (!snap.exists()) return false;
    return isAccountStatusActive(user.email, snap.data() as Record<string, unknown>);
  } catch {
    return false;
  }
}

export function formatAuthError(err: unknown): string {
  if (err instanceof Error && err.message === PENDING_APPROVAL_MESSAGE) {
    return PENDING_APPROVAL_MESSAGE;
  }
  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
  switch (code) {
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Incorrect email or password. Please try again.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Try logging in instead.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters long.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a minute and try again.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not enabled yet in Firebase Console → Authentication → Sign-in method.';
    case 'auth/network-request-failed':
      return 'Network error while connecting to Firebase Authentication.';
    default:
      return err instanceof Error ? err.message : 'Authentication failed. Please try again.';
  }
}

export interface SignUpResult {
  user: User;
  pendingApproval: boolean;
  message: string;
}

export async function signUpWithEmail(
  name: string,
  email: string,
  password: string
): Promise<SignUpResult> {
  const cleanName = name.trim();
  const cleanEmail = email.trim();
  const adminAccount = isAdminEmail(cleanEmail);
  pendingAuthFlowGuard = true;
  try {
    const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
    if (cleanName) {
      await updateProfile(cred.user, { displayName: cleanName });
    }
    const profile: AccountProfile = {
      uid: cred.user.uid,
      name: cleanName || cleanEmail.split('@')[0] || 'Trader',
      email: cleanEmail,
      status: adminAccount ? 'Active' : 'Pending',
      role: adminAccount ? 'ADMIN' : 'USER',
      createdAtMs: Date.now(),
    };
    try {
      await setDoc(doc(db, 'users', cred.user.uid), profile, { merge: true });
    } catch {
      // If Firestore rules block the initial write, non-admin remains Pending and cannot sign in
    }
    if (!adminAccount) {
      await signOut(auth).catch(() => undefined);
      activeAuthListeners.forEach((cb) => cb(null));
      return {
        user: cred.user,
        pendingApproval: true,
        message: 'Account created and set to Pending. Wait for admin login.',
      };
    }
    activeAuthListeners.forEach((cb) => cb(cred.user));
    return {
      user: cred.user,
      pendingApproval: false,
      message: 'Account created.',
    };
  } finally {
    pendingAuthFlowGuard = false;
  }
}

export async function signInWithEmail(email: string, password: string): Promise<User> {
  pendingAuthFlowGuard = true;
  try {
    const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
    const approved = await verifyUserApprovalInFirestore(cred.user);
    if (!approved) {
      await signOut(auth).catch(() => undefined);
      activeAuthListeners.forEach((cb) => cb(null));
      throw new Error(PENDING_APPROVAL_MESSAGE);
    }
    activeAuthListeners.forEach((cb) => cb(cred.user));
    return cred.user;
  } finally {
    pendingAuthFlowGuard = false;
  }
}

export async function sendPasswordReset(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email.trim());
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export function subscribeAuth(
  callback: (user: User | null) => void,
  onPendingBlocked?: (message: string) => void
): () => void {
  activeAuthListeners.add(callback);
  const unsub = onAuthStateChanged(auth, (fbUser) => {
    if (pendingAuthFlowGuard) return;
    if (!fbUser) {
      callback(null);
      return;
    }
    if (isAdminEmail(fbUser.email)) {
      callback(fbUser);
      return;
    }
    void verifyUserApprovalInFirestore(fbUser).then(async (approved) => {
      if (pendingAuthFlowGuard) return;
      if (approved) {
        callback(fbUser);
      } else {
        await signOut(auth).catch(() => undefined);
        onPendingBlocked?.(PENDING_APPROVAL_MESSAGE);
        callback(null);
      }
    });
  });
  return () => {
    activeAuthListeners.delete(callback);
    unsub();
  };
}

function localCacheKey(uid: string): string {
  return `otc_analysis_signals_v1_${uid}`;
}

export function readLocalSignalCache(uid: string): SavedOtcSignal[] {
  try {
    const raw = localStorage.getItem(localCacheKey(uid));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as SavedOtcSignal[]) : [];
  } catch {
    return [];
  }
}

export function writeLocalSignalCache(uid: string, signals: SavedOtcSignal[]): void {
  try {
    localStorage.setItem(localCacheKey(uid), JSON.stringify(signals.slice(0, 200)));
  } catch {
    // Ignore storage quota errors
  }
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out as T;
}

function getFirestoreErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    return String((err as { code?: unknown }).code ?? '');
  }
  return '';
}

export async function saveUserSignalToCloud(
  uid: string,
  signal: SavedOtcSignal
): Promise<{ ok: boolean; syncState: FirestoreSyncState; error?: string }> {
  try {
    const ref = doc(db, 'users', uid, 'signals', signal.id);
    await setDoc(ref, stripUndefined(signal as unknown as Record<string, unknown>), { merge: true });
    return { ok: true, syncState: 'SYNCED' };
  } catch (err) {
    const code = getFirestoreErrorCode(err);
    const msg = err instanceof Error ? err.message : String(err);
    const isPerm = code === 'permission-denied' || msg.toLowerCase().includes('permission');
    return {
      ok: false,
      syncState: isPerm ? 'PERMISSION_DENIED' : 'ERROR',
      error: isPerm
        ? `Firestore permission denied (${code || 'permission-denied'}). Check Rules & Publish in Firebase Console.`
        : code
        ? `Firestore error (${code}): ${msg}`
        : msg,
    };
  }
}

export async function syncLocalSignalsToCloud(uid: string, cloudIds: Set<string>): Promise<void> {
  const local = readLocalSignalCache(uid);
  const missing = local.filter((s) => !cloudIds.has(s.id)).slice(0, 50);
  if (missing.length === 0) return;
  try {
    const batch = writeBatch(db);
    for (const sig of missing) {
      batch.set(
        doc(db, 'users', uid, 'signals', sig.id),
        stripUndefined(sig as unknown as Record<string, unknown>),
        { merge: true }
      );
    }
    await batch.commit();
  } catch {
    // Will retry next sync
  }
}

export function subscribeUserSignals(
  uid: string,
  onData: (signals: SavedOtcSignal[]) => void,
  onSyncStatus: (state: FirestoreSyncState, error?: string | null) => void
): () => void {
  onSyncStatus('SYNCING', null);
  const colRef = collection(db, 'users', uid, 'signals');
  const q = query(colRef, orderBy('createdAtMs', 'desc'), limit(200));

  return onSnapshot(
    q,
    (snap) => {
      const items: SavedOtcSignal[] = [];
      const cloudIds = new Set<string>();
      snap.forEach((docSnap) => {
        const d = docSnap.data() as SavedOtcSignal;
        if (d && typeof d.id === 'string' && typeof d.symbol === 'string') {
          items.push(d);
          cloudIds.add(d.id);
        }
      });
      // Preserve any locally created signals not yet pushed to cloud
      const local = readLocalSignalCache(uid);
      const localOnly = local.filter((s) => !cloudIds.has(s.id));
      if (localOnly.length > 0) {
        void syncLocalSignalsToCloud(uid, cloudIds);
        const merged = [...items, ...localOnly].sort((a, b) => b.createdAtMs - a.createdAtMs).slice(0, 200);
        writeLocalSignalCache(uid, merged);
        onData(merged);
      } else {
        writeLocalSignalCache(uid, items);
        onData(items);
      }
      onSyncStatus('SYNCED', null);
    },
    (err) => {
      const code = getFirestoreErrorCode(err);
      const msg = err instanceof Error ? err.message : String(err);
      const isPerm = code === 'permission-denied' || msg.toLowerCase().includes('permission');
      onSyncStatus(
        isPerm ? 'PERMISSION_DENIED' : 'ERROR',
        isPerm
          ? `Firestore rules need access for users/{uid}/signals (${code || 'permission-denied'}). Publish rules in Firebase Console and tap Retry.`
          : code
          ? `Firestore sync error (${code}): ${msg}`
          : msg
      );
    }
  );
}

export async function deleteUserSignalFromCloud(uid: string, signalId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'users', uid, 'signals', signalId));
  } catch {
    // Local cache update still applies
  }
}

export async function clearUserSignalsInCloud(uid: string, signalIds: string[]): Promise<void> {
  try {
    const batch = writeBatch(db);
    for (const id of signalIds.slice(0, 200)) {
      batch.delete(doc(db, 'users', uid, 'signals', id));
    }
    await batch.commit();
  } catch {
    // Local cache cleared independently
  }
}

export interface UserOtcPreferences {
  focusedSymbol?: string;
  period?: number;
  marketType?: 'OTC' | 'REAL';
  mtgEnabled?: boolean;
  signalMode?: SignalFrequencyMode | '1m' | '10m';
  language?: AppLanguage;
  bankroll?: BankrollConfig;
}

export function normalizeSignalMode(_raw: unknown): SignalFrequencyMode {
  return 'auto_ai';
}

function localPrefsKey(uid: string): string {
  return `otc_analysis_prefs_v1_${uid}`;
}

export function readLocalPreferences(uid: string): UserOtcPreferences | null {
  try {
    const raw = localStorage.getItem(localPrefsKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as UserOtcPreferences) : null;
  } catch {
    return null;
  }
}

export function writeLocalPreferences(uid: string, prefs: UserOtcPreferences): void {
  try {
    localStorage.setItem(localPrefsKey(uid), JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

export async function saveUserPreferences(uid: string, prefs: UserOtcPreferences): Promise<void> {
  writeLocalPreferences(uid, prefs);
  try {
    await setDoc(doc(db, 'users', uid), { preferences: prefs, updatedAtMs: Date.now() }, { merge: true });
  } catch {
    // Non-blocking
  }
}

export async function loadUserPreferences(uid: string): Promise<UserOtcPreferences | null> {
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return readLocalPreferences(uid);
    const data = snap.data() as { preferences?: UserOtcPreferences };
    return data.preferences ?? readLocalPreferences(uid);
  } catch {
    return readLocalPreferences(uid);
  }
}

function localKnowledgeKey(uid: string): string {
  return `otc_ai_knowledge_v1_${uid}`;
}

export function readLocalAiKnowledge(uid: string): PersistentAiKnowledgeState | null {
  try {
    const raw = localStorage.getItem(localKnowledgeKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? normalizeAiKnowledgeState(parsed) : null;
  } catch {
    return null;
  }
}

export function writeLocalAiKnowledge(uid: string, state: PersistentAiKnowledgeState): boolean {
  try {
    const normalized = normalizeAiKnowledgeState(state);
    localStorage.setItem(localKnowledgeKey(uid), JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}

async function fetchServerAiKnowledge(uid: string): Promise<PersistentAiKnowledgeState | null> {
  try {
    const res = await fetch(`/api/ai-knowledge/${encodeURIComponent(uid)}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const json = (await res.json()) as { ok?: boolean; found?: boolean; state?: unknown };
    if (!json.ok || !json.found || !json.state) return null;
    return normalizeAiKnowledgeState(json.state);
  } catch {
    return null;
  }
}

async function pushServerAiKnowledge(
  uid: string,
  state: PersistentAiKnowledgeState
): Promise<{ ok: boolean; state: PersistentAiKnowledgeState }> {
  try {
    const res = await fetch(`/api/ai-knowledge/${encodeURIComponent(uid)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state }),
    });
    if (!res.ok) return { ok: false, state };
    const json = (await res.json()) as { ok?: boolean; state?: unknown };
    if (json.ok && json.state) {
      return { ok: true, state: normalizeAiKnowledgeState(json.state) };
    }
    return { ok: false, state };
  } catch {
    return { ok: false, state };
  }
}

function buildSyncSourceLabel(localOk: boolean, serverOk: boolean, cloudOk: boolean): string {
  const parts: string[] = [];
  if (cloudOk) parts.push('Cloud');
  if (serverOk) parts.push('Server');
  if (localOk) parts.push('Local');
  return parts.length > 0 ? parts.join(' + ') : 'Memory only';
}

export async function saveAiKnowledgeToCloud(
  uid: string,
  state: PersistentAiKnowledgeState
): Promise<AiKnowledgeSyncStatus & { state: PersistentAiKnowledgeState }> {
  const existingLocal = readLocalAiKnowledge(uid);
  const merged = existingLocal ? mergeAiKnowledgeStates(existingLocal, state) : normalizeAiKnowledgeState(state);
  const localOk = writeLocalAiKnowledge(uid, merged);

  let finalState = merged;
  let serverOk = false;
  let cloudOk = false;
  let error: string | null = null;

  const [serverRes, cloudRes] = await Promise.all([
    pushServerAiKnowledge(uid, merged),
    setDoc(
      doc(db, 'users', uid, 'aiKnowledge', 'master'),
      stripUndefined(merged as unknown as Record<string, unknown>),
      { merge: true }
    )
      .then(() => ({ ok: true as const, error: null }))
      .catch((err: unknown) => ({
        ok: false as const,
        error: err instanceof Error ? err.message : 'Cloud sync unavailable',
      })),
  ]);

  serverOk = serverRes.ok;
  if (serverRes.ok && serverRes.state.updatedAtMs >= finalState.updatedAtMs) {
    finalState = mergeAiKnowledgeStates(finalState, serverRes.state);
    writeLocalAiKnowledge(uid, finalState);
  }

  cloudOk = cloudRes.ok;
  if (!cloudRes.ok && cloudRes.error) {
    error = cloudRes.error;
  }

  return {
    localOk,
    serverOk,
    cloudOk,
    lastSyncedAtMs: cloudOk || serverOk || localOk ? Date.now() : null,
    sourceLabel: buildSyncSourceLabel(localOk, serverOk, cloudOk),
    error,
    state: finalState,
  };
}

export async function loadAiKnowledgeFromCloud(
  uid: string
): Promise<PersistentAiKnowledgeState | null> {
  const local = readLocalAiKnowledge(uid);
  const [cloud, server] = await Promise.all([
    getDoc(doc(db, 'users', uid, 'aiKnowledge', 'master'))
      .then((snap) => (snap.exists() ? normalizeAiKnowledgeState(snap.data()) : null))
      .catch(() => null),
    fetchServerAiKnowledge(uid),
  ]);

  if (!local && !cloud && !server) return null;

  let merged: PersistentAiKnowledgeState | null = null;
  for (const candidate of [local, server, cloud]) {
    if (!candidate) continue;
    merged = merged ? mergeAiKnowledgeStates(merged, candidate) : candidate;
  }
  if (!merged) return null;

  writeLocalAiKnowledge(uid, merged);

  // Repair whichever persistence layer was behind or missing
  const needsServerPush = !server || merged.totalVerified > server.totalVerified || merged.updatedAtMs > server.updatedAtMs;
  const needsCloudPush = !cloud || merged.totalVerified > cloud.totalVerified || merged.updatedAtMs > cloud.updatedAtMs;

  if (needsServerPush) {
    void pushServerAiKnowledge(uid, merged);
  }
  if (needsCloudPush) {
    void setDoc(
      doc(db, 'users', uid, 'aiKnowledge', 'master'),
      stripUndefined(merged as unknown as Record<string, unknown>),
      { merge: true }
    ).catch(() => {
      // Safe on local + server backup until cloud is reachable
    });
  }

  return merged;
}

export async function loadAiKnowledgeWithStatus(
  uid: string
): Promise<{ state: PersistentAiKnowledgeState | null; status: AiKnowledgeSyncStatus }> {
  const local = readLocalAiKnowledge(uid);
  let cloudOk = false;
  let serverOk = false;
  let cloudError: string | null = null;

  const [cloud, server] = await Promise.all([
    getDoc(doc(db, 'users', uid, 'aiKnowledge', 'master'))
      .then((snap) => {
        cloudOk = true;
        return snap.exists() ? normalizeAiKnowledgeState(snap.data()) : null;
      })
      .catch((err: unknown) => {
        cloudError = err instanceof Error ? err.message : 'Cloud unavailable';
        return null;
      }),
    fetchServerAiKnowledge(uid).then((res) => {
      serverOk = res !== null;
      return res;
    }),
  ]);

  let merged: PersistentAiKnowledgeState | null = null;
  for (const candidate of [local, server, cloud]) {
    if (!candidate) continue;
    merged = merged ? mergeAiKnowledgeStates(merged, candidate) : candidate;
  }

  const localOk = merged ? writeLocalAiKnowledge(uid, merged) : Boolean(local);
  if (merged) {
    if (!server || merged.totalVerified > server.totalVerified || merged.updatedAtMs > server.updatedAtMs) {
      const pushed = await pushServerAiKnowledge(uid, merged);
      serverOk = pushed.ok || serverOk;
    }
    if (!cloud || merged.totalVerified > cloud.totalVerified || merged.updatedAtMs > cloud.updatedAtMs) {
      await setDoc(
        doc(db, 'users', uid, 'aiKnowledge', 'master'),
        stripUndefined(merged as unknown as Record<string, unknown>),
        { merge: true }
      )
        .then(() => {
          cloudOk = true;
          cloudError = null;
        })
        .catch(() => {
          // Local + server retain merged copy safely
        });
    }
  }

  return {
    state: merged,
    status: {
      localOk,
      serverOk,
      cloudOk,
      lastSyncedAtMs: Date.now(),
      sourceLabel: buildSyncSourceLabel(localOk, serverOk, cloudOk),
      error: cloudOk ? null : cloudError,
    },
  };
}


