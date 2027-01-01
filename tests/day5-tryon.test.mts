import assert from 'node:assert/strict';
import test, { after, before, beforeEach } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { POST as postTryOnRoute } from '../src/app/api/tryon/route.ts';
import { analyzeGarmentForUser } from '../src/lib/analyze.ts';
import { registerAccount } from '../src/lib/auth.ts';
import { LOCAL_FALLBACK_WATERMARK_TEXT } from '../src/lib/local-tryon-preview.ts';
import {
  TryOnProviderError,
  resolveTryOnApiKey,
  resolveTryOnTimeoutMs,
} from '../src/lib/providers/tryon-provider.ts';
import {
  buildLiveQuotaSummary,
  formatShanghaiDayKey,
  getDailyLiveTryOnCap,
  getUserDailyFreeTryOnUsage,
} from '../src/lib/quota.ts';
import { runTryOnForUser } from '../src/lib/tryon.ts';
import { ACCESSORY_DETAIL_TIP, computeTryOnSignature, formatAccessoryTipIfNeeded } from '../src/lib/tryon-shared.ts';
import { createIsolatedTestDatabase } from './helpers/test-db.mts';

let db: PrismaClient;
let cleanupDb: (() => Promise<void>) | null = null;
const globalPrismaSlot = globalThis as unknown as { fitcheckPrismaOverride?: PrismaClient };

const BASE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

function pngDataUrl(salt: string): string {
  const bytes = Buffer.concat([BASE_PNG, Buffer.from(salt, 'utf8')]);
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

function resetTryOnEnv() {
  delete process.env.TRYON_PROVIDER;
  delete process.env.TRYON_DASHSCOPE_API_KEY;
  delete process.env.TRYON_VOLCENGINE_API_KEY;
  delete process.env.DAILY_LIVE_TRYON_CAP;
  delete process.env.DAILY_FREE_TRYON_LIMIT;
  delete process.env.DASHSCOPE_API_KEY;
  delete process.env.ZHIPU_API_KEY;
  process.env.VLM_PROVIDER = 'mock';
  process.env.TRYON_PROVIDER = 'mock';
}

before(async () => {
  const created = await createIsolatedTestDatabase('fitcheck-day5-');
  db = created.db;
  cleanupDb = created.cleanup;
  globalPrismaSlot.fitcheckPrismaOverride = db;
});

beforeEach(() => {
  resetTryOnEnv();
});

after(async () => {
  resetTryOnEnv();
  delete globalPrismaSlot.fitcheckPrismaOverride;
  if (cleanupDb) {
    await cleanupDb();
  }
});

test('getDailyLiveTryOnCap defaults to 300 when unset, invalid, or out of range', () => {
  delete process.env.DAILY_LIVE_TRYON_CAP;
  assert.equal(getDailyLiveTryOnCap(), 300);

  process.env.DAILY_LIVE_TRYON_CAP = 'not-a-number';
  assert.equal(getDailyLiveTryOnCap(), 300);

  process.env.DAILY_LIVE_TRYON_CAP = '-5';
  assert.equal(getDailyLiveTryOnCap(), 300);

  process.env.DAILY_LIVE_TRYON_CAP = '99999';
  assert.equal(getDailyLiveTryOnCap(), 300);

  process.env.DAILY_LIVE_TRYON_CAP = '50';
  assert.equal(getDailyLiveTryOnCap(), 50);
});

test('TC-01 & TC-02 & TC-03: mock try-on decrements daily Shanghai quota, supports multi-slot layering, accessory tip, and resets next day', async () => {
  const { user } = await registerAccount(
    { username: 'day5_alice', email: 'day5_alice@example.com', password: 'Password123!' },
    db,
  );

  // Day 1 at 23:50 Beijing time (15:50 UTC)
  const day1Ms = Date.parse('2026-12-27T15:50:00.000Z');
  assert.equal(formatShanghaiDayKey(day1Ms), '2026-12-27');

  const res1 = await runTryOnForUser(
    user.id,
    {
      avatarSource: 'L1_PRESET',
      presetAvatarId: 'female-standard-m',
      slots: {
        top: { label: '白色修身针织衫', imageDataUrl: pngDataUrl('top-1') },
        bottom: { label: '高腰直筒牛仔裤', imageDataUrl: pngDataUrl('bottom-1') },
        accessory: { label: '珍珠耳环', imageDataUrl: pngDataUrl('acc-1') },
      },
    },
    { db, nowMs: day1Ms },
  );

  assert.equal(res1.ok, true);
  assert.equal(res1.provider, 'mock');
  assert.equal(res1.usedByok, false);
  assert.equal(res1.freeTryOnCreditsRemaining, 2);
  assert.equal(res1.dailyFreeTryOnLimit, 3);
  assert.equal(res1.dailyFreeResetTimezone, 'Asia/Shanghai');
  assert.equal(res1.accessoryTip, ACCESSORY_DETAIL_TIP);
  assert.ok(res1.resultImageDataUrl.startsWith('data:image/svg+xml;base64,'));

  const quotaAfter1 = await buildLiveQuotaSummary(user, db, day1Ms);
  assert.equal(quotaAfter1.dailyFreeTryOnRemaining, 2);
  assert.equal(quotaAfter1.freeTryOnCreditsRemaining, 2);

  // Next day at 00:05 Beijing time (16:05 UTC same UTC date!)
  const day2Ms = Date.parse('2026-12-27T16:05:00.000Z');
  assert.equal(formatShanghaiDayKey(day2Ms), '2026-12-28');
  const usageDay2 = await getUserDailyFreeTryOnUsage(user.id, db, day2Ms);
  assert.equal(usageDay2.remaining, 3);
  assert.equal(usageDay2.used, 0);
});

test('TC-06 & TC-07 & TC-16: 10 concurrent requests cannot exceed remaining 1 credit; exhausted quota allows BYOK without touching platform quota', async () => {
  const { user } = await registerAccount(
    { username: 'day5_race', email: 'day5_race@example.com', password: 'Password123!' },
    db,
  );
  const nowMs = Date.parse('2026-12-27T06:00:00.000Z');

  // Consume 2 credits first so only 1 remains
  for (let i = 0; i < 2; i += 1) {
    await runTryOnForUser(
      user.id,
      {
        avatarSource: 'L1_PRESET',
        presetAvatarId: 'female-standard-m',
        slots: { top: { label: `上衣${i}`, imageDataUrl: pngDataUrl(`race-init-${i}`) } },
      },
      { db, nowMs },
    );
  }

  // Fire 10 concurrent requests competing for the final 1 credit
  const results = await Promise.allSettled(
    Array.from({ length: 10 }, (_, idx) =>
      runTryOnForUser(
        user.id,
        {
          avatarSource: 'L1_PRESET',
          presetAvatarId: 'female-standard-m',
          slots: { top: { label: `抢单${idx}`, imageDataUrl: pngDataUrl(`race-${idx}`) } },
        },
        { db, nowMs },
      ),
    ),
  );

  const succeeded = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(succeeded.length, 1);
  assert.equal(rejected.length, 9);

  for (const r of rejected) {
    assert.ok(r.reason instanceof TryOnProviderError);
    assert.equal(r.reason.code, 'DAILY_FREE_TRYON_CREDITS_EXHAUSTED');
    assert.equal(r.reason.statusCode, 402);
  }

  // Now quota is 0; BYOK with volcengine should succeed with usedByok=true
  const fakeByokKey = 'sk-volc-test-byok-secret-12345';
  const resByok = await runTryOnForUser(
    user.id,
    {
      avatarSource: 'L2_BLUR_FACE',
      avatarImageDataUrl: pngDataUrl('avatar-l2'),
      slots: { top: { label: '衬衫', imageDataUrl: pngDataUrl('top-byok') } },
      byokApiKey: fakeByokKey,
      byokProvider: 'volcengine',
    },
    {
      db,
      nowMs,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ data: [{ b64_json: BASE_PNG.toString('base64') }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    },
  );

  assert.equal(resByok.ok, true);
  assert.equal(resByok.usedByok, true);
  assert.equal(resByok.provider, 'volcengine');
  assert.equal(resByok.freeTryOnCreditsRemaining, 0);
  assert.ok(resByok.resultImageDataUrl.startsWith('data:image/png;base64,'));
});

test('TC-20: try-on key is strictly isolated from VLM DASHSCOPE_API_KEY / ZHIPU_API_KEY', async () => {
  process.env.DASHSCOPE_API_KEY = 'sk-vlm-should-never-be-reused';
  process.env.ZHIPU_API_KEY = 'zhipu-vlm-should-never-be-reused';
  process.env.TRYON_PROVIDER = 'dashscope';

  assert.equal(resolveTryOnApiKey('dashscope', null), null);
  assert.equal(resolveTryOnApiKey('volcengine', null), null);

  const { user } = await registerAccount(
    { username: 'day5_iso', email: 'day5_iso@example.com', password: 'Password123!' },
    db,
  );
  const nowMs = Date.parse('2026-12-27T07:00:00.000Z');

  await assert.rejects(
    () =>
      runTryOnForUser(
        user.id,
        {
          avatarSource: 'L2_BLUR_FACE',
          avatarImageDataUrl: pngDataUrl('iso-avatar'),
          slots: { top: { label: '针织衫', imageDataUrl: pngDataUrl('iso-top') } },
        },
        { db, nowMs },
      ),
    (err: unknown) =>
      err instanceof TryOnProviderError &&
      err.code === 'MISSING_TRYON_API_KEY' &&
      err.statusCode === 503 &&
      !err.message.includes('sk-vlm-should-never-be-reused'),
  );

  // Quota must NOT be deducted when server key is missing
  const usage = await getUserDailyFreeTryOnUsage(user.id, db, nowMs);
  assert.equal(usage.remaining, 3);
});

test('TC-11 & TC-12 & TC-13 & TC-17: unbilled error refunds quota, timeout retains global cap, cap blocks excess, errors never leak key', async () => {
  process.env.TRYON_PROVIDER = 'volcengine';
  process.env.TRYON_VOLCENGINE_API_KEY = 'sk-super-secret-tryon-key';
  process.env.DAILY_LIVE_TRYON_CAP = '1';

  const { user } = await registerAccount(
    { username: 'day5_bill', email: 'day5_bill@example.com', password: 'Password123!' },
    db,
  );
  const nowMs = Date.parse('2026-12-27T08:00:00.000Z');

  // 1) Clearly unbilled 401 -> refunds both user quota and global cap slot, does not leak key
  await assert.rejects(
    () =>
      runTryOnForUser(
        user.id,
        {
          avatarSource: 'L3_FULL_LOCAL',
          avatarImageDataUrl: pngDataUrl('bill-av-1'),
          slots: { top: { label: '外套', imageDataUrl: pngDataUrl('bill-top-1') } },
        },
        {
          db,
          nowMs,
          fetchImpl: async () => new Response(JSON.stringify({ error: 'invalid key' }), { status: 401 }),
        },
      ),
    (err: unknown) =>
      err instanceof TryOnProviderError &&
      err.code === 'UPSTREAM_AUTH_FAILED' &&
      !err.message.includes('sk-super-secret-tryon-key'),
  );

  assert.equal((await getUserDailyFreeTryOnUsage(user.id, db, nowMs)).remaining, 3);

  // 2) Uncertain timeout -> conservatively retains global cap slot (1/1)
  await assert.rejects(
    () =>
      runTryOnForUser(
        user.id,
        {
          avatarSource: 'L3_FULL_LOCAL',
          avatarImageDataUrl: pngDataUrl('bill-av-2'),
          slots: { top: { label: '外套', imageDataUrl: pngDataUrl('bill-top-2') } },
        },
        {
          db,
          nowMs,
          fetchImpl: async () => {
            const abortErr = new Error('The operation was aborted');
            abortErr.name = 'AbortError';
            throw abortErr;
          },
        },
      ),
    (err: unknown) => err instanceof TryOnProviderError && err.code === 'UPSTREAM_TIMEOUT',
  );

  // 3) Next live call is blocked by DAILY_LIVE_TRYON_CAP=1, and user quota is NOT additionally burned
  const remainingBeforeCapBlock = (await getUserDailyFreeTryOnUsage(user.id, db, nowMs)).remaining;
  await assert.rejects(
    () =>
      runTryOnForUser(
        user.id,
        {
          avatarSource: 'L3_FULL_LOCAL',
          avatarImageDataUrl: pngDataUrl('bill-av-3'),
          slots: { top: { label: '外套', imageDataUrl: pngDataUrl('bill-top-3') } },
        },
        { db, nowMs },
      ),
    (err: unknown) =>
      err instanceof TryOnProviderError &&
      err.code === 'LIVE_TRYON_DAILY_CAP_REACHED' &&
      err.statusCode === 429,
  );
  assert.equal(
    (await getUserDailyFreeTryOnUsage(user.id, db, nowMs)).remaining,
    remainingBeforeCapBlock,
  );
});

test('TC-08 & TC-09 & TC-10 & TC-18: validation, unexpected fields, BYOK pairing, and cross-user analysisId ownership check', async () => {
  const { user: alice } = await registerAccount(
    { username: 'day5_val_a', email: 'day5_val_a@example.com', password: 'Password123!' },
    db,
  );
  const { user: bob } = await registerAccount(
    { username: 'day5_val_b', email: 'day5_val_b@example.com', password: 'Password123!' },
    db,
  );

  const bobAnalysis = await analyzeGarmentForUser(
    bob.id,
    { garmentImageDataUrl: pngDataUrl('bob-garment') },
    { db },
  );

  // Cross-user analysisId blocked with 403
  await assert.rejects(
    () =>
      runTryOnForUser(
        alice.id,
        {
          avatarSource: 'L1_PRESET',
          presetAvatarId: 'female-standard-m',
          slots: { top: { analysisId: bobAnalysis.analysis.id, label: '偷窥' } },
        },
        { db },
      ),
    (err: unknown) =>
      err instanceof TryOnProviderError &&
      err.code === 'ANALYSIS_FORBIDDEN' &&
      err.statusCode === 403,
  );

  // Missing analysisId -> 404
  await assert.rejects(
    () =>
      runTryOnForUser(
        alice.id,
        {
          avatarSource: 'L1_PRESET',
          presetAvatarId: 'female-standard-m',
          slots: { top: { analysisId: 'non-existent-id', label: '不存在' } },
        },
        { db },
      ),
    (err: unknown) =>
      err instanceof TryOnProviderError &&
      err.code === 'ANALYSIS_NOT_FOUND' &&
      err.statusCode === 404,
  );

  // Empty slots -> 400 NO_ACTIVE_SLOTS
  await assert.rejects(
    () =>
      runTryOnForUser(
        alice.id,
        { avatarSource: 'L1_PRESET', presetAvatarId: 'female-standard-m', slots: {} },
        { db },
      ),
    (err: unknown) => err instanceof TryOnProviderError && err.code === 'NO_ACTIVE_SLOTS',
  );

  // Unexpected field -> 400 UNEXPECTED_FIELD
  await assert.rejects(
    () =>
      runTryOnForUser(
        alice.id,
        {
          avatarSource: 'L1_PRESET',
          presetAvatarId: 'female-standard-m',
          slots: { top: { label: '上衣', imageDataUrl: pngDataUrl('val-top') } },
          extraEvilField: true,
        },
        { db },
      ),
    (err: unknown) => err instanceof TryOnProviderError && err.code === 'UNEXPECTED_FIELD',
  );

  // byokProvider without byokApiKey -> 400 BYOK_KEY_REQUIRED_FOR_OVERRIDE
  await assert.rejects(
    () =>
      runTryOnForUser(
        alice.id,
        {
          avatarSource: 'L1_PRESET',
          presetAvatarId: 'female-standard-m',
          slots: { top: { label: '上衣', imageDataUrl: pngDataUrl('val-top-2') } },
          byokProvider: 'volcengine',
        },
        { db },
      ),
    (err: unknown) =>
      err instanceof TryOnProviderError && err.code === 'BYOK_KEY_REQUIRED_FOR_OVERRIDE',
  );
});

test('TC-14 & TC-15 & TC-19: route rejects non-JSON (415), cross-origin (403), unauthenticated (401), and fallback watermark text is explicit', async () => {
  const nonJsonReq = new Request('http://localhost:3000/api/tryon', {
    method: 'POST',
    headers: {
      Origin: 'http://localhost:3000',
      'Content-Type': 'text/plain',
    },
    body: '{}',
  });
  assert.equal((await postTryOnRoute(nonJsonReq)).status, 415);

  const crossOriginReq = new Request('http://localhost:3000/api/tryon', {
    method: 'POST',
    headers: {
      Origin: 'https://evil.example.com',
      'Content-Type': 'application/json',
    },
    body: '{}',
  });
  assert.equal((await postTryOnRoute(crossOriginReq)).status, 403);

  const unauthReq = new Request('http://localhost:3000/api/tryon', {
    method: 'POST',
    headers: {
      Origin: 'http://localhost:3000',
      'Content-Type': 'application/json',
    },
    body: '{}',
  });
  assert.equal((await postTryOnRoute(unauthReq)).status, 401);

  assert.equal(LOCAL_FALLBACK_WATERMARK_TEXT, '本地简易预览（非 AI 试穿效果）');
});

test('Regression: Volcengine forwards avatar + all slot images as array, ignores generic clipboard name, and defaults timeout to 90s', async () => {
  process.env.TRYON_PROVIDER = 'volcengine';
  process.env.TRYON_VOLCENGINE_API_KEY = 'sk-volc-multi-ref-test';
  delete process.env.TRYON_TIMEOUT_MS;

  assert.equal(resolveTryOnTimeoutMs(), 90_000);
  process.env.TRYON_TIMEOUT_MS = '60000';
  assert.equal(resolveTryOnTimeoutMs(), 60_000);
  delete process.env.TRYON_TIMEOUT_MS;

  const { user } = await registerAccount(
    { username: 'day5_multi', email: 'day5_multi@example.com', password: 'Password123!' },
    db,
  );
  const nowMs = Date.parse('2026-12-27T09:00:00.000Z');

  let capturedBody: Record<string, unknown> | null = null;
  const res = await runTryOnForUser(
    user.id,
    {
      avatarSource: 'L3_FULL_LOCAL',
      avatarImageDataUrl: pngDataUrl('ref-avatar'),
      slots: {
        top: { label: 'image', imageDataUrl: pngDataUrl('ref-top') },
        bottom: { label: '高腰直筒裤', imageDataUrl: pngDataUrl('ref-bottom') },
      },
    },
    {
      db,
      nowMs,
      fetchImpl: async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(
          JSON.stringify({ data: [{ b64_json: BASE_PNG.toString('base64') }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    },
  );

  assert.equal(res.ok, true);
  assert.ok(capturedBody);
  const imgs = (capturedBody as { image?: unknown }).image;
  assert.ok(Array.isArray(imgs), 'Volcengine payload must send image array for multi-slot try-on');
  assert.equal(imgs.length, 3, 'Must include avatar base + top + bottom reference images');

  const prompt = String((capturedBody as { prompt?: unknown }).prompt ?? '');
  assert.match(prompt, /图1/);
  assert.match(prompt, /图2/);
  assert.match(prompt, /图3/);
  assert.match(prompt, /高腰直筒裤/);
  assert.doesNotMatch(prompt, /（image）/);
});

test('Local repeat-generation cache signature matches identical outfit and changes on different garment or avatar', async () => {
  const sigA1 = await computeTryOnSignature({
    avatarSource: 'L3_FULL_LOCAL',
    presetAvatarId: null,
    avatarImageDataUrl: pngDataUrl('sig-av-1'),
    slots: {
      top: { label: '针织衫', imageDataUrl: pngDataUrl('sig-top-1') },
      bottom: { label: '牛仔裤', imageDataUrl: pngDataUrl('sig-bottom-1') },
    },
  });

  const sigA2 = await computeTryOnSignature({
    avatarSource: 'L3_FULL_LOCAL',
    presetAvatarId: null,
    avatarImageDataUrl: pngDataUrl('sig-av-1'),
    slots: {
      bottom: { label: '牛仔裤', imageDataUrl: pngDataUrl('sig-bottom-1') },
      top: { label: '针织衫', imageDataUrl: pngDataUrl('sig-top-1') },
    },
  });

  const sigDifferentGarment = await computeTryOnSignature({
    avatarSource: 'L3_FULL_LOCAL',
    presetAvatarId: null,
    avatarImageDataUrl: pngDataUrl('sig-av-1'),
    slots: {
      top: { label: '卫衣', imageDataUrl: pngDataUrl('sig-top-2') },
      bottom: { label: '牛仔裤', imageDataUrl: pngDataUrl('sig-bottom-1') },
    },
  });

  assert.equal(sigA1, sigA2, 'Identical avatar + slots must yield identical cache signature regardless of key order');
  assert.notEqual(sigA1, sigDifferentGarment, 'Different garment must yield a new signature so quota applies');
});

test('DeepSeek review regressions: email-bound daily quota survives delete+re-register, DashScope poll errors stay uncertain, accessory tip filters hats, live rejects analysisId-only', async () => {
  // 1) Accessory tip only triggers on fine jewelry
  assert.equal(formatAccessoryTipIfNeeded({ hasAccessorySlot: true, accessoryLabel: '棒球帽' }), null);
  assert.equal(formatAccessoryTipIfNeeded({ hasAccessorySlot: true, accessoryLabel: '珍珠耳环' }), ACCESSORY_DETAIL_TIP);

  // 2) Delete + re-register with same email preserves today's used quota
  const sharedEmail = 'reregister_day5@example.com';
  const nowMs = Date.parse('2026-12-27T10:00:00.000Z');
  const { user: firstUser } = await registerAccount(
    { username: 'day5_re_1', email: sharedEmail, password: 'Password123!' },
    db,
  );
  await runTryOnForUser(
    firstUser.id,
    {
      avatarSource: 'L1_PRESET',
      presetAvatarId: 'female-standard-m',
      slots: { top: { label: '针织衫', imageDataUrl: pngDataUrl('re-top-1') } },
    },
    { db, nowMs },
  );
  assert.equal((await getUserDailyFreeTryOnUsage(firstUser.id, db, nowMs, sharedEmail)).remaining, 2);

  await db.user.delete({ where: { id: firstUser.id } });
  const { user: secondUser } = await registerAccount(
    { username: 'day5_re_2', email: sharedEmail, password: 'Password123!' },
    db,
  );
  assert.equal(
    (await getUserDailyFreeTryOnUsage(secondUser.id, db, nowMs, secondUser.email)).remaining,
    2,
    'Re-registering with the same email must NOT reset today free try-on quota',
  );

  // 3) Live provider rejects analysisId-only slot instead of silently dropping it
  process.env.TRYON_PROVIDER = 'volcengine';
  process.env.TRYON_VOLCENGINE_API_KEY = 'sk-volc-test-slot-check';
  const analysis = await analyzeGarmentForUser(
    secondUser.id,
    { garmentImageDataUrl: pngDataUrl('slot-check-g') },
    { db },
  );
  await assert.rejects(
    () =>
      runTryOnForUser(
        secondUser.id,
        {
          avatarSource: 'L3_FULL_LOCAL',
          avatarImageDataUrl: pngDataUrl('slot-check-av'),
          slots: { top: { analysisId: analysis.analysis.id, label: '衬衫' } },
        },
        { db, nowMs },
      ),
    (err: unknown) => err instanceof TryOnProviderError && err.code === 'SLOT_IMAGE_REQUIRED',
  );

  // 4) DashScope post-submit poll failure must stay isClearlyUnbilled=false (conservatively retain global cap)
  process.env.TRYON_PROVIDER = 'dashscope';
  process.env.TRYON_DASHSCOPE_API_KEY = 'sk-dash-poll-test';
  process.env.DAILY_LIVE_TRYON_CAP = '1';
  let callCount = 0;
  await assert.rejects(
    () =>
      runTryOnForUser(
        secondUser.id,
        {
          avatarSource: 'L3_FULL_LOCAL',
          avatarImageDataUrl: pngDataUrl('poll-av'),
          slots: { top: { label: '上衣', imageDataUrl: pngDataUrl('poll-top') } },
        },
        {
          db,
          nowMs,
          pollIntervalMs: 1,
          fetchImpl: async () => {
            callCount += 1;
            if (callCount === 1) {
              return new Response(
                JSON.stringify({ output: { task_id: 'task-12345' } }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
              );
            }
            return new Response(JSON.stringify({ error: 'rate limit' }), { status: 429 });
          },
        },
      ),
    (err: unknown) =>
      err instanceof TryOnProviderError && err.isClearlyUnbilled === false,
  );
  // Global cap (1) must remain occupied after post-submit poll failure
  await assert.rejects(
    () =>
      runTryOnForUser(
        secondUser.id,
        {
          avatarSource: 'L3_FULL_LOCAL',
          avatarImageDataUrl: pngDataUrl('poll-av-2'),
          slots: { top: { label: '上衣', imageDataUrl: pngDataUrl('poll-top-2') } },
        },
        { db, nowMs },
      ),
    (err: unknown) =>
      err instanceof TryOnProviderError && err.code === 'LIVE_TRYON_DAILY_CAP_REACHED',
  );
});
