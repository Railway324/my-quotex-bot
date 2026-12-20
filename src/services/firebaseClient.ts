import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import type { PersistentAiKnowledgeState } from '../engine/aiKnowledgeEngine';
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
export type SignalFrequencyMode = '10m_funnel' | '1m' | 'auto_ai';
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
  directOutcome: 'PENDING' | 'WIN' | 'LOSS' | 'DRAW';
  mtgOutcome: 'NOT_NEEDED' | 'PENDING' | 'WIN' | 'LOSS' | 'DRAW';
  finalOutcome: SignalOutcome;
  netPnl: number;
  mtgEnabled: boolean;
  createdAtMs: number;
  settledAtMs: number | null;
}

export interface AccountProfile {
  uid: string;
  name: string;
  email: string;
  createdAtMs: number;
}

export function formatAuthError(err: unknown): string {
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

export async function signUpWithEmail(
  name: string,
  email: string,
  password: string
): Promise<User> {
  const cleanName = name.trim();
  const cleanEmail = email.trim();
  const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
  if (cleanName) {
    await updateProfile(cred.user, { displayName: cleanName });
  }
  const profile: AccountProfile = {
    uid: cred.user.uid,
    name: cleanName || cleanEmail.split('@')[0] || 'Trader',
    email: cleanEmail,
    createdAtMs: Date.now(),
  };
  try {
    await setDoc(doc(db, 'users', cred.user.uid), profile, { merge: true });
  } catch {
    // Profile doc write can fail if Firestore rules are locked; auth still succeeded
  }
  return cred.user;
}

export async function signInWithEmail(email: string, password: string): Promise<User> {
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  return cred.user;
}

export async function sendPasswordReset(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email.trim());
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export function subscribeAuth(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, callback);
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
  signalMode?: SignalFrequencyMode | '10m';
  language?: AppLanguage;
}

export function normalizeSignalMode(raw: unknown): SignalFrequencyMode {
  if (raw === '1m') return '1m';
  if (raw === 'auto_ai') return 'auto_ai';
  return '10m_funnel';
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
    return parsed && typeof parsed === 'object' ? (parsed as PersistentAiKnowledgeState) : null;
  } catch {
    return null;
  }
}

export function writeLocalAiKnowledge(uid: string, state: PersistentAiKnowledgeState): void {
  try {
    localStorage.setItem(localKnowledgeKey(uid), JSON.stringify(state));
  } catch {
    // Ignore storage errors
  }
}

export async function saveAiKnowledgeToCloud(
  uid: string,
  state: PersistentAiKnowledgeState
): Promise<void> {
  writeLocalAiKnowledge(uid, state);
  try {
    await setDoc(
      doc(db, 'users', uid, 'aiKnowledge', 'master'),
      stripUndefined(state as unknown as Record<string, unknown>),
      { merge: true }
    );
  } catch {
    // Kept safely in localStorage until cloud sync succeeds
  }
}

export async function loadAiKnowledgeFromCloud(
  uid: string
): Promise<PersistentAiKnowledgeState | null> {
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'aiKnowledge', 'master'));
    if (!snap.exists()) return readLocalAiKnowledge(uid);
    const cloud = snap.data() as PersistentAiKnowledgeState;
    const local = readLocalAiKnowledge(uid);
    if (local && local.totalVerified > (cloud.totalVerified ?? 0)) {
      return local;
    }
    writeLocalAiKnowledge(uid, cloud);
    return cloud;
  } catch {
    return readLocalAiKnowledge(uid);
  }
}

