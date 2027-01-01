import type { PrismaClient } from '@prisma/client';
import {
  buildFitContextFromDbRows,
  evaluateAndSerializeGarmentAnalyses,
} from './analyze';
import type { PublicUser } from './auth';
import { getPrismaClient, isDefaultPrismaClient } from './db';
import { hydrateUserLooksRows } from './looks';
import { serializeWardrobeItem } from './profile';
import {
  buildQuotaSummary,
  formatShanghaiDayKey,
  getUserDailyFreeTryOnUsage,
} from './quota';
import {
  type HomePageData,
  captureUserEpoch,
  getCachedHomeData,
  setCachedHomeData,
  setCachedQuotaDisplay,
  setCachedUserLooks,
} from './read-cache';

export type { HomePageData } from './read-cache';

export interface LoadHomePageDataOptions {
  useReadCache?: boolean;
  forceCacheForTest?: boolean;
  nowMs?: number;
  cacheTtlMs?: number;
}

/**
 * Single parallel batch loader for `/` (StudioWorkbench):
 * - Fetches quota, bodyProfile, wardrobeItems, top-16 garmentAnalyses, and looks in 1 round-trip batch
 *   (instead of duplicating BodyProfile/WardrobeItem lookups and firing a serial GarmentAnalysis fetch for looks).
 * - Only queries older GarmentAnalysis rows when a look links to an ID outside the top-16 window.
 * - Populates bounded per-user read caches for `/` (homeData), navbar (quotaDisplay), and `/compare` (userLooks).
 */
export async function loadHomePageData(
  user: PublicUser,
  db: PrismaClient = getPrismaClient(),
  options: LoadHomePageDataOptions = {},
): Promise<HomePageData> {
  const nowMs = options.nowMs ?? Date.now();
  const dayKey = formatShanghaiDayKey(nowMs);
  const canUseCache =
    options.useReadCache === true &&
    (options.forceCacheForTest === true || isDefaultPrismaClient(db));

  let capturedUserEpoch: number | undefined;
  if (canUseCache) {
    const cached = getCachedHomeData(user.id, dayKey, nowMs);
    if (cached) {
      return cached;
    }
    capturedUserEpoch = captureUserEpoch(user.id);
  }

  const [usage, profileRow, wardrobeRows, analysisRows, lookRows] = await Promise.all([
    getUserDailyFreeTryOnUsage(user.id, db, nowMs, user.email),
    db.bodyProfile.findUnique({ where: { userId: user.id } }),
    db.wardrobeItem.findMany({
      where: { userId: user.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }),
    db.garmentAnalysis.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
      take: 16,
    }),
    db.tryOnLook.findMany({
      where: { userId: user.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }),
  ]);

  const fitCtx = buildFitContextFromDbRows(profileRow, wardrobeRows);
  const initialAnalyses = evaluateAndSerializeGarmentAnalyses(analysisRows, fitCtx);
  const initialWardrobeItems = wardrobeRows.map(serializeWardrobeItem);

  const preloadedAnalysesMap = new Map(analysisRows.map((row) => [row.id, row]));
  const initialLooks = await hydrateUserLooksRows(lookRows, user.id, db, preloadedAnalysesMap);
  const quota = buildQuotaSummary(user, usage.remaining);

  const data: HomePageData = {
    quota,
    initialAnalyses,
    initialWardrobeItems,
    initialLooks,
    dayKey,
  };

  if (canUseCache) {
    const guard = { expectedUserEpoch: capturedUserEpoch };
    setCachedHomeData(user.id, data, nowMs, options.cacheTtlMs, guard);
    setCachedQuotaDisplay(user.id, usage, nowMs, options.cacheTtlMs, guard);
    setCachedUserLooks(user.id, initialLooks, nowMs, options.cacheTtlMs, guard);
  }

  return data;
}
