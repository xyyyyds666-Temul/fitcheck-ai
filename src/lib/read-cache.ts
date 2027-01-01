import type { PublicUser } from './auth';
import type { SerializedGarmentAnalysis } from './analyze';
import type { SerializedTryOnLook } from './looks-shared';
import type { UserMemorySnapshot } from './profile-shared';
import type { QuotaSummary } from './quota';

export const READ_CACHE_DEFAULT_TTL_MS = 15_000;
export const READ_CACHE_MAX_ENTRIES_PER_BUCKET = 200;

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
    };
  }
  return globalForReadCache.fitcheckReadCacheStore;
}

export function isReadCacheGloballyDisabled(): boolean {
  return process.env.FITCHECK_DISABLE_READ_CACHE === '1';
}

function cloneValue<T>(value: T): T {
  return structuredClone(value);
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
  nowMs: number,
): T | null {
  if (isReadCacheGloballyDisabled()) return null;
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
  const entry = store.session.get(tokenHash);
  if (!entry) return null;

  if (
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
): void {
  if (isReadCacheGloballyDisabled()) return;
  if (expiresAtMs <= nowMs || ttlMs <= 0) return;
  const store = getStore();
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

export function invalidateSessionCacheByTokenHash(tokenHash: string): void {
  if (!tokenHash) return;
  const store = getStore();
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
  return getFromBucket(getStore().quotaDisplay, `${userId}:${dayKey}`, nowMs);
}

export function setCachedQuotaDisplay(
  userId: string,
  usage: CachedQuotaUsage,
  nowMs: number = Date.now(),
  ttlMs: number = READ_CACHE_DEFAULT_TTL_MS,
): void {
  setInBucket(getStore().quotaDisplay, `${userId}:${usage.dayKey}`, usage, nowMs, ttlMs);
}

export function getCachedHomeData(
  userId: string,
  dayKey: string,
  nowMs: number = Date.now(),
): HomePageData | null {
  return getFromBucket(getStore().homeData, `${userId}:${dayKey}`, nowMs);
}

export function setCachedHomeData(
  userId: string,
  data: HomePageData,
  nowMs: number = Date.now(),
  ttlMs: number = READ_CACHE_DEFAULT_TTL_MS,
): void {
  setInBucket(getStore().homeData, `${userId}:${data.dayKey}`, data, nowMs, ttlMs);
}

export function getCachedMemorySnapshot(
  userId: string,
  nowMs: number = Date.now(),
): UserMemorySnapshot | null {
  return getFromBucket(getStore().memorySnapshot, userId, nowMs);
}

export function setCachedMemorySnapshot(
  userId: string,
  snapshot: UserMemorySnapshot,
  nowMs: number = Date.now(),
  ttlMs: number = READ_CACHE_DEFAULT_TTL_MS,
): void {
  setInBucket(getStore().memorySnapshot, userId, snapshot, nowMs, ttlMs);
}

export function getCachedUserLooks(
  userId: string,
  nowMs: number = Date.now(),
): SerializedTryOnLook[] | null {
  return getFromBucket(getStore().userLooks, userId, nowMs);
}

export function setCachedUserLooks(
  userId: string,
  looks: SerializedTryOnLook[],
  nowMs: number = Date.now(),
  ttlMs: number = READ_CACHE_DEFAULT_TTL_MS,
): void {
  setInBucket(getStore().userLooks, userId, looks, nowMs, ttlMs);
}

export function invalidateUserQuotaCache(userId: string): void {
  if (!userId) return;
  const store = getStore();
  deleteKeysWithUserPrefix(store.quotaDisplay, userId);
  deleteKeysWithUserPrefix(store.homeData, userId);
}

export function invalidateUserReadCache(userId: string): void {
  if (!userId) return;
  const store = getStore();
  deleteKeysWithUserPrefix(store.homeData, userId);
  deleteKeysWithUserPrefix(store.quotaDisplay, userId);
  store.memorySnapshot.delete(userId);
  store.userLooks.delete(userId);

  const hashes = store.userTokenHashes.get(userId);
  if (hashes) {
    for (const tokenHash of hashes) {
      store.session.delete(tokenHash);
    }
    store.userTokenHashes.delete(userId);
  }
}

export function clearAllReadCaches(): void {
  const store = getStore();
  store.session.clear();
  store.userTokenHashes.clear();
  store.quotaDisplay.clear();
  store.homeData.clear();
  store.memorySnapshot.clear();
  store.userLooks.clear();
}

export function getReadCacheStats(): {
  session: number;
  quotaDisplay: number;
  homeData: number;
  memorySnapshot: number;
  userLooks: number;
  userTokenIndexSize: number;
} {
  const store = getStore();
  return {
    session: store.session.size,
    quotaDisplay: store.quotaDisplay.size,
    homeData: store.homeData.size,
    memorySnapshot: store.memorySnapshot.size,
    userLooks: store.userLooks.size,
    userTokenIndexSize: store.userTokenHashes.size,
  };
}
