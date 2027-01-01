import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { after, afterEach, before, beforeEach } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { POST as postModelAvatarRoute } from '../src/app/api/model-avatar/route.ts';
import { analyzeGarmentForUser } from '../src/lib/analyze.ts';
import { SESSION_COOKIE_NAME, registerAccount } from '../src/lib/auth.ts';
import {
  ProfileValidationError,
  addWardrobeItem,
  deleteWardrobeItem,
} from '../src/lib/profile.ts';
import { TryOnProviderError } from '../src/lib/providers/tryon-provider.ts';
import { VlmAnalyzerError } from '../src/lib/providers/vlm-analyzer.ts';
import { formatShanghaiDayKey, getUserDailyTryOnScopeKey } from '../src/lib/quota.ts';
import { runTryOnForUser } from '../src/lib/tryon.ts';
import { createIsolatedTestDatabase } from './helpers/test-db.mts';

let db: PrismaClient;
let cleanupDb: (() => Promise<void>) | null = null;
const globalPrismaSlot = globalThis as unknown as { fitcheckPrismaOverride?: PrismaClient };
const originalFetch = globalThis.fetch;

const BASE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

function pngDataUrl(salt: string): string {
  const bytes = Buffer.concat([BASE_PNG, Buffer.from(salt, 'utf8')]);
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

function pngBase64(salt: string): string {
  return Buffer.concat([BASE_PNG, Buffer.from(salt, 'utf8')]).toString('base64');
}

function resetEnv() {
  delete process.env.MODEL_AVATAR_ENABLED;
  delete process.env.TRYON_PROVIDER;
  delete process.env.TRYON_VOLCENGINE_API_KEY;
  delete process.env.TRYON_DASHSCOPE_API_KEY;
  delete process.env.TRYON_VOLCENGINE_MODEL;
  delete process.env.TRYON_TIMEOUT_MS;
  delete process.env.DAILY_LIVE_TRYON_CAP;
  delete process.env.DAILY_FREE_TRYON_LIMIT;
  delete process.env.DAILY_LIVE_VLM_CAP;
  delete process.env.ZHIPU_API_KEY;
  delete process.env.DASHSCOPE_API_KEY;
  process.env.VLM_PROVIDER = 'mock';
  process.env.TRYON_PROVIDER = 'mock';
}

function makeJsonRequest(
  url: string,
  body: unknown,
  options?: {
    origin?: string;
    cookie?: string;
  },
): Request {
  const headers: Record<string, string> = {
    Origin: options?.origin ?? 'http://localhost:3000',
    'Content-Type': 'application/json',
  };
  if (options?.cookie) {
    headers.Cookie = options.cookie;
  }
  return new Request(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

function makeZhipuMockResponse(): Response {
  const content = JSON.stringify({
    garmentName: '米白纯棉圆领衬衫',
    subCategory: '衬衫',
    category: 'top',
    color: '米白色',
    fitStyle: '微宽松',
    season: '四季',
    fabric: '纯棉',
    summary: '基础百搭纯棉衬衫，适合日常通勤叠穿。',
    keyMetrics: {
      garmentLengthCm: 66,
      chestCm: 108,
      shoulderCm: 44,
      sleeveCm: 59,
    },
    sizeTable: [],
    warnings: [],
    matchingTips: ['可搭配高腰直筒牛仔裤'],
    confidence: 0.9,
  });
  return new Response(
    JSON.stringify({
      choices: [{ message: { content } }],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

before(async () => {
  const created = await createIsolatedTestDatabase('fitcheck-pg-direct-');
  db = created.db;
  cleanupDb = created.cleanup;
  globalPrismaSlot.fitcheckPrismaOverride = db;
});

beforeEach(() => {
  resetEnv();
  globalThis.fetch = originalFetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetEnv();
});

after(async () => {
  globalThis.fetch = originalFetch;
  resetEnv();
  delete globalPrismaSlot.fitcheckPrismaOverride;
  if (cleanupDb) {
    await cleanupDb();
  }
});

test('TC-01: OnboardingWizardModal uses 3-step direct local upload with zero /api/model-avatar calls', () => {
  const source = readFileSync(
    join(process.cwd(), 'src/components/OnboardingWizardModal.tsx'),
    'utf8',
  );

  assert.equal(
    source.includes('/api/model-avatar'),
    false,
    'OnboardingWizardModal must not call /api/model-avatar',
  );
  assert.equal(
    source.includes('triggerModelGeneration'),
    false,
    'OnboardingWizardModal must not reference triggerModelGeneration',
  );
  assert.ok(
    source.includes('useState<1 | 2 | 3>(1)'),
    'OnboardingWizardModal must define a 3-step flow',
  );
  assert.ok(
    source.includes('完成并进入工作台'),
    'OnboardingWizardModal must display the final step action button 完成并进入工作台',
  );
  assert.ok(
    source.includes('saveLocalAvatar'),
    'OnboardingWizardModal must save the uploaded photo locally via saveLocalAvatar',
  );
});

test('TC-05: POST /api/model-avatar enforces CSRF 403, auth 401, and 410 MODEL_AVATAR_DISABLED when unset or false with zero counter mutation', async () => {
  const { sessionToken } = await registerAccount(
    { username: 'pg_tc05_user', email: 'pg_tc05_user@example.com', password: 'Password123!' },
    db,
  );
  const authCookie = `${SESSION_COOKIE_NAME}=${sessionToken}`;
  const validPhoto = pngDataUrl('tc05-photo');

  const countBefore = await db.liveUsageCounter.count();

  for (const flagValue of [undefined, 'false'] as const) {
    if (flagValue === undefined) {
      delete process.env.MODEL_AVATAR_ENABLED;
    } else {
      process.env.MODEL_AVATAR_ENABLED = flagValue;
    }

    const csrfRes = await postModelAvatarRoute(
      makeJsonRequest(
        'http://localhost:3000/api/model-avatar',
        { photoImageDataUrl: validPhoto },
        { origin: 'https://evil.example.com', cookie: authCookie },
      ),
    );
    assert.equal(csrfRes.status, 403, `Expected 403 CSRF when MODEL_AVATAR_ENABLED=${String(flagValue)}`);

    const unauthRes = await postModelAvatarRoute(
      makeJsonRequest('http://localhost:3000/api/model-avatar', {
        photoImageDataUrl: validPhoto,
      }),
    );
    assert.equal(unauthRes.status, 401, `Expected 401 UNAUTHORIZED when MODEL_AVATAR_ENABLED=${String(flagValue)}`);

    const disabledRes = await postModelAvatarRoute(
      makeJsonRequest(
        'http://localhost:3000/api/model-avatar',
        { photoImageDataUrl: validPhoto },
        { cookie: authCookie },
      ),
    );
    assert.equal(disabledRes.status, 410, `Expected 410 when MODEL_AVATAR_ENABLED=${String(flagValue)}`);
    assert.equal(
      ((await disabledRes.json()) as { error?: string }).error,
      'MODEL_AVATAR_DISABLED',
    );
  }

  const countAfter = await db.liveUsageCounter.count();
  assert.equal(countAfter, countBefore, 'Disabled model-avatar endpoint must not create or mutate LiveUsageCounter rows');
});

test('TC-04 & TC-06 & TC-07: 15-concurrency Postgres cap stress, unbilled 401 rollback, and VLM cooldown TIMESTAMP(3) boundary', async () => {
  process.env.TRYON_PROVIDER = 'volcengine';
  process.env.TRYON_VOLCENGINE_API_KEY = 'sk-pg-stress-test-key-0001';
  process.env.DAILY_LIVE_TRYON_CAP = '3';
  process.env.DAILY_FREE_TRYON_LIMIT = '3';

  const fixedNowMs = Date.parse('2027-01-01T04:00:00.000Z');
  const dayKey = formatShanghaiDayKey(fixedNowMs);
  const globalTryOnKey = `tryon:global:volcengine:${dayKey}`;

  await db.liveUsageCounter.deleteMany({});

  // Register 15 distinct users competing for DAILY_LIVE_TRYON_CAP = 3.
  const users = await Promise.all(
    Array.from({ length: 15 }, (_, idx) =>
      registerAccount(
        {
          username: `pg_stress_${idx}`,
          email: `pg_stress_${idx}@example.com`,
          password: 'Password123!',
        },
        db,
      ),
    ),
  );

  let upstreamCallCount = 0;
  const results = await Promise.allSettled(
    users.map(({ user }, idx) =>
      runTryOnForUser(
        user.id,
        {
          avatarSource: 'L2_BLUR_FACE',
          avatarImageDataUrl: pngDataUrl(`stress-avatar-${idx}`),
          slots: {
            top: { label: '压力测试衬衫', imageDataUrl: pngDataUrl(`stress-top-${idx}`) },
          },
        },
        {
          db,
          nowMs: fixedNowMs,
          fetchImpl: async () => {
            upstreamCallCount += 1;
            return new Response(
              JSON.stringify({ data: [{ b64_json: pngBase64(`stress-out-${idx}`) }] }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          },
        },
      ),
    ),
  );

  const succeeded = results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof runTryOnForUser>>> => r.status === 'fulfilled');
  const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');

  assert.equal(succeeded.length, 3, 'Exactly 3 concurrent calls must succeed under DAILY_LIVE_TRYON_CAP=3');
  assert.equal(failed.length, 12, 'Exactly 12 concurrent calls must be rejected');
  assert.equal(upstreamCallCount, 3, 'Upstream fetch must only be invoked for the 3 reserved slots');

  for (const rej of failed) {
    assert.ok(rej.reason instanceof TryOnProviderError, `Unexpected error type: ${String(rej.reason)}`);
    assert.equal(rej.reason.statusCode, 429);
    assert.equal(rej.reason.code, 'LIVE_TRYON_DAILY_CAP_REACHED');
  }

  const globalCounterRow = await db.liveUsageCounter.findUnique({ where: { scopeKey: globalTryOnKey } });
  assert.equal(globalCounterRow?.usedCount, 3, 'Global LiveUsageCounter must equal 3 with zero over-deduction');

  // Verify clearly unbilled error (401) rolls back both user and global LiveUsageCounter cleanly.
  process.env.DAILY_LIVE_TRYON_CAP = '5';
  const { user: rollbackUser } = await registerAccount(
    { username: 'pg_rollback_u', email: 'pg_rollback_u@example.com', password: 'Password123!' },
    db,
  );
  const rollbackUserKey = getUserDailyTryOnScopeKey(rollbackUser.email, dayKey);

  await assert.rejects(
    () =>
      runTryOnForUser(
        rollbackUser.id,
        {
          avatarSource: 'L2_BLUR_FACE',
          avatarImageDataUrl: pngDataUrl('rollback-avatar'),
          slots: { top: { label: '测试上衣', imageDataUrl: pngDataUrl('rollback-top') } },
        },
        {
          db,
          nowMs: fixedNowMs,
          fetchImpl: async () =>
            new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
        },
      ),
    (err: unknown) => err instanceof TryOnProviderError && err.statusCode === 401,
  );

  const afterRollbackGlobal = await db.liveUsageCounter.findUnique({ where: { scopeKey: globalTryOnKey } });
  const afterRollbackUser = await db.liveUsageCounter.findUnique({ where: { scopeKey: rollbackUserKey } });
  assert.equal(afterRollbackGlobal?.usedCount, 3, 'Unbilled 401 must roll back global LiveUsageCounter slot');
  assert.equal(afterRollbackUser?.usedCount ?? 0, 0, 'Unbilled 401 must roll back user daily LiveUsageCounter slot');

  // Verify analyzeGarmentForUser live LiveUsageCounter cooldown boundary with Postgres TIMESTAMP(3) Date comparisons.
  process.env.VLM_PROVIDER = 'zhipu';
  process.env.ZHIPU_API_KEY = 'sk-pg-vlm-cooldown-test';
  process.env.DAILY_LIVE_VLM_CAP = '10';

  const { user: vlmUser } = await registerAccount(
    { username: 'pg_vlm_cd', email: 'pg_vlm_cd@example.com', password: 'Password123!' },
    db,
  );
  const garmentImg = pngDataUrl('pg-cooldown-garment');

  const firstAnalysis = await analyzeGarmentForUser(
    vlmUser.id,
    { garmentImageDataUrl: garmentImg },
    {
      db,
      fetchImpl: async () => makeZhipuMockResponse(),
    },
  );
  assert.equal(firstAnalysis.cacheHit, false);

  // Rapid forceRefresh within 30s must be blocked with 429 LIVE_VLM_REFRESH_COOLDOWN.
  await assert.rejects(
    () =>
      analyzeGarmentForUser(
        vlmUser.id,
        { garmentImageDataUrl: garmentImg, forceRefresh: true },
        {
          db,
          fetchImpl: async () => makeZhipuMockResponse(),
        },
      ),
    (err: unknown) =>
      err instanceof VlmAnalyzerError &&
      err.statusCode === 429 &&
      err.code === 'LIVE_VLM_REFRESH_COOLDOWN',
  );

  // Age the cooldown row's updatedAt past 30s using a real Postgres TIMESTAMP(3) Date value.
  const pastDate = new Date(Date.now() - 35_000);
  await db.liveUsageCounter.updateMany({
    where: { scopeKey: { startsWith: 'vlm:cooldown:' } },
    data: { updatedAt: pastDate },
  });

  const refreshedAnalysis = await analyzeGarmentForUser(
    vlmUser.id,
    { garmentImageDataUrl: garmentImg, forceRefresh: true },
    {
      db,
      fetchImpl: async () => makeZhipuMockResponse(),
    },
  );
  assert.equal(refreshedAnalysis.cacheHit, false);
});

test('TC-09: Cross-user isolation blocks referencing another user analysisId (403) and deleting another user wardrobe item (404)', async () => {
  const { user: alice } = await registerAccount(
    { username: 'pg_iso_alice', email: 'pg_iso_alice@example.com', password: 'Password123!' },
    db,
  );
  const { user: bob } = await registerAccount(
    { username: 'pg_iso_bob', email: 'pg_iso_bob@example.com', password: 'Password123!' },
    db,
  );

  const aliceAnalysis = await analyzeGarmentForUser(
    alice.id,
    { garmentImageDataUrl: pngDataUrl('pg-alice-garment') },
    { db },
  );

  await assert.rejects(
    () =>
      runTryOnForUser(
        bob.id,
        {
          avatarSource: 'L1_PRESET',
          presetAvatarId: 'female-standard-m',
          slots: { top: { analysisId: aliceAnalysis.analysis.id } },
        },
        { db },
      ),
    (err: unknown) =>
      err instanceof TryOnProviderError &&
      err.statusCode === 403 &&
      err.code === 'ANALYSIS_FORBIDDEN',
  );

  const aliceItem = await addWardrobeItem(
    alice.id,
    {
      name: 'Alice 专属风衣',
      category: 'outerwear',
      color: '卡其色',
      fitStyle: '廓形',
      season: '春秋',
    },
    db,
  );

  await assert.rejects(
    () => deleteWardrobeItem(bob.id, aliceItem.id, db),
    (err: unknown) => err instanceof ProfileValidationError && err.statusCode === 404,
  );

  // Alice's item remains intact.
  const stillExists = await db.wardrobeItem.findUnique({ where: { id: aliceItem.id } });
  assert.ok(stillExists, 'Another user must never delete Alice wardrobe item');
});
