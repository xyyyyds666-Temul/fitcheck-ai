import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  analyzeGarmentForUser,
  deleteUserGarmentAnalysis,
  listUserGarmentAnalyses,
} from '../src/lib/analyze.ts';
import {
  hashSessionToken,
  registerAccount,
  requireTokenUser,
  resolveUserBySessionToken,
  revokeSessionByToken,
} from '../src/lib/auth.ts';
import { loadHomePageData } from '../src/lib/home-data.ts';
import {
  createUserLook,
  deleteUserLook,
  listUserLooks,
  updateUserLook,
} from '../src/lib/looks.ts';
import {
  DESTROY_CONFIRM_PHRASE,
  addWardrobeItem,
  deleteWardrobeItem,
  destroyUserAccountCompletely,
  getMemorySnapshot,
  listWardrobeItems,
  updatePrivacySettings,
  upsertBodyProfileAndPrivacy,
} from '../src/lib/profile.ts';
import { formatShanghaiDayKey, getUserDailyFreeTryOnUsage } from '../src/lib/quota.ts';
import {
  READ_CACHE_MAX_ENTRIES_PER_BUCKET,
  captureGlobalEpoch,
  captureTokenEpoch,
  captureUserEpoch,
  clearAllReadCaches,
  getCachedHomeData,
  getCachedMemorySnapshot,
  getCachedQuotaDisplay,
  getCachedSession,
  getCachedUserLooks,
  getReadCacheStats,
  invalidateSessionCacheByTokenHash,
  invalidateUserDataCache,
  invalidateUserReadCache,
  isSessionTombstoned,
  isUserDestroyedTombstoned,
  markUserDestroyed,
  setCachedHomeData,
  setCachedQuotaDisplay,
  setCachedSession,
} from '../src/lib/read-cache.ts';
import { runTryOnForUser } from '../src/lib/tryon.ts';
import { createIsolatedTestDatabase } from './helpers/test-db.mts';

let testDb: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;

const MINIMAL_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function makeAnalysisRowData(userId: string, index: number, createdAt: Date) {
  return {
    userId,
    imageSha256: `cache-test-sha-${userId}-${index}-${createdAt.getTime()}`,
    title: `测试衬衫-${index}`,
    platformTag: '淘宝',
    priceCny: 99 + index,
    category: 'top',
    parsedSpecsJson: JSON.stringify({
      category: 'top',
      subCategory: '衬衫',
      garmentName: `测试衬衫-${index}`,
      silhouette: 'regular',
      lengthClass: 'mid_long',
      waistline: 'high',
      fabricComposition: [{ material: '棉', percentage: 100 }],
      analyzerMeta: { provider: 'mock', model: 'mock-v1', parserVersion: 2 },
    }),
    fitReportJson: JSON.stringify({
      recommendedSize: 'M',
      summaryHeadline: `测试结论-${index}`,
      roastWarnings: ['轻微易皱'],
      wardrobeScore: 80,
    }),
    wardrobeScore: 80,
    createdAt,
  };
}

describe('Navbar performance & bounded read cache', () => {
  before(async () => {
    clearAllReadCaches();
    testDb = await createIsolatedTestDatabase('fitcheck-nav-cache-');
  });

  after(async () => {
    clearAllReadCaches();
    if (testDb) {
      await testDb.cleanup();
    }
  });

  it('loadHomePageData matches individual loaders including linked analysis outside top-16', async () => {
    clearAllReadCaches();
    const { user } = await registerAccount(
      { username: 'home_equiv_user', email: 'home_equiv@example.com', password: 'Password123!' },
      testDb.db,
    );

    await upsertBodyProfileAndPrivacy(
      user.id,
      { heightCm: 165, weightKg: 52, bodyShape: 'H型' },
      testDb.db,
    );
    await addWardrobeItem(
      user.id,
      { name: '直筒牛仔裤', category: 'bottom', color: '浅蓝', fitStyle: '高腰直筒' },
      testDb.db,
    );

    // Insert 18 analyses so index 1 (oldest) falls outside top-16!
    const baseMs = Date.now() - 60_000;
    const oldest = await testDb.db.garmentAnalysis.create({
      data: makeAnalysisRowData(user.id, 1, new Date(baseMs)),
    });
    for (let i = 2; i <= 18; i += 1) {
      await testDb.db.garmentAnalysis.create({
        data: makeAnalysisRowData(user.id, i, new Date(baseMs + i * 1000)),
      });
    }

    await createUserLook(
      user.id,
      {
        title: '引用老体检搭配',
        localImageKey: `tryon:${user.id}:old-look`,
        slots: { top: { label: '老衬衫', analysisId: oldest.id } },
        platformTag: '淘宝',
        priceCny: 100,
      },
      testDb.db,
    );

    const [homeData, analyses, wardrobe, looks, usage] = await Promise.all([
      loadHomePageData(user, testDb.db, { useReadCache: true, forceCacheForTest: true }),
      listUserGarmentAnalyses(user.id, 16, testDb.db),
      listWardrobeItems(user.id, testDb.db),
      listUserLooks(user.id, {}, testDb.db),
      getUserDailyFreeTryOnUsage(user.id, testDb.db, Date.now(), user.email),
    ]);

    assert.equal(homeData.initialAnalyses.length, 16);
    assert.deepEqual(
      homeData.initialAnalyses.map((a) => a.id),
      analyses.map((a) => a.id),
    );
    assert.deepEqual(homeData.initialWardrobeItems, wardrobe);
    assert.deepEqual(homeData.initialLooks, looks);
    assert.equal(homeData.initialLooks[0]?.linkedAnalyses.length, 1);
    assert.equal(homeData.initialLooks[0]?.linkedAnalyses[0]?.id, oldest.id);
    assert.equal(homeData.quota.dailyFreeTryOnRemaining, usage.remaining);

    // Warmed homeData, quotaDisplay, and userLooks caches for cross-page reuse
    const dayKey = formatShanghaiDayKey();
    assert.ok(getCachedHomeData(user.id, dayKey));
    assert.ok(getCachedQuotaDisplay(user.id, dayKey));
    assert.ok(getCachedUserLooks(user.id));
  });

  it('invalidates read caches immediately on profile, wardrobe, analysis, look, and try-on writes', async () => {
    clearAllReadCaches();
    const { user, sessionToken } = await registerAccount(
      { username: 'inv_user', email: 'inv_user@example.com', password: 'Password123!' },
      testDb.db,
    );
    const tokenHash = hashSessionToken(sessionToken);
    const dayKey = formatShanghaiDayKey();

    // Warm session, homeData, memorySnapshot, userLooks, quotaDisplay
    const resolved = await resolveUserBySessionToken(sessionToken, testDb.db, Date.now(), {
      useReadCache: true,
      forceCacheForTest: true,
    });
    assert.ok(resolved);
    assert.ok(getCachedSession(tokenHash));

    await loadHomePageData(resolved, testDb.db, { useReadCache: true, forceCacheForTest: true });
    await getMemorySnapshot(user.id, testDb.db, {
      knownUser: resolved,
      useReadCache: true,
      forceCacheForTest: true,
    });
    assert.ok(getCachedMemorySnapshot(user.id));
    assert.ok(getCachedHomeData(user.id, dayKey));

    // Profile upsert invalidates caches
    await upsertBodyProfileAndPrivacy(
      user.id,
      { heightCm: 168, weightKg: 54 },
      testDb.db,
    );
    assert.equal(getCachedMemorySnapshot(user.id), null);
    assert.equal(getCachedHomeData(user.id, dayKey), null);
    assert.equal(getCachedSession(tokenHash), null);

    // Re-warm and verify privacy update invalidates
    await getMemorySnapshot(user.id, testDb.db, { useReadCache: true, forceCacheForTest: true });
    await updatePrivacySettings(user.id, { privacyMode: 'L2_BLUR_FACE' }, testDb.db);
    assert.equal(getCachedMemorySnapshot(user.id), null);

    // Re-warm and verify wardrobe add/delete invalidate
    await getMemorySnapshot(user.id, testDb.db, { useReadCache: true, forceCacheForTest: true });
    const item = await addWardrobeItem(
      user.id,
      { name: '白衬衫', category: 'top', color: '白', fitStyle: '合身' },
      testDb.db,
    );
    assert.equal(getCachedMemorySnapshot(user.id), null);
    const freshSnap = await getMemorySnapshot(user.id, testDb.db, {
      useReadCache: true,
      forceCacheForTest: true,
    });
    assert.equal(freshSnap.wardrobeItems.length, 1);

    await deleteWardrobeItem(user.id, item.id, testDb.db);
    assert.equal(getCachedMemorySnapshot(user.id), null);

    // Analysis delete invalidates
    const analysis = await testDb.db.garmentAnalysis.create({
      data: makeAnalysisRowData(user.id, 99, new Date()),
    });
    await loadHomePageData(user, testDb.db, { useReadCache: true, forceCacheForTest: true });
    assert.ok(getCachedHomeData(user.id, dayKey));
    await deleteUserGarmentAnalysis(user.id, analysis.id, testDb.db);
    assert.equal(getCachedHomeData(user.id, dayKey), null);

    // Look create/update/delete invalidate
    const look = await createUserLook(
      user.id,
      {
        title: '缓存失效测试搭配',
        localImageKey: `tryon:${user.id}:inv-look`,
        slots: { top: { label: '白T' } },
      },
      testDb.db,
    );
    await listUserLooks(user.id, {}, testDb.db, { useReadCache: true, forceCacheForTest: true });
    assert.ok(getCachedUserLooks(user.id));

    await updateUserLook(user.id, look.id, { isFavorite: true }, testDb.db);
    assert.equal(getCachedUserLooks(user.id), null);

    await listUserLooks(user.id, {}, testDb.db, { useReadCache: true, forceCacheForTest: true });
    await deleteUserLook(user.id, look.id, testDb.db);
    assert.equal(getCachedUserLooks(user.id), null);

    // Try-on run invalidates quotaDisplay and homeData
    const prevTryOnProvider = process.env.TRYON_PROVIDER;
    const prevDailyLimit = process.env.DAILY_FREE_TRYON_LIMIT;
    process.env.TRYON_PROVIDER = 'mock';
    process.env.DAILY_FREE_TRYON_LIMIT = '3';
    try {
      await loadHomePageData(user, testDb.db, { useReadCache: true, forceCacheForTest: true });
      assert.equal(getCachedQuotaDisplay(user.id, dayKey)?.remaining, 3);

      const res = await runTryOnForUser(
        user.id,
        {
          avatarSource: 'L3_FULL_LOCAL',
          avatarImageDataUrl: MINIMAL_PNG_DATA_URL,
          slots: {
            top: { label: '白衬衫', imageDataUrl: MINIMAL_PNG_DATA_URL },
          },
        },
        { db: testDb.db },
      );
      assert.equal(res.freeTryOnCreditsRemaining, 2);
      assert.equal(getCachedQuotaDisplay(user.id, dayKey), null);
      assert.equal(getCachedHomeData(user.id, dayKey), null);

      // Poison quota cache with stale count (3) and verify default getUserDailyFreeTryOnUsage bypasses cache!
      setCachedQuotaDisplay(user.id, { dayKey, limit: 3, used: 0, remaining: 3 });
      const liveUsage = await getUserDailyFreeTryOnUsage(user.id, testDb.db, Date.now(), user.email);
      assert.equal(liveUsage.used, 1);
      assert.equal(liveUsage.remaining, 2);

      // Verify remaining 2 free try-ons succeed and 4th fails atomically
      await runTryOnForUser(
        user.id,
        {
          avatarSource: 'L3_FULL_LOCAL',
          avatarImageDataUrl: MINIMAL_PNG_DATA_URL,
          slots: { top: { label: '白衬衫', imageDataUrl: MINIMAL_PNG_DATA_URL } },
        },
        { db: testDb.db },
      );
      await runTryOnForUser(
        user.id,
        {
          avatarSource: 'L3_FULL_LOCAL',
          avatarImageDataUrl: MINIMAL_PNG_DATA_URL,
          slots: { top: { label: '白衬衫', imageDataUrl: MINIMAL_PNG_DATA_URL } },
        },
        { db: testDb.db },
      );
      await assert.rejects(
        () =>
          runTryOnForUser(
            user.id,
            {
              avatarSource: 'L3_FULL_LOCAL',
              avatarImageDataUrl: MINIMAL_PNG_DATA_URL,
              slots: { top: { label: '白衬衫', imageDataUrl: MINIMAL_PNG_DATA_URL } },
            },
            { db: testDb.db },
          ),
        (err: unknown) =>
          err instanceof Error &&
          (err as { code?: string }).code === 'DAILY_FREE_TRYON_CREDITS_EXHAUSTED',
      );
    } finally {
      if (prevTryOnProvider === undefined) delete process.env.TRYON_PROVIDER;
      else process.env.TRYON_PROVIDER = prevTryOnProvider;
      if (prevDailyLimit === undefined) delete process.env.DAILY_FREE_TRYON_LIMIT;
      else process.env.DAILY_FREE_TRYON_LIMIT = prevDailyLimit;
    }
  });

  it('invalidates user data cache when analyzeGarmentForUser updates metadata on cache hit', async () => {
    clearAllReadCaches();
    const prevVlmProvider = process.env.VLM_PROVIDER;
    process.env.VLM_PROVIDER = 'mock';
    try {
      const { user } = await registerAccount(
        { username: 'cache_hit_upd_user', email: 'cache_hit_upd@example.com', password: 'Password123!' },
        testDb.db,
      );
      const dayKey = formatShanghaiDayKey();

      await analyzeGarmentForUser(
        user.id,
        {
          garmentImageDataUrl: MINIMAL_PNG_DATA_URL,
          platformTag: '淘宝',
          priceCny: 129,
        },
        { db: testDb.db },
      );
      await loadHomePageData(user, testDb.db, { useReadCache: true, forceCacheForTest: true });
      assert.equal(getCachedHomeData(user.id, dayKey)?.initialAnalyses[0]?.priceCny, 129);

      // Same image with changed price/platform hits dedupe cache AND updates DB row -> MUST invalidate homeData!
      const hitRes = await analyzeGarmentForUser(
        user.id,
        {
          garmentImageDataUrl: MINIMAL_PNG_DATA_URL,
          platformTag: '小红书',
          priceCny: 199,
        },
        { db: testDb.db },
      );
      assert.equal(hitRes.cacheHit, true);
      assert.equal(getCachedHomeData(user.id, dayKey), null);
      const freshHome = await loadHomePageData(user, testDb.db, {
        useReadCache: true,
        forceCacheForTest: true,
      });
      assert.equal(freshHome.initialAnalyses[0]?.priceCny, 199);
      assert.equal(freshHome.initialAnalyses[0]?.platformTag, '小红书');
    } finally {
      if (prevVlmProvider === undefined) delete process.env.VLM_PROVIDER;
      else process.env.VLM_PROVIDER = prevVlmProvider;
    }
  });

  it('blocks in-flight stale backfill via epochs and tombstones, and clears store when disabled', async () => {
    clearAllReadCaches();
    const { user } = await registerAccount(
      { username: 'epoch_guard_user', email: 'epoch_guard@example.com', password: 'Password123!' },
      testDb.db,
    );
    const nowMs = Date.now();
    const dayKey = formatShanghaiDayKey(nowMs);
    const tokHash = 'inflight-token-hash';

    // 1. In-flight session read captured epoch before revoke; backfill MUST be rejected!
    const tokEpochBefore = captureTokenEpoch(tokHash);
    invalidateSessionCacheByTokenHash(tokHash, { tombstone: true, nowMs });
    assert.equal(isSessionTombstoned(tokHash, nowMs), true);
    setCachedSession(tokHash, user, nowMs + 60_000, nowMs, 15_000, {
      expectedTokenEpoch: tokEpochBefore,
    });
    assert.equal(getCachedSession(tokHash, nowMs), null);

    // 1b. In-flight cache-miss session read (not yet in userTokenHashes) MUST be rejected if invalidateUserReadCache ran mid-query!
    const globalEpochBefore = captureGlobalEpoch();
    const missTokEpochBefore = captureTokenEpoch('miss-inflight-tok');
    invalidateUserReadCache(user.id);
    setCachedSession('miss-inflight-tok', user, nowMs + 60_000, nowMs, 15_000, {
      expectedTokenEpoch: missTokEpochBefore,
      expectedGlobalEpoch: globalEpochBefore,
    });
    assert.equal(getCachedSession('miss-inflight-tok', nowMs), null);

    // 2. In-flight homeData read captured epoch before write; backfill MUST be rejected!
    const userEpochBefore = captureUserEpoch(user.id);
    const sampleHome = await loadHomePageData(user, testDb.db, {
      useReadCache: false,
      nowMs,
    });
    invalidateUserDataCache(user.id);
    setCachedHomeData(user.id, sampleHome, nowMs, 15_000, {
      expectedUserEpoch: userEpochBefore,
    });
    assert.equal(getCachedHomeData(user.id, dayKey, nowMs), null);

    // 3. Destroyed user tombstone blocks both writes and reads
    markUserDestroyed(user.id, nowMs);
    assert.equal(isUserDestroyedTombstoned(user.id, nowMs), true);
    setCachedHomeData(user.id, sampleHome, nowMs);
    assert.equal(getCachedHomeData(user.id, dayKey, nowMs), null);
    setCachedSession('after-destroy-tok', user, nowMs + 60_000, nowMs);
    assert.equal(getCachedSession('after-destroy-tok', nowMs), null);

    // 4. FITCHECK_DISABLE_READ_CACHE=1 clears existing entries so re-enabling cannot resurrect them
    clearAllReadCaches();
    const prevDisable = process.env.FITCHECK_DISABLE_READ_CACHE;
    try {
      setCachedSession('live-tok', user, nowMs + 60_000, nowMs);
      assert.equal(getReadCacheStats().session, 1);
      process.env.FITCHECK_DISABLE_READ_CACHE = '1';
      assert.equal(getCachedSession('live-tok', nowMs), null);
      assert.equal(getReadCacheStats().session, 0);
      delete process.env.FITCHECK_DISABLE_READ_CACHE;
      assert.equal(getCachedSession('live-tok', nowMs), null);
    } finally {
      if (prevDisable === undefined) delete process.env.FITCHECK_DISABLE_READ_CACHE;
      else process.env.FITCHECK_DISABLE_READ_CACHE = prevDisable;
    }
  });

  it('logout and destroy immediately evict caches, and requireTokenUser always bypasses session cache', async () => {
    clearAllReadCaches();
    const { user, sessionToken } = await registerAccount(
      { username: 'logout_cache_user', email: 'logout_cache@example.com', password: 'Password123!' },
      testDb.db,
    );
    const tokenHash = hashSessionToken(sessionToken);

    // Populate session cache
    await resolveUserBySessionToken(sessionToken, testDb.db, Date.now(), {
      useReadCache: true,
      forceCacheForTest: true,
    });
    assert.ok(getCachedSession(tokenHash));

    // Delete session directly in DB behind cache's back; requireTokenUser MUST bypass cache and return 401!
    await testDb.db.session.deleteMany({ where: { tokenHash } });
    const checkAfterDirectDelete = await requireTokenUser(sessionToken, testDb.db);
    assert.equal(checkAfterDirectDelete.ok, false);
    assert.equal(checkAfterDirectDelete.status, 401);

    // Re-create session & cache, then revoke via revokeSessionByToken
    await testDb.db.session.create({
      data: {
        tokenHash,
        userId: user.id,
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });
    await resolveUserBySessionToken(sessionToken, testDb.db, Date.now(), {
      useReadCache: true,
      forceCacheForTest: true,
    });
    assert.ok(getCachedSession(tokenHash));

    await revokeSessionByToken(sessionToken, testDb.db);
    assert.equal(getCachedSession(tokenHash), null);
    const afterLogout = await resolveUserBySessionToken(sessionToken, testDb.db, Date.now(), {
      useReadCache: true,
      forceCacheForTest: true,
    });
    assert.equal(afterLogout, null);

    // Account destroy evicts ALL cached state
    const { user: destroyUser, sessionToken: destroyToken } = await registerAccount(
      { username: 'destroy_cache_user', email: 'destroy_cache@example.com', password: 'Password123!' },
      testDb.db,
    );
    await resolveUserBySessionToken(destroyToken, testDb.db, Date.now(), {
      useReadCache: true,
      forceCacheForTest: true,
    });
    await loadHomePageData(destroyUser, testDb.db, { useReadCache: true, forceCacheForTest: true });
    await getMemorySnapshot(destroyUser.id, testDb.db, {
      useReadCache: true,
      forceCacheForTest: true,
    });

    await destroyUserAccountCompletely(destroyUser.id, DESTROY_CONFIRM_PHRASE, {
      expectedUserId: destroyUser.id,
      requireExpectedUserId: true,
      db: testDb.db,
    });
    assert.equal(getCachedSession(hashSessionToken(destroyToken)), null);
    assert.equal(getCachedMemorySnapshot(destroyUser.id), null);
    assert.equal(getCachedUserLooks(destroyUser.id), null);
    assert.equal(getCachedHomeData(destroyUser.id, formatShanghaiDayKey()), null);
  });

  it('enforces strict cross-user isolation, TTL expiration, and 200-entry LRU bound', async () => {
    clearAllReadCaches();
    const { user: userA, sessionToken: tokenA } = await registerAccount(
      { username: 'iso_user_a', email: 'iso_a@example.com', password: 'Password123!' },
      testDb.db,
    );
    const { user: userB, sessionToken: tokenB } = await registerAccount(
      { username: 'iso_user_b', email: 'iso_b@example.com', password: 'Password123!' },
      testDb.db,
    );

    await addWardrobeItem(
      userA.id,
      { name: 'A专属西装', category: 'outerwear', color: '黑', fitStyle: '合身' },
      testDb.db,
    );
    await addWardrobeItem(
      userB.id,
      { name: 'B专属毛衣', category: 'top', color: '白', fitStyle: '宽松' },
      testDb.db,
    );

    const [homeA, homeB] = await Promise.all([
      loadHomePageData(userA, testDb.db, { useReadCache: true, forceCacheForTest: true }),
      loadHomePageData(userB, testDb.db, { useReadCache: true, forceCacheForTest: true }),
    ]);
    assert.equal(homeA.initialWardrobeItems[0]?.name, 'A专属西装');
    assert.equal(homeB.initialWardrobeItems[0]?.name, 'B专属毛衣');

    // Invalidating user A must never clear user B
    invalidateUserReadCache(userA.id);
    assert.equal(getCachedHomeData(userA.id, formatShanghaiDayKey()), null);
    assert.equal(getCachedHomeData(userB.id, formatShanghaiDayKey())?.initialWardrobeItems[0]?.name, 'B专属毛衣');

    // TTL expiration & session expiresAt check
    const baseMs = Date.now();
    const resA = await resolveUserBySessionToken(tokenA, testDb.db, baseMs, {
      useReadCache: true,
      forceCacheForTest: true,
      cacheTtlMs: 1_000,
    });
    assert.equal(resA?.id, userA.id);
    assert.ok(getCachedSession(hashSessionToken(tokenA), baseMs + 500));
    assert.equal(getCachedSession(hashSessionToken(tokenA), baseMs + 1_001), null);

    // Session already expired before TTL expires
    setCachedSession('short-exp-token', userB, baseMs + 200, baseMs, 15_000);
    assert.ok(getCachedSession('short-exp-token', baseMs + 100));
    assert.equal(getCachedSession('short-exp-token', baseMs + 201), null);

    // LRU cap of 200 entries
    clearAllReadCaches();
    for (let i = 0; i < READ_CACHE_MAX_ENTRIES_PER_BUCKET + 25; i += 1) {
      setCachedSession(`tok-${i}`, userA, baseMs + 60_000, baseMs, 15_000);
    }
    const stats = getReadCacheStats();
    assert.equal(stats.session, READ_CACHE_MAX_ENTRIES_PER_BUCKET);
    assert.equal(getCachedSession('tok-0', baseMs), null);
    assert.ok(getCachedSession(`tok-${READ_CACHE_MAX_ENTRIES_PER_BUCKET + 24}`, baseMs));

    // Verify userB token resolution still works cleanly
    const resB = await resolveUserBySessionToken(tokenB, testDb.db, baseMs, {
      useReadCache: true,
      forceCacheForTest: true,
    });
    assert.equal(resB?.id, userB.id);
  });

  it('provides dedicated /auth loading boundary so auth never shows home skeleton', () => {
    const authLoadingPath = path.join(process.cwd(), 'src', 'app', 'auth', 'loading.tsx');
    assert.equal(fs.existsSync(authLoadingPath), true);
    const content = fs.readFileSync(authLoadingPath, 'utf8');
    assert.match(content, /正在加载登录页面/);
  });
});
