import fs from 'fs';
import path from 'path';
import type { Express, Request, Response } from 'express';
import {
  mergeAiKnowledgeStates,
  normalizeAiKnowledgeState,
  type PersistentAiKnowledgeState,
} from '../engine/aiKnowledgeEngine.ts';
import type { SavedOtcSignal } from '../services/firebaseClient.ts';
import type { GeminiOtcAnalyst } from './geminiAnalyst.ts';

const STORE_FILE = path.resolve(process.cwd(), 'data', 'ai-knowledge-store.json');
const BACKUP_FILE = path.resolve(process.cwd(), 'data', 'ai-knowledge-store.bak.json');
const TEMP_FILE = path.resolve(process.cwd(), 'data', 'ai-knowledge-store.tmp.json');

type StoreMap = Record<string, PersistentAiKnowledgeState>;

let sharedMemoryStore: StoreMap | null = null;

function isValidUid(raw: string): boolean {
  return /^[A-Za-z0-9_-]{6,128}$/.test(raw);
}

function isSameOrigin(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const directHost = String(req.headers.host ?? '').split(',')[0].trim().toLowerCase();
    const forwardedHost = String(req.headers['x-forwarded-host'] ?? '').split(',')[0].trim().toLowerCase();
    return Boolean(originHost) && (originHost === directHost || (Boolean(forwardedHost) && originHost === forwardedHost));
  } catch {
    return false;
  }
}

function readJsonStore(filePath: string): StoreMap | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const text = fs.readFileSync(filePath, 'utf8');
    if (!text.trim()) return null;
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as StoreMap;
  } catch {
    return null;
  }
}

function loadStoreSafe(): StoreMap {
  const primary = readJsonStore(STORE_FILE);
  if (primary) return primary;
  const backup = readJsonStore(BACKUP_FILE);
  if (backup) {
    // Restore primary atomically if backup survived a crash
    persistStoreAtomic(backup);
    return backup;
  }
  return {};
}

function persistStoreAtomic(store: StoreMap): boolean {
  try {
    const dir = path.dirname(STORE_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const serialized = JSON.stringify(store, null, 2);
    fs.writeFileSync(TEMP_FILE, serialized, 'utf8');
    if (fs.existsSync(STORE_FILE)) {
      try {
        fs.copyFileSync(STORE_FILE, BACKUP_FILE);
      } catch {
        // Backup copy best-effort
      }
    }
    fs.renameSync(TEMP_FILE, STORE_FILE);
    return true;
  } catch {
    try {
      if (fs.existsSync(TEMP_FILE)) fs.unlinkSync(TEMP_FILE);
    } catch {
      // Ignore cleanup error
    }
    return false;
  }
}

/**
 * Provides read access to accumulated AI Knowledge across models and sessions
 * for server-side Knowledge Transfer into upgraded Gemini models.
 */
export function getSharedAiKnowledgeSnapshot(uid?: string): PersistentAiKnowledgeState | null {
  const store = sharedMemoryStore ?? loadStoreSafe();
  sharedMemoryStore = store;
  if (uid && isValidUid(uid) && store[uid]) {
    return normalizeAiKnowledgeState(store[uid]);
  }
  const values = Object.values(store);
  if (values.length === 0) return null;
  return values.reduce<PersistentAiKnowledgeState>(
    (acc, cur) => mergeAiKnowledgeStates(acc, cur),
    normalizeAiKnowledgeState(values[0])
  );
}

export function registerAiKnowledgeRoutes(
  app: Express,
  options?: { geminiAnalyst?: GeminiOtcAnalyst }
): void {
  const memoryStore: StoreMap = loadStoreSafe();
  sharedMemoryStore = memoryStore;

  app.get('/api/ai-knowledge/:uid', (req: Request, res: Response) => {
    const uid = String(req.params.uid ?? '').trim();
    if (!isValidUid(uid)) {
      res.status(400).json({ ok: false, error: 'Invalid user identifier.' });
      return;
    }
    const existing = memoryStore[uid];
    if (!existing) {
      res.json({ ok: true, found: false, state: null, updatedAtMs: null });
      return;
    }
    const normalized = normalizeAiKnowledgeState(existing);
    res.json({
      ok: true,
      found: true,
      state: normalized,
      updatedAtMs: normalized.updatedAtMs,
    });
  });

  app.post('/api/ai-knowledge/:uid', (req: Request, res: Response) => {
    if (!isSameOrigin(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
      return;
    }
    const uid = String(req.params.uid ?? '').trim();
    if (!isValidUid(uid)) {
      res.status(400).json({ ok: false, error: 'Invalid user identifier.' });
      return;
    }
    const incoming = req.body?.state;
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
      res.status(400).json({ ok: false, error: 'Request body must include a valid state object.' });
      return;
    }

    // Lossless merge guarantees an older browser tab or model swap can NEVER erase saved knowledge on the server
    const existing = memoryStore[uid];
    const merged = existing
      ? mergeAiKnowledgeStates(existing, incoming)
      : normalizeAiKnowledgeState(incoming);

    memoryStore[uid] = merged;
    const saved = persistStoreAtomic(memoryStore);
    if (!saved) {
      res.status(500).json({ ok: false, error: 'Failed to persist AI knowledge backup on disk.' });
      return;
    }

    res.json({
      ok: true,
      saved: true,
      state: merged,
      updatedAtMs: merged.updatedAtMs,
    });
  });

  // Post-settlement AI diagnosis powered by Gemini 4 Flash + Knowledge Transfer from prior models
  app.post('/api/ai-knowledge/:uid/diagnose', async (req: Request, res: Response) => {
    if (!isSameOrigin(req)) {
      res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
      return;
    }
    const uid = String(req.params.uid ?? '').trim();
    if (!isValidUid(uid)) {
      res.status(400).json({ ok: false, error: 'Invalid user identifier.' });
      return;
    }
    const signal = req.body?.signal as SavedOtcSignal | undefined;
    const bankroll = req.body?.bankroll as Record<string, unknown> | undefined;
    if (!signal || typeof signal !== 'object' || typeof signal.symbol !== 'string') {
      res.status(400).json({ ok: false, error: 'Request body must include a valid signal.' });
      return;
    }
    const analyst = options?.geminiAnalyst;
    if (!analyst) {
      res.json({
        ok: true,
        note: null,
        whyLost: null,
        whatWouldPrevent: null,
        whatToFix: null,
        modelLabel: 'Gemini 4 Flash',
        knowledgeTransferredCount: 0,
      });
      return;
    }

    const knowledge = getSharedAiKnowledgeSnapshot(uid);
    const result = await analyst.diagnoseSavedSignal(signal, knowledge, uid, bankroll ?? null);
    if (result.note && memoryStore[uid]) {
      const curStore = memoryStore[uid];
      const nextLessons = curStore.recentLossLessons.map((lesson) =>
        lesson.id === signal.id
          ? {
              ...lesson,
              diagnosis: result.whyLost ?? lesson.diagnosis,
              whatWouldPrevent: result.whatWouldPrevent ?? lesson.whatWouldPrevent,
              correctiveAction: result.whatToFix ?? lesson.correctiveAction,
            }
          : lesson
      );
      memoryStore[uid] = {
        ...curStore,
        updatedAtMs: Math.max(curStore.updatedAtMs, Date.now()),
        latestPlanNote: `[Gemini 4 Flash] ${result.note}`,
        recentLossLessons: nextLessons,
      };
      persistStoreAtomic(memoryStore);
    }

    res.json({
      ok: true,
      note: result.note,
      whyLost: result.whyLost,
      whatWouldPrevent: result.whatWouldPrevent,
      whatToFix: result.whatToFix,
      modelId: result.modelId,
      modelLabel: result.modelLabel,
      knowledgeTransferredCount: result.knowledgeTransferredCount,
    });
  });
}
