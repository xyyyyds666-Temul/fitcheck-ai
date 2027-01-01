import type { PublicUser } from './auth';
import type { SerializedGarmentAnalysis } from './analyze';
import type { SerializedTryOnLook } from './looks-shared';
import type { UserMemorySnapshot } from './profile-shared';
import type { QuotaSummary } from './quota';

export const READ_CACHE_DEFAULT_TTL_MS = 15_000;
export const READ_CACHE_TOMBSTONE_TTL_MS = 30_000;
export const READ_CACHE_MAX_ENTRIES_PER_BUCKET = 200;
const READ_CACHE_MAX_EPOCH_ENTRIES = 1_000;

export interface CachedQuotaUsage {
  dayKey: string;
  limit: number;
  used: number;
  remaining: number;
}

export interface CachedSessionEntry {
  user: PublicUser;
  expiresAtMs: number;
}

export interface HomePageData {
  quota: QuotaSummary;
  initialAnalyses: SerializedGarmentAnalysis[];
  initialWardrobeItems: UserMemorySnapshot['wardrobeItems'];
  initialLooks: SerializedTryOnLook[];
  dayKey: string;
}

export interface CacheWriteGuard {
  expectedUserEpoch?: number;
  expectedTokenEpoch?: number;
  expectedGlobalEpoch?: number;
}

interface CacheRecord<T> {
  value: T;
  storedAtMs: number;
  ttlMs: number;
}

interface ReadCacheStore {
  session: Map<string, CacheRecord<CachedSessionEntry>>;
  userTokenHashes: Map<string, Set<string>>;
  quotaDisplay: Map<string, CacheRecord<CachedQuotaUsage>>;
  homeData: Map<string, CacheRecord<HomePageData>>;
  memorySnapshot: Map<string, CacheRecord<UserMemorySnapshot>>;
  userLooks: Map<string, CacheRecord<SerializedTryOnLook[]>>;
  // Monotonic invalidation epochs prevent in-flight reads from backfilling stale data after writes/logout/destroy.
  userEpochs: Map<string, number>;
  tokenEpochs: Map<string, number>;
  globalEpoch: number;
  // Short-lived tombstones block revoked sessions and destroyed users from cache re-population or reuse.
  sessionTombstones: Map<string, number>;
  userDestroyedTombstones: Map<string, number>;
}

const globalForReadCache = globalThis as unknown as {
  fitcheckReadCacheStore?: ReadCacheStore;
};

function getStore(): ReadCacheStore {
  if (!globalForReadCache.fitcheckReadCacheStore) {
    globalForReadCache.fitcheckReadCacheStore = {
      session: new Map(),
      userTokenHashes: new Map(),
      quotaDisplay: new Map(),
      homeData: new Map(),
      memorySnapshot: new Map(),
      userLooks: new Map(),
      userEpochs: new Map(),
      tokenEpochs: new Map(),
      globalEpoch: 0,
      sessionTombstones: new Map(),
      userDestroyedTombstones: new Map(),
    };
  }
  return globalForReadCache.fitcheckReadCacheStore;
}

function clearDataBuckets(store: ReadCacheStore): void {
  store.session.clear();
  store.userTokenHashes.clear();
  store.quotaDisplay.clear();
  store.homeData.clear();
  store.memorySnapshot.clear();
  store.userLooks.clear();
}

export function isReadCacheGloballyDisabled(): boolean {
  const disabled = process.env.FITCHECK_DISABLE_READ_CACHE === '1';
  if (disabled) {
    const store = getStore();
    if (
      store.session.size > 0 ||
      store.quotaDisplay.size > 0 ||
      store.homeData.size > 0 ||
      store.memorySnapshot.size > 0 ||
      store.userLooks.size > 0
    ) {
      store.globalEpoch += 1;
      clearDataBuckets(store);
    }
  }
  return disabled;
}

function cloneValue<T>(value: T): T {
  return structuredClone(value);
}

function pruneExpiredMap(map: Map<string, number>, nowMs: number, maxEntries: number): void {
  for (const [k, exp] of map.entries()) {
    if (exp <= nowMs) {
      map.delete(k);
    }
  }
  while (map.size >= maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function bumpEpoch(map: Map<string, number>, key: string, fallbackBase: number): number {
  const next = (map.get(key) ?? fallbackBase) + 1;
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= READ_CACHE_MAX_EPOCH_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, next);
  return next;
}

export function captureGlobalEpoch(): number {
  return getStore().globalEpoch;
}

export function captureUserEpoch(userId: string): number {
  const store = getStore();
  return store.userEpochs.get(userId) ?? 0;
}

export function captureTokenEpoch(tokenHash: string): number {
  const store = getStore();
  return store.tokenEpochs.get(tokenHash) ?? 0;
}

export function isSessionTombstoned(tokenHash: string, nowMs: number = Date.now()): boolean {
  const store = getStore();
  const exp = store.sessionTombstones.get(tokenHash);
  if (exp === undefined) return false;
  if (exp <= nowMs) {
    store.sessionTombstones.delete(tokenHash);
    return false;
  }
  return true;
}

export function isUserDestroyedTombstoned(userId: string, nowMs: number = Date.now()): boolean {
  const store = getStore();
  const exp = store.userDestroyedTombstones.get(userId);
  if (exp === undefined) return false;
  if (exp <= nowMs) {
    store.userDestroyedTombstones.delete(userId);
    return false;
  }
  return true;
}

function canCommitUserWrite(
  store: ReadCacheStore,
  userId: string,
  nowMs: number,
  guard?: CacheWriteGuard,
): boolean {
  if (isUserDestroyedTombstoned(userId, nowMs)) return false;
  if (guard?.expectedUserEpoch !== undefined) {
    const current = store.userEpochs.get(userId) ?? 0;
    if (current !== guard.expectedUserEpoch) return false;
  }
  return true;
}

function removeUserTokenIndex(store: ReadCacheStore, userId: string, tokenHash: string): void {
  const bucket = store.userTokenHashes.get(userId);
  if (!bucket) return;
  bucket.delete(tokenHash);
  if (bucket.size === 0) {
    store.userTokenHashes.delete(userId);
  }
}

function evictExpiredOrOldest<T>(
  map: Map<string, CacheRecord<T>>,
  maxEntries: number,
  onEvict?: (key: string, entry: CacheRecord<T>) => void,
): void {
  while (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    const entry = map.get(oldestKey);
    map.delete(oldestKey);
    if (entry && onEvict) {
      onEvict(oldestKey, entry);
    }
  }
}

function getFromBucket<T>(
  map: Map<string, CacheRecord<T>>,
  key: string,
  userId: string,
  nowMs: number,
): T | null {
  if (isReadCacheGloballyDisabled()) return null;
  if (isUserDestroyedTombstoned(userId, nowMs)) {
    map.delete(key);
    return null;
  }
  const entry = map.get(key);
  if (!entry) return null;
  if (nowMs - entry.storedAtMs >= entry.ttlMs || nowMs < entry.storedAtMs) {
    map.delete(key);
    return null;
  }
  // Refresh LRU recency order.
  map.delete(key);
  map.set(key, entry);
  return cloneValue(entry.value);
}

function setInBucket<T>(
  map: Map<string, CacheRecord<T>>,
  key: string,
  value: T,
  nowMs: number,
  ttlMs: number = READ_CACHE_DEFAULT_TTL_MS,
  maxEntries: number = READ_CACHE_MAX_ENTRIES_PER_BUCKET,
  onEvict?: (evictedKey: string, entry: CacheRecord<T>) => void,
): void {
  if (isReadCacheGloballyDisabled()) return;
  if (ttlMs <= 0) return;
  if (map.has(key)) {
    map.delete(key);
  } else {
    evictExpiredOrOldest(map, maxEntries, onEvict);
  }
  map.set(key, {
    value: cloneValue(value),
    storedAtMs: nowMs,
    ttlMs,
  });
}

function deleteKeysWithUserPrefix<T>(map: Map<string, CacheRecord<T>>, userId: string): void {
  const prefix = `${userId}:`;
  for (const key of map.keys()) {
    if (key.startsWith(prefix)) {
      map.delete(key);
    }
  }
}

export function getCachedSession(
  tokenHash: string,
  nowMs: number = Date.now(),
): CachedSessionEntry | null {
  if (isReadCacheGloballyDisabled()) return null;
  const store = getStore();
  if (isSessionTombstoned(tokenHash, nowMs)) {
    invalidateSessionCacheByTokenHash(tokenHash, { tombstone: false });
    return null;
  }
  const entry = store.session.get(tokenHash);
  if (!entry) return null;

  if (
    isUserDestroyedTombstoned(entry.value.user.id, nowMs) ||
    nowMs - entry.storedAtMs >= entry.ttlMs ||
    nowMs < entry.storedAtMs ||
    entry.value.expiresAtMs <= nowMs
  ) {
    store.session.delete(tokenHash);
    removeUserTokenIndex(store, entry.value.user.id, tokenHash);
    return null;
  }

  store.session.delete(tokenHash);
  store.session.set(tokenHash, entry);
  return cloneValue(entry.value);
}

export function setCachedSession(
  tokenHash: string,
  user: PublicUser,
  expiresAtMs: number,
  nowMs: number = Date.now(),
  ttlMs: number = READ_CACHE_DEFAULT_TTL_MS,
  guard?: CacheWriteGuard,
): void {
  if (isReadCacheGloballyDisabled()) return;
  if (expiresAtMs <= nowMs || ttlMs <= 0) return;
  const store = getStore();
  if (isSessionTombstoned(tokenHash, nowMs)) return;
  if (guard?.expectedGlobalEpoch !== undefined && store.globalEpoch !== guard.expectedGlobalEpoch) {
    return;
  }
  if (guard?.expectedTokenEpoch !== undefined) {
    const currentTokEpoch = store.tokenEpochs.get(tokenHash) ?? 0;
    if (currentTokEpoch !== guard.expectedTokenEpoch) return;
  }
  if (!canCommitUserWrite(store, user.id, nowMs, guard)) return;

  const prev = store.session.get(tokenHash);
  if (prev && prev.value.user.id !== user.id) {
    removeUserTokenIndex(store, prev.value.user.id, tokenHash);
  }

  setInBucket(
    store.session,
    tokenHash,
    { user, expiresAtMs },
    nowMs,
    ttlMs,
    READ_CACHE_MAX_ENTRIES_PER_BUCKET,
    (evictedKey, evictedEntry) => {
      removeUserTokenIndex(store, evictedEntry.value.user.id, evictedKey);
    },
  );

  let hashes = store.userTokenHashes.get(user.id);
  if (!hashes) {
    hashes = new Set<string>();
    store.userTokenHashes.set(user.id, hashes);
  }
  hashes.add(tokenHash);
}

export function invalidateSessionCacheByTokenHash(
  tokenHash: string,
  options: { tombstone?: boolean; nowMs?: number } = {},
): void {
  if (!tokenHash) return;
  const store = getStore();
  const nowMs = options.nowMs ?? Date.now();
  bumpEpoch(store.tokenEpochs, tokenHash, 0);
  if (options.tombstone !== false) {
    pruneExpiredMap(store.sessionTombstones, nowMs, READ_CACHE_MAX_EPOCH_ENTRIES);
    store.sessionTombstones.set(tokenHash, nowMs + READ_CACHE_TOMBSTONE_TTL_MS);
  }
  const existing = store.session.get(tokenHash);
  store.session.delete(tokenHash);
  if (existing) {
    removeUserTokenIndex(store, existing.value.user.id, tokenHash);
  }
}

export function getCachedQuotaDisplay(
  userId: string,
  dayKey: string,
  nowMs: number = Date.now(),
): CachedQuotaUsage | null {
  return getFromBucket(getStore().quotaDisplay, `${userId}:${dayKey}`, userId, nowMs);
}

export function setCachedQuotaDisplay(
  userId: string,
  usage: CachedQuotaUsage,
  nowMs: number = Date.now(),
  ttlMs: number = READ_CACHE_DEFAULT_TTL_MS,
  guard?: CacheWriteGuard,
): void {
  const store = getStore();
  if (!canCommitUserWrite(store, userId, nowMs, guard)) return;
  setInBucket(store.quotaDisplay, `${userId}:${usage.dayKey}`, usage, nowMs, ttlMs);
}

export function getCachedHomeData(
  userId: string,
  dayKey: string,
  nowMs: number = Date.now(),
): HomePageData | null {
  return getFromBucket(getStore().homeData, `${userId}:${dayKey}`, userId, nowMs);
}

export function setCachedHomeData(
  userId: string,
  data: HomePageData,
  nowMs: number = Date.now(),
  ttlMs: number = READ_CACHE_DEFAULT_TTL_MS,
  guard?: CacheWriteGuard,
): void {
  const store = getStore();
  if (!canCommitUserWrite(store, userId, nowMs, guard)) return;
  setInBucket(store.homeData, `${userId}:${data.dayKey}`, data, nowMs, ttlMs);
}

export function getCachedMemorySnapshot(
  userId: string,
  nowMs: number = Date.now(),
): UserMemorySnapshot | null {
  return getFromBucket(getStore().memorySnapshot, userId, userId, nowMs);
}

export function setCachedMemorySnapshot(
  userId: string,
  snapshot: UserMemorySnapshot,
  nowMs: number = Date.now(),
  ttlMs: number = READ_CACHE_DEFAULT_TTL_MS,
  guard?: CacheWriteGuard,
): void {
  const store = getStore();
  if (!canCommitUserWrite(store, userId, nowMs, guard)) return;
  setInBucket(store.memorySnapshot, userId, snapshot, nowMs, ttlMs);
}

export function getCachedUserLooks(
  userId: string,
  nowMs: number = Date.now(),
): SerializedTryOnLook[] | null {
  return getFromBucket(getStore().userLooks, userId, userId, nowMs);
}

export function setCachedUserLooks(
  userId: string,
  looks: SerializedTryOnLook[],
  nowMs: number = Date.now(),
  ttlMs: number = READ_CACHE_DEFAULT_TTL_MS,
  guard?: CacheWriteGuard,
): void {
  const store = getStore();
  if (!canCommitUserWrite(store, userId, nowMs, guard)) return;
  setInBucket(store.userLooks, userId, looks, nowMs, ttlMs);
}

export function invalidateUserQuotaCache(userId: string): void {
  if (!userId) return;
  const store = getStore();
  bumpEpoch(store.userEpochs, userId, 0);
  deleteKeysWithUserPrefix(store.quotaDisplay, userId);
  deleteKeysWithUserPrefix(store.homeData, userId);
}

/**
 * Invalidates user page data caches (homeData, quotaDisplay, memorySnapshot, userLooks)
 * while keeping valid session caches intact (used by writes that do not alter PublicUser fields).
 */
export function invalidateUserDataCache(userId: string): void {
  if (!userId) return;
  const store = getStore();
  bumpEpoch(store.userEpochs, userId, 0);
  deleteKeysWithUserPrefix(store.homeData, userId);
  deleteKeysWithUserPrefix(store.quotaDisplay, userId);
  store.memorySnapshot.delete(userId);
  store.userLooks.delete(userId);
}

export function invalidateUserReadCache(userId: string): void {
  if (!userId) return;
  const store = getStore();
  store.globalEpoch += 1;
  invalidateUserDataCache(userId);

  const hashes = store.userTokenHashes.get(userId);
  if (hashes) {
    for (const tokenHash of hashes) {
      bumpEpoch(store.tokenEpochs, tokenHash, 0);
      store.session.delete(tokenHash);
    }
    store.userTokenHashes.delete(userId);
  }
}

export function markUserDestroyed(userId: string, nowMs: number = Date.now()): void {
  if (!userId) return;
  const store = getStore();
  pruneExpiredMap(store.userDestroyedTombstones, nowMs, READ_CACHE_MAX_EPOCH_ENTRIES);
  store.userDestroyedTombstones.set(userId, nowMs + READ_CACHE_TOMBSTONE_TTL_MS);

  const hashes = store.userTokenHashes.get(userId);
  if (hashes) {
    for (const tokenHash of hashes) {
      pruneExpiredMap(store.sessionTombstones, nowMs, READ_CACHE_MAX_EPOCH_ENTRIES);
      store.sessionTombstones.set(tokenHash, nowMs + READ_CACHE_TOMBSTONE_TTL_MS);
    }
  }
  invalidateUserReadCache(userId);
}

export function clearAllReadCaches(): void {
  const store = getStore();
  store.globalEpoch += 1;
  clearDataBuckets(store);
  store.userEpochs.clear();
  store.tokenEpochs.clear();
  store.sessionTombstones.clear();
  store.userDestroyedTombstones.clear();
}

export function getReadCacheStats(): {
  session: number;
  quotaDisplay: number;
  homeData: number;
  memorySnapshot: number;
  userLooks: number;
  userTokenIndexSize: number;
  sessionTombstones: number;
  userDestroyedTombstones: number;
} {
  const store = getStore();
  return {
    session: store.session.size,
    quotaDisplay: store.quotaDisplay.size,
    homeData: store.homeData.size,
    memorySnapshot: store.memorySnapshot.size,
    userLooks: store.userLooks.size,
    userTokenIndexSize: store.userTokenHashes.size,
    sessionTombstones: store.sessionTombstones.size,
    userDestroyedTombstones: store.userDestroyedTombstones.size,
  };
}
