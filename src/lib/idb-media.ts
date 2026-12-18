import type { FaceMaskStrategy } from './image-privacy';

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
  blob: Blob;
  updatedAt: string;
}

export type AccountLifecycleMessage =
  | { type: 'ACCOUNT_DESTROYING'; userId: string }
  | { type: 'ACCOUNT_DESTROY_ABORTED'; userId: string }
  | { type: 'ACCOUNT_DESTROYED'; userId: string };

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
  if (typeof indexedDB === 'undefined') {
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
