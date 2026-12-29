/**
 * Lightweight single-process, per-user in-flight lock for long-running image generation routes.
 * Intended for MVP single-instance deployments to prevent double-clicks and concurrent bursts
 * from exhausting upstream rate limits or duplicating paid calls.
 *
 * Uses a globalThis-backed Map with unique owner tokens and TTL auto-expiry so:
 * 1. Dev-mode module reloads share the same lock table.
 * 2. A hung/aborted request can never deadlock a user permanently.
 * 3. A late `finally { release() }` from an expired request never releases a newer request's lock.
 */

interface LockEntry {
  token: symbol;
  expiresAtMs: number;
}

const DEFAULT_LOCK_TTL_MS = 120_000;
const GLOBAL_LOCK_SLOT = globalThis as unknown as {
  fitcheckInflightLocks?: Map<string, LockEntry>;
};

function getLockMap(): Map<string, LockEntry> {
  if (!GLOBAL_LOCK_SLOT.fitcheckInflightLocks) {
    GLOBAL_LOCK_SLOT.fitcheckInflightLocks = new Map<string, LockEntry>();
  }
  return GLOBAL_LOCK_SLOT.fitcheckInflightLocks;
}

export interface InflightLockLease {
  release: () => void;
}

export function tryAcquireUserGenerationLock(
  scope: string,
  userId: string,
  ttlMs = DEFAULT_LOCK_TTL_MS,
  nowMs = Date.now(),
): InflightLockLease | null {
  const map = getLockMap();
  const key = `${scope}:${userId}`;
  const existing = map.get(key);
  if (existing && existing.expiresAtMs > nowMs) {
    return null;
  }

  const safeTtlMs = Math.max(1_000, Math.min(400_000, Math.trunc(ttlMs)));
  const token = Symbol(key);
  map.set(key, {
    token,
    expiresAtMs: nowMs + safeTtlMs,
  });

  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      const current = map.get(key);
      if (current && current.token === token) {
        map.delete(key);
      }
    },
  };
}
