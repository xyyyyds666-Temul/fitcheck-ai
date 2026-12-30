import type { FaceMaskStrategy } from './image-privacy';
import { clearPosterCutoutCaches } from './poster-cutout';
import type { PrivacyMode } from './profile-shared';

export const LOCAL_MEDIA_DB_NAME = 'fitcheck-local-media';
export const LOCAL_MEDIA_DB_VERSION = 1;
export const ACCOUNT_LIFECYCLE_CHANNEL = 'fitcheck-account-lifecycle';

export const LOCAL_MEDIA_STORES = ['avatars', 'garments', 'results'] as const;
export type LocalMediaStoreName = (typeof LOCAL_MEDIA_STORES)[number];

export interface LocalAvatarRecord {
  key: string;
  userId: string;
  mode: 'L2_BLUR_FACE' | 'L3_FULL_LOCAL';
  blob: Blob;
  width: number;
  height: number;
  headMaskRatio?: number;
  overlayTopBand?: boolean;
  maskStrategy?: FaceMaskStrategy;
  detectedFaceCount?: number;
  updatedAt: string;
}

export interface LocalGarmentRecord {
  key: string;
  userId: string;
  itemId: string;
  blob: Blob;
  updatedAt: string;
}

export interface LocalResultRecord {
  key: string;
  userId: string;
  lookId?: string;
  signature?: string;
  providerLabel?: string;
  usedByok?: boolean;
  slotSummary?: string;
  accessoryTip?: string | null;
  blob: Blob;
  updatedAt: string;
}

export type AccountLifecycleMessage =
  | { type: 'ACCOUNT_DESTROYING'; userId: string }
  | { type: 'ACCOUNT_DESTROY_ABORTED'; userId: string }
  | { type: 'ACCOUNT_DESTROYED'; userId: string }
  | { type: 'PRIVACY_TIER_CHANGED'; userId: string; privacyMode: PrivacyMode };

const activeConnections = new Set<IDBDatabase>();
const destroyingUserIds = new Set<string>();

/**
 * Sets or clears the module-level write barrier in the current tab without rebroadcasting.
 * Invoked by sibling tabs when receiving BroadcastChannel lifecycle messages.
 */
export function setLocalDestroyingBarrier(userId: string, active: boolean): void {
  if (active) {
    destroyingUserIds.add(userId);
  } else {
    destroyingUserIds.delete(userId);
  }
}

export function markUserMediaDestroying(userId: string): void {
  setLocalDestroyingBarrier(userId, true);
  broadcastAccountLifecycle({ type: 'ACCOUNT_DESTROYING', userId });
}

export function unmarkUserMediaDestroying(userId: string): void {
  setLocalDestroyingBarrier(userId, false);
  broadcastAccountLifecycle({ type: 'ACCOUNT_DESTROY_ABORTED', userId });
}

export function isUserMediaDestroying(userId: string): boolean {
  return destroyingUserIds.has(userId);
}

export function broadcastAccountLifecycle(msg: AccountLifecycleMessage): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(ACCOUNT_LIFECYCLE_CHANNEL);
    channel.postMessage(msg);
    channel.close();
  } catch {
    // Ignore environments where BroadcastChannel is unavailable.
  }
}

function assertNotDestroying(userId: string): void {
  if (destroyingUserIds.has(userId)) {
    throw new Error('账号正在执行销毁清理，已拦截新的本地媒体写入');
  }
}

function ensureIndexedDbSupported(): IDBFactory {
  if (typeof indexedDB === 'undefined') {
    throw new Error('当前环境不支持浏览器 IndexedDB 本地隐私存储');
  }
  return indexedDB;
}

function trackConnection(db: IDBDatabase): void {
  activeConnections.add(db);
  db.onversionchange = () => {
    try {
      db.close();
    } finally {
      activeConnections.delete(db);
    }
  };
}

export function closeAllActiveLocalMediaConnections(): void {
  for (const db of [...activeConnections]) {
    try {
      db.close();
    } finally {
      activeConnections.delete(db);
    }
  }
}

function closeConnection(db: IDBDatabase): void {
  try {
    db.close();
  } finally {
    activeConnections.delete(db);
  }
}

export function openLocalMediaDb(): Promise<IDBDatabase> {
  const idb = ensureIndexedDbSupported();
  return new Promise((resolve, reject) => {
    let settled = false;
    const req = idb.open(LOCAL_MEDIA_DB_NAME, LOCAL_MEDIA_DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      for (const storeName of LOCAL_MEDIA_STORES) {
        if (!db.objectStoreNames.contains(storeName)) {
          const store = db.createObjectStore(storeName, { keyPath: 'key' });
          store.createIndex('by_user', 'userId', { unique: false });
        }
      }
    };

    req.onsuccess = () => {
      if (settled) {
        req.result.close();
        return;
      }
      settled = true;
      const db = req.result;
      trackConnection(db);
      resolve(db);
    };

    req.onerror = () => {
      if (settled) return;
      settled = true;
      reject(req.error ?? new Error('无法打开本地 IndexedDB 隐私数据库'));
    };

    req.onblocked = () => {
      if (settled) return;
      settled = true;
      reject(new Error('本地隐私数据库被其他未关闭标签页占用阻塞，请关闭其他标签页后重试'));
    };
  });
}

async function runTransaction<T>(
  storeNames: LocalMediaStoreName | readonly LocalMediaStoreName[],
  mode: IDBTransactionMode,
  executor: (tx: IDBTransaction, setResult: (val: T) => void) => void,
  initialValue: T,
): Promise<T> {
  const db = await openLocalMediaDb();
  return new Promise<T>((resolve, reject) => {
    let result: T = initialValue;
    let settled = false;

    const finishError = (err: unknown) => {
      if (settled) return;
      settled = true;
      closeConnection(db);
      reject(err instanceof Error ? err : new Error('本地 IndexedDB 事务执行失败'));
    };

    let tx: IDBTransaction;
    try {
      tx = db.transaction(
        typeof storeNames === 'string' ? storeNames : [...storeNames],
        mode,
      );
    } catch (err) {
      finishError(err);
      return;
    }

    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      closeConnection(db);
      resolve(result);
    };
    tx.onerror = () => {
      finishError(tx.error ?? new Error('本地 IndexedDB 读写错误'));
    };
    tx.onabort = () => {
      finishError(tx.error ?? new Error('本地 IndexedDB 事务被中止'));
    };

    try {
      executor(tx, val => {
        result = val;
      });
    } catch (err) {
      try {
        tx.abort();
      } catch {
        // Ignore secondary abort errors.
      }
      finishError(err);
    }
  });
}

function buildAvatarKey(userId: string): string {
  return `avatar:${userId}`;
}

export function buildGarmentThumbKey(userId: string, itemId: string): string {
  return `garment:${userId}:${itemId}`;
}

export async function saveLocalAvatar(
  userId: string,
  input: {
    mode: 'L2_BLUR_FACE' | 'L3_FULL_LOCAL';
    blob: Blob;
    width: number;
    height: number;
    headMaskRatio?: number;
    overlayTopBand?: boolean;
    maskStrategy?: FaceMaskStrategy;
    detectedFaceCount?: number;
  },
): Promise<LocalAvatarRecord> {
  assertNotDestroying(userId);

  const record: LocalAvatarRecord = {
    key: buildAvatarKey(userId),
    userId,
    mode: input.mode,
    blob: input.blob,
    width: input.width,
    height: input.height,
    headMaskRatio: input.headMaskRatio,
    overlayTopBand: input.overlayTopBand,
    maskStrategy: input.maskStrategy,
    detectedFaceCount: input.detectedFaceCount,
    updatedAt: new Date().toISOString(),
  };

  await runTransaction<void>(
    'avatars',
    'readwrite',
    tx => {
      assertNotDestroying(userId);
      tx.objectStore('avatars').put(record);
    },
    undefined,
  );

  return record;
}

export async function getLocalAvatar(userId: string): Promise<LocalAvatarRecord | null> {
  if (typeof indexedDB === 'undefined') return null;
  return runTransaction<LocalAvatarRecord | null>(
    'avatars',
    'readonly',
    (tx, setResult) => {
      const req = tx.objectStore('avatars').get(buildAvatarKey(userId));
      req.onsuccess = () => {
        setResult((req.result as LocalAvatarRecord | undefined) ?? null);
      };
    },
    null,
  );
}

export async function deleteLocalAvatar(userId: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await runTransaction<void>(
    'avatars',
    'readwrite',
    tx => {
      tx.objectStore('avatars').delete(buildAvatarKey(userId));
    },
    undefined,
  );
}

export async function saveLocalGarmentThumb(
  userId: string,
  itemId: string,
  blob: Blob,
): Promise<LocalGarmentRecord> {
  assertNotDestroying(userId);

  const record: LocalGarmentRecord = {
    key: buildGarmentThumbKey(userId, itemId),
    userId,
    itemId,
    blob,
    updatedAt: new Date().toISOString(),
  };

  await runTransaction<void>(
    'garments',
    'readwrite',
    tx => {
      assertNotDestroying(userId);
      tx.objectStore('garments').put(record);
    },
    undefined,
  );

  return record;
}

export async function listLocalGarmentThumbs(userId: string): Promise<LocalGarmentRecord[]> {
  if (typeof indexedDB === 'undefined') return [];
  return runTransaction<LocalGarmentRecord[]>(
    'garments',
    'readonly',
    (tx, setResult) => {
      const index = tx.objectStore('garments').index('by_user');
      const req = index.getAll(IDBKeyRange.only(userId));
      req.onsuccess = () => {
        setResult((req.result as LocalGarmentRecord[] | undefined) ?? []);
      };
    },
    [],
  );
}

export async function deleteLocalGarmentThumb(userId: string, itemId: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await runTransaction<void>(
    'garments',
    'readwrite',
    tx => {
      tx.objectStore('garments').delete(buildGarmentThumbKey(userId, itemId));
    },
    undefined,
  );
}

export function buildTryOnResultKey(userId: string, signature: string): string {
  return `tryon:${userId}:${signature}`;
}

export async function saveLocalTryOnResult(
  userId: string,
  input: {
    signature: string;
    blob: Blob;
    providerLabel?: string;
    usedByok?: boolean;
    slotSummary?: string;
    accessoryTip?: string | null;
  },
): Promise<LocalResultRecord> {
  assertNotDestroying(userId);

  const record: LocalResultRecord = {
    key: buildTryOnResultKey(userId, input.signature),
    userId,
    signature: input.signature,
    providerLabel: input.providerLabel,
    usedByok: input.usedByok,
    slotSummary: input.slotSummary,
    accessoryTip: input.accessoryTip ?? null,
    blob: input.blob,
    updatedAt: new Date().toISOString(),
  };

  await runTransaction<void>(
    'results',
    'readwrite',
    tx => {
      assertNotDestroying(userId);
      tx.objectStore('results').put(record);
    },
    undefined,
  );

  return record;
}

export async function listLocalTryOnResults(userId: string): Promise<LocalResultRecord[]> {
  if (typeof indexedDB === 'undefined') return [];
  const rows = await runTransaction<LocalResultRecord[]>(
    'results',
    'readonly',
    (tx, setResult) => {
      const index = tx.objectStore('results').index('by_user');
      const req = index.getAll(IDBKeyRange.only(userId));
      req.onsuccess = () => {
        setResult((req.result as LocalResultRecord[] | undefined) ?? []);
      };
    },
    [],
  );
  return rows.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

export async function deleteLocalTryOnResult(userId: string, key: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  if (!key.startsWith(`tryon:${userId}:`)) return;
  await runTransaction<void>(
    'results',
    'readwrite',
    tx => {
      tx.objectStore('results').delete(key);
    },
    undefined,
  );
}

export async function countUserLocalMediaRecords(userId: string): Promise<number> {
  if (typeof indexedDB === 'undefined') return 0;
  return runTransaction<number>(
    LOCAL_MEDIA_STORES,
    'readonly',
    (tx, setResult) => {
      let sum = 0;
      for (const storeName of LOCAL_MEDIA_STORES) {
        const idx = tx.objectStore(storeName).index('by_user');
        const countReq = idx.count(IDBKeyRange.only(userId));
        countReq.onsuccess = () => {
          sum += countReq.result;
          setResult(sum);
        };
      }
    },
    0,
  );
}

async function countAllLocalMediaRecords(): Promise<number> {
  if (typeof indexedDB === 'undefined') return 0;
  return runTransaction<number>(
    LOCAL_MEDIA_STORES,
    'readonly',
    (tx, setResult) => {
      let sum = 0;
      for (const storeName of LOCAL_MEDIA_STORES) {
        const countReq = tx.objectStore(storeName).count();
        countReq.onsuccess = () => {
          sum += countReq.result;
          setResult(sum);
        };
      }
    },
    0,
  );
}

/**
 * Purges all IndexedDB media entries belonging to `userId` across avatars, garments, and results,
 * verifies zero residual records for `userId` (fail-closed), and deletes the entire IndexedDB shell
 * ONLY if no other user accounts have local media stored on this shared browser.
 */
export async function purgeUserLocalMediaVerified(userId: string): Promise<{
  purgedUserRecords: boolean;
  deletedEmptyDatabase: boolean;
}> {
  clearPosterCutoutCaches();
  if (typeof indexedDB === 'undefined') {
    clearScopedWebStorage(userId, true);
    return { purgedUserRecords: true, deletedEmptyDatabase: false };
  }

  closeAllActiveLocalMediaConnections();

  await runTransaction<void>(
    LOCAL_MEDIA_STORES,
    'readwrite',
    tx => {
      for (const storeName of LOCAL_MEDIA_STORES) {
        const store = tx.objectStore(storeName);
        const idx = store.index('by_user');
        const keyReq = idx.getAllKeys(IDBKeyRange.only(userId));
        keyReq.onsuccess = () => {
          for (const primaryKey of keyReq.result) {
            store.delete(primaryKey);
          }
        };
      }
    },
    undefined,
  );

  // Post-purge verification: fail closed if any record for this user survived.
  const residualForUser = await countUserLocalMediaRecords(userId);
  if (residualForUser > 0) {
    throw new Error('本机浏览器隐私照片未能完全清空，已中止账号销毁以允许安全重试');
  }

  // Clear scoped Web Storage keys for this user (plus any legacy unscoped keys if DB is now empty).
  const remainingAllUsers = await countAllLocalMediaRecords();
  clearScopedWebStorage(userId, remainingAllUsers === 0);

  let deletedEmptyDatabase = false;
  if (remainingAllUsers === 0) {
    closeAllActiveLocalMediaConnections();
    deletedEmptyDatabase = await new Promise<boolean>(resolve => {
      const delReq = indexedDB.deleteDatabase(LOCAL_MEDIA_DB_NAME);
      const timer = setTimeout(() => resolve(false), 1200);
      delReq.onsuccess = () => {
        clearTimeout(timer);
        resolve(true);
      };
      delReq.onerror = () => {
        clearTimeout(timer);
        resolve(false);
      };
      delReq.onblocked = () => {
        // All 3 stores are already verified 100% empty above, so no user media remains even if shell drop is deferred.
        clearTimeout(timer);
        resolve(false);
      };
    });
  }

  return {
    purgedUserRecords: true,
    deletedEmptyDatabase,
  };
}

function clearScopedWebStorage(userId: string, clearGlobalKeys: boolean): void {
  const userPrefix = `fitcheck:${userId}:`;
  try {
    if (typeof localStorage !== 'undefined') {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(userPrefix) || (clearGlobalKeys && key.startsWith('fitcheck:'))) {
          localStorage.removeItem(key);
        }
      }
    }
    if (typeof sessionStorage !== 'undefined') {
      for (const key of Object.keys(sessionStorage)) {
        if (key.startsWith(userPrefix) || (clearGlobalKeys && key.startsWith('fitcheck:'))) {
          sessionStorage.removeItem(key);
        }
      }
    }
  } catch {
    // Ignore storage access errors in strict privacy modes.
  }
}

export interface KeyValueStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function resolveDefaultStorage(): KeyValueStorageLike | null {
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage;
    }
  } catch {
    // Ignore restricted environments.
  }
  return null;
}

function buildPendingAvatarCleanupKey(userId: string): string {
  return `fitcheck:${userId}:pending-avatar-cleanup`;
}

export function setPendingAvatarCleanupMarker(
  userId: string,
  targetMode: PrivacyMode,
  storage: KeyValueStorageLike | null = resolveDefaultStorage(),
): void {
  if (!storage || !userId) return;
  try {
    storage.setItem(
      buildPendingAvatarCleanupKey(userId),
      JSON.stringify({
        targetMode,
        updatedAt: new Date().toISOString(),
      }),
    );
  } catch {
    // Ignore quota/storage errors.
  }
}

export function getPendingAvatarCleanupMarker(
  userId: string,
  storage: KeyValueStorageLike | null = resolveDefaultStorage(),
): PrivacyMode | null {
  if (!storage || !userId) return null;
  try {
    const raw = storage.getItem(buildPendingAvatarCleanupKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { targetMode?: unknown };
    if (
      parsed?.targetMode === 'L1_PRESET' ||
      parsed?.targetMode === 'L2_BLUR_FACE' ||
      parsed?.targetMode === 'L3_FULL_LOCAL'
    ) {
      return parsed.targetMode;
    }
  } catch {
    // Ignore malformed marker.
  }
  return null;
}

export function clearPendingAvatarCleanupMarker(
  userId: string,
  storage: KeyValueStorageLike | null = resolveDefaultStorage(),
): void {
  if (!storage || !userId) return;
  try {
    storage.removeItem(buildPendingAvatarCleanupKey(userId));
  } catch {
    // Ignore storage access errors.
  }
}

export function isAvatarIncompatibleWithPrivacyMode(
  avatar: Pick<LocalAvatarRecord, 'mode' | 'maskStrategy'>,
  activeMode: PrivacyMode,
): boolean {
  if (activeMode === 'L1_PRESET') {
    return true;
  }
  if (activeMode === 'L2_BLUR_FACE') {
    return (
      avatar.mode === 'L3_FULL_LOCAL' ||
      !avatar.maskStrategy ||
      avatar.maskStrategy === 'none'
    );
  }
  return false;
}

function isStricterPrivacyMode(candidate: PrivacyMode, baseline: PrivacyMode): boolean {
  const rank: Record<PrivacyMode, number> = {
    L1_PRESET: 1,
    L2_BLUR_FACE: 2,
    L3_FULL_LOCAL: 3,
  };
  return rank[candidate] < rank[baseline];
}

export interface ReconcileAvatarDeps {
  readAvatar?: (userId: string) => Promise<LocalAvatarRecord | null>;
  removeAvatar?: (userId: string) => Promise<void>;
  storage?: KeyValueStorageLike | null;
  fetchImpl?: typeof fetch;
}

/**
 * Reconciles stored local avatar against the account's active server privacy tier
 * (plus any recoverable pending-cleanup marker left behind by a tab close or network drop).
 * Safe to invoke on every page mount (e.g. Navbar / Profile) independent of component rendering.
 */
export async function reconcileLocalAvatarWithPrivacyMode(
  userId: string,
  activeMode: PrivacyMode,
  deps: ReconcileAvatarDeps = {},
): Promise<{
  storedAvatar: LocalAvatarRecord | null;
  purgedIncompatiblePhoto: boolean;
  purgedLegacyL2: boolean;
}> {
  const readAvatar = deps.readAvatar ?? getLocalAvatar;
  const removeAvatar = deps.removeAvatar ?? deleteLocalAvatar;
  const storage = deps.storage !== undefined ? deps.storage : resolveDefaultStorage();

  let effectiveMode: PrivacyMode = activeMode;
  let authoritativeModeConfirmed = true;
  const pendingMarker = getPendingAvatarCleanupMarker(userId, storage);

  // If a stricter downgrade marker exists while the page passed a looser `activeMode` (e.g. BFCache / stale SSR snapshot),
  // query `/api/auth/me` to confirm the authoritative server privacy tier before clearing the pending marker.
  if (pendingMarker && isStricterPrivacyMode(pendingMarker, activeMode)) {
    const fetchFn =
      deps.fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch : null);
    if (fetchFn) {
      try {
        const meRes = await fetchFn('/api/auth/me', {
          method: 'GET',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        });
        const meJson = (await meRes.json().catch(() => ({}))) as {
          user?: { id?: string; privacyMode?: PrivacyMode };
        };
        if (
          meRes.ok &&
          meJson.user?.id === userId &&
          (meJson.user.privacyMode === 'L1_PRESET' ||
            meJson.user.privacyMode === 'L2_BLUR_FACE' ||
            meJson.user.privacyMode === 'L3_FULL_LOCAL')
        ) {
          effectiveMode = meJson.user.privacyMode;
        } else {
          authoritativeModeConfirmed = false;
        }
      } catch {
        authoritativeModeConfirmed = false;
      }
    } else {
      authoritativeModeConfirmed = false;
    }
  }

  const stored = await readAvatar(userId);
  if (!stored) {
    if (authoritativeModeConfirmed) {
      clearPendingAvatarCleanupMarker(userId, storage);
    }
    return {
      storedAvatar: null,
      purgedIncompatiblePhoto: false,
      purgedLegacyL2: false,
    };
  }

  if (!isAvatarIncompatibleWithPrivacyMode(stored, effectiveMode)) {
    if (authoritativeModeConfirmed) {
      clearPendingAvatarCleanupMarker(userId, storage);
    }
    return {
      storedAvatar: stored,
      purgedIncompatiblePhoto: false,
      purgedLegacyL2: false,
    };
  }

  const isLegacyL2 =
    effectiveMode === 'L2_BLUR_FACE' &&
    stored.mode === 'L2_BLUR_FACE' &&
    (!stored.maskStrategy || stored.maskStrategy === 'none');

  setPendingAvatarCleanupMarker(userId, effectiveMode, storage);
  await removeAvatar(userId);
  const verifyGone = await readAvatar(userId);
  if (verifyGone !== null) {
    throw new Error('本机旧照片记录仍被占用未释放');
  }

  clearPendingAvatarCleanupMarker(userId, storage);
  return {
    storedAvatar: null,
    purgedIncompatiblePhoto: true,
    purgedLegacyL2: isLegacyL2,
  };
}

export interface PrivacyTierTransitionOptions {
  userId: string;
  prevMode: PrivacyMode;
  nextMode: PrivacyMode;
  prevManualPresetId: string | null;
  explicitPresetId?: string | null;
  fetchImpl?: typeof fetch;
  readAvatar?: (userId: string) => Promise<LocalAvatarRecord | null>;
  removeAvatar?: (userId: string) => Promise<void>;
  storage?: KeyValueStorageLike | null;
}

export type PrivacyTierTransitionResult =
  | {
      ok: true;
      privacyMode: PrivacyMode;
      purgedIncompatiblePhoto: boolean;
      presetAvatarId: string | null;
      presetAvatarLocked: boolean;
      presetPersisted: boolean;
    }
  | {
      ok: false;
      privacyMode: PrivacyMode;
      rolledBack: boolean;
      errorMessage: string;
    };

/**
 * Component-independent transaction for switching privacy tiers (`L3 -> L1`, `L3 -> L2`, etc.):
 * - Never aborts mid-flight even if the originating React component unmounts during navigation!
 * - Records a recoverable pending-cleanup marker in storage BEFORE mutating server state,
 *   so closing the browser or losing connectivity mid-request leaves recoverable state.
 * - Verifies physical deletion of higher-exposure local photos BEFORE reporting completion.
 */
export async function executePrivacyTierTransition(
  options: PrivacyTierTransitionOptions,
): Promise<PrivacyTierTransitionResult> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const readAvatar = options.readAvatar ?? getLocalAvatar;
  const removeAvatar = options.removeAvatar ?? deleteLocalAvatar;
  const storage = options.storage !== undefined ? options.storage : resolveDefaultStorage();
  const { userId, prevMode, nextMode, prevManualPresetId, explicitPresetId } = options;
  const hasExplicitPresetChange = explicitPresetId !== undefined;

  let preflightStored: LocalAvatarRecord | null = null;
  try {
    preflightStored = await readAvatar(userId);
  } catch {
    if (nextMode === 'L1_PRESET' || nextMode === 'L2_BLUR_FACE') {
      return {
        ok: false,
        privacyMode: prevMode,
        rolledBack: true,
        errorMessage:
          '本机隐私数据库暂时被其他标签页阻塞无法核验旧照片，已中止切换隐私档位，请关闭其他标签页后重试',
      };
    }
  }

  const mightRequirePurge = nextMode === 'L1_PRESET' || nextMode === 'L2_BLUR_FACE';
  if (mightRequirePurge) {
    setPendingAvatarCleanupMarker(userId, nextMode, storage);
  }

  const patchBody: Record<string, unknown> = {
    privacyMode: nextMode,
  };
  if (hasExplicitPresetChange) {
    patchBody.presetAvatarId = explicitPresetId;
  }

  let response: Response;
  let data: {
    message?: string;
    privacyMode?: PrivacyMode;
    presetAvatarId?: string | null;
    presetAvatarLocked?: boolean;
    presetPersisted?: boolean;
  };

  try {
    response = await fetchFn('/api/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patchBody),
    });
    data = (await response.json().catch(() => ({}))) as typeof data;
  } catch {
    // Network drop: server commit outcome is unknown; if preflight had incompatible photo, keep pending marker
    // so next online mount reconciles against real server `user.privacyMode`!
    if (!preflightStored || !isAvatarIncompatibleWithPrivacyMode(preflightStored, nextMode)) {
      clearPendingAvatarCleanupMarker(userId, storage);
    }
    return {
      ok: false,
      privacyMode: prevMode,
      rolledBack: false,
      errorMessage: '网络异常，隐私设置同步未确认完成',
    };
  }

  if (!response.ok || !data.privacyMode) {
    if (!preflightStored || !isAvatarIncompatibleWithPrivacyMode(preflightStored, prevMode)) {
      clearPendingAvatarCleanupMarker(userId, storage);
    }
    return {
      ok: false,
      privacyMode: prevMode,
      rolledBack: true,
      errorMessage: data.message ?? '隐私设置同步失败，未修改任何本机照片',
    };
  }

  const committedMode = data.privacyMode;
  let purgedIncompatiblePhoto = false;

  try {
    const realStored = (await readAvatar(userId)) ?? preflightStored;
    const mustPurgeLocal = Boolean(
      realStored && isAvatarIncompatibleWithPrivacyMode(realStored, committedMode),
    );

    if (mustPurgeLocal) {
      await removeAvatar(userId);
      const verifyGone = await readAvatar(userId);
      if (verifyGone !== null) {
        throw new Error('本机旧照片记录仍未释放');
      }
      purgedIncompatiblePhoto = true;
    }

    if (mustPurgeLocal || committedMode !== 'L3_FULL_LOCAL') {
      clearPosterCutoutCaches();
    }
    clearPendingAvatarCleanupMarker(userId, storage);
  } catch {
    let rollbackSucceeded = false;
    try {
      const rbRes = await fetchFn('/api/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          privacyMode: prevMode,
          presetAvatarId: prevManualPresetId,
        }),
      });
      rollbackSucceeded = rbRes.ok;
    } catch {
      rollbackSucceeded = false;
    }

    if (rollbackSucceeded) {
      if (!preflightStored || !isAvatarIncompatibleWithPrivacyMode(preflightStored, prevMode)) {
        clearPendingAvatarCleanupMarker(userId, storage);
      }
      return {
        ok: false,
        privacyMode: prevMode,
        rolledBack: true,
        errorMessage:
          '本机旧照片被占用无法安全清除，已中止切换并成功回滚至原隐私档位，请关闭其他标签页后重试',
      };
    }

    // Keep pending cleanup marker so the next load/reconcile finishes wiping the residual photo!
    setPendingAvatarCleanupMarker(userId, committedMode, storage);
    return {
      ok: false,
      privacyMode: committedMode,
      rolledBack: false,
      errorMessage:
        '服务端隐私档位已变更，但本机旧照片清理与自动回滚均未成功，请关闭其他标签页后点击「清除本机缓存照片」或刷新页面对齐',
    };
  }

  broadcastAccountLifecycle({
    type: 'PRIVACY_TIER_CHANGED',
    userId,
    privacyMode: committedMode,
  });

  return {
    ok: true,
    privacyMode: committedMode,
    purgedIncompatiblePhoto,
    presetAvatarId: data.presetAvatarId ?? null,
    presetAvatarLocked: Boolean(data.presetAvatarLocked),
    presetPersisted: Boolean(data.presetPersisted),
  };
}

export interface VerifiedAccountDestroyOptions {
  expectedUserId: string;
  confirmText: string;
  fetchImpl?: typeof fetch;
  purgeLocalMedia?: (userId: string) => Promise<unknown>;
  onLocalPurged?: () => void;
}

export type VerifiedAccountDestroyResult =
  | { ok: true; destroyedUserId: string }
  | {
      ok: false;
      code: 'IDENTITY_MISMATCH' | 'SESSION_EXPIRED' | 'LOCAL_PURGE_FAILED' | 'SERVER_DESTROY_FAILED';
      localPurged: boolean;
      errorMessage: string;
    };

/**
 * Verifies current active session identity BEFORE touching local IndexedDB media,
 * preventing cross-tab account-switch mismatches where local cleanup targets Account A
 * while server destruction targets newly logged-in Account B.
 */
export async function executeVerifiedAccountDestroy(
  options: VerifiedAccountDestroyOptions,
): Promise<VerifiedAccountDestroyResult> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const purgeLocal = options.purgeLocalMedia ?? purgeUserLocalMediaVerified;
  const { expectedUserId, confirmText } = options;

  // Step 1: Pre-flight active session identity verification BEFORE deleting any local data.
  let meRes: Response;
  try {
    meRes = await fetchFn('/api/auth/me', {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
  } catch {
    return {
      ok: false,
      code: 'SERVER_DESTROY_FAILED',
      localPurged: false,
      errorMessage: '网络连接异常，无法核对当前登录账号身份，未修改任何本机数据，请检查网络后重试',
    };
  }

  if (meRes.status === 401) {
    return {
      ok: false,
      code: 'SESSION_EXPIRED',
      localPurged: false,
      errorMessage: '当前登录会话已过期或已在其他标签页退出，已中止销毁操作，请重新登录后再试',
    };
  }

  const meData = (await meRes.json().catch(() => ({}))) as {
    user?: { id?: string; username?: string };
  };
  if (!meRes.ok || !meData.user?.id) {
    return {
      ok: false,
      code: 'SERVER_DESTROY_FAILED',
      localPurged: false,
      errorMessage: '无法核对当前登录身份，为保护本机数据已中止销毁操作，请稍后重试',
    };
  }

  if (meData.user.id !== expectedUserId) {
    return {
      ok: false,
      code: 'IDENTITY_MISMATCH',
      localPurged: false,
      errorMessage: `检测到浏览器当前登录账号已切换为「${meData.user.username ?? '其他账号'}」，与本页确认对象不一致！已安全中止，未删除任何账号数据，请刷新页面重新确认`,
    };
  }

  // Step 2: Identity confirmed -> lock write barrier and purge ONLY `expectedUserId`'s local media.
  markUserMediaDestroying(expectedUserId);
  try {
    await purgeLocal(expectedUserId);
    options.onLocalPurged?.();
  } catch (err) {
    unmarkUserMediaDestroying(expectedUserId);
    return {
      ok: false,
      code: 'LOCAL_PURGE_FAILED',
      localPurged: false,
      errorMessage:
        err instanceof Error
          ? `本机照片清理受阻：${err.message}（服务端账号尚未注销，可关闭其他标签页后安全重试）`
          : '本机浏览器 IndexedDB 清理失败，服务端账号尚未注销，请重试',
    };
  }

  // Step 3: Request server account destruction with explicit `expectedUserId` assertion.
  try {
    const destroyRes = await fetchFn('/api/auth/destroy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        confirmText: confirmText.trim(),
        expectedUserId,
      }),
    });

    const destroyData = (await destroyRes.json().catch(() => ({}))) as {
      message?: string;
      destroyedUserId?: string;
    };

    if (!destroyRes.ok) {
      unmarkUserMediaDestroying(expectedUserId);
      return {
        ok: false,
        code: destroyRes.status === 409 ? 'IDENTITY_MISMATCH' : 'SERVER_DESTROY_FAILED',
        localPurged: true,
        errorMessage: `${destroyData.message ?? '服务端销毁请求失败'}（本机属于原账号的照片已安全清空）`,
      };
    }

    broadcastAccountLifecycle({
      type: 'ACCOUNT_DESTROYED',
      userId: expectedUserId,
    });

    return {
      ok: true,
      destroyedUserId: destroyData.destroyedUserId ?? expectedUserId,
    };
  } catch {
    unmarkUserMediaDestroying(expectedUserId);
    return {
      ok: false,
      code: 'SERVER_DESTROY_FAILED',
      localPurged: true,
      errorMessage: '网络连接异常（本机浏览器照片已提前清空，请点击确认重试注销服务端账号）',
    };
  }
}
