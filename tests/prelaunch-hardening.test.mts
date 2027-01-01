import assert from 'node:assert/strict';
import test, { after, afterEach, before } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { GET as getProfileRoute } from '../src/app/api/profile/route.ts';
import { GET as getWardrobeRoute } from '../src/app/api/profile/wardrobe/route.ts';
import { getDailyLiveVlmUsageSnapshot } from '../src/lib/analyze.ts';
import { SESSION_COOKIE_NAME, registerAccount } from '../src/lib/auth.ts';
import { recommendBestLookForUser } from '../src/lib/pk-recommend.ts';
import { clearPosterCutoutCaches } from '../src/lib/poster-cutout.ts';
import { formatShanghaiDayKey } from '../src/lib/quota.ts';
import { createIsolatedTestDatabase } from './helpers/test-db.mts';

let db: PrismaClient;
let cleanupDb: (() => Promise<void>) | null = null;
const globalPrismaSlot = globalThis as unknown as { fitcheckPrismaOverride?: PrismaClient };
const originalFetch = globalThis.fetch;

before(async () => {
  const created = await createIsolatedTestDatabase('fitcheck-hardening-');
  db = created.db;
  cleanupDb = created.cleanup;
  globalPrismaSlot.fitcheckPrismaOverride = db;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete process.env.VLM_PROVIDER;
  delete process.env.ZHIPU_API_KEY;
  delete process.env.DAILY_LIVE_VLM_CAP;
});

after(async () => {
  delete globalPrismaSlot.fitcheckPrismaOverride;
  if (cleanupDb) {
    await cleanupDb();
  }
});

test('getDailyLiveVlmUsageSnapshot uses Asia/Shanghai day key across UTC midnight boundary', async () => {
  // 2026-12-27 16:30 UTC === 2026-12-28 00:30 Asia/Shanghai
  const boundaryMs = Date.parse('2026-12-27T16:30:00.000Z');
  const expectedDay = formatShanghaiDayKey(boundaryMs);
  assert.equal(expectedDay, '2026-12-28');

  const snapshot = await getDailyLiveVlmUsageSnapshot(db, boundaryMs);
  assert.equal(snapshot.dayKey, '2026-12-28');
});

test('pk-recommend writes ISO-8601 updatedAt and shares vlm:daily:<shanghai-day> counter with analyze', async () => {
  const { user } = await registerAccount(
    { username: 'hardening_vlm', email: 'hardening_vlm@example.com', password: 'Password123!' },
    db,
  );
  const look1 = await db.tryOnLook.create({
    data: {
      userId: user.id,
      title: '通勤白衬衫套装',
      localImageKey: `tryon:${user.id}:h-look-1`,
      slotsJson: JSON.stringify({ top: { label: '白衬衫' } }),
      priceCny: 199,
      platformTag: '淘宝',
    },
  });
  const look2 = await db.tryOnLook.create({
    data: {
      userId: user.id,
      title: '复古针织开衫套装',
      localImageKey: `tryon:${user.id}:h-look-2`,
      slotsJson: JSON.stringify({ top: { label: '针织开衫' } }),
      priceCny: 259,
      platformTag: '小红书',
    },
  });

  process.env.VLM_PROVIDER = 'zhipu';
  process.env.ZHIPU_API_KEY = 'fake-zhipu-key-for-hardening-test';
  process.env.DAILY_LIVE_VLM_CAP = '5';

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                winnerLookId: look1.id,
                headline: '白衬衫更百搭',
                confidence: 'high',
                reasons: ['性价比更高'],
                othersComparison: [{ lookId: look2.id, note: '价格略高' }],
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )) as typeof fetch;

  const rec = await recommendBestLookForUser(user.id, { lookIds: [look1.id, look2.id] }, { db });
  assert.equal(rec.source, 'live_llm');

  const todayKey = `vlm:daily:${formatShanghaiDayKey()}`;
  const rawRows = await db.$queryRaw<
    Array<{ scopeKey: string; usedCount: number; updatedAt: Date; updatedAtText: string }>
  >`
    SELECT "scopeKey", "usedCount", "updatedAt", CAST("updatedAt" AS TEXT) AS "updatedAtText"
    FROM "LiveUsageCounter"
    WHERE "scopeKey" = ${todayKey}
  `;
  assert.equal(rawRows.length, 1);
  assert.equal(rawRows[0].usedCount, 1);
  assert.ok(rawRows[0].updatedAt instanceof Date && !Number.isNaN(rawRows[0].updatedAt.getTime()));
  assert.match(rawRows[0].updatedAtText, /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z?$/);

  const snapshot = await getDailyLiveVlmUsageSnapshot(db);
  assert.equal(snapshot.reservedTotal, 1);
});

test('GET /api/profile and GET /api/profile/wardrobe route handlers return 401 without session cookie', async () => {
  // Ensures auth guard rejects unauthenticated requests cleanly.
  const pRes = await getProfileRoute();
  assert.equal(pRes.status, 401);
  const wRes = await getWardrobeRoute();
  assert.equal(wRes.status, 401);
  assert.ok(SESSION_COOKIE_NAME.length > 0);
});

test('clearPosterCutoutCaches runs safely in Node teardown path', () => {
  assert.doesNotThrow(() => clearPosterCutoutCaches());
});
