import assert from 'node:assert/strict';
import test, { after, before, beforeEach } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { POST as postModelAvatarRoute } from '../src/app/api/model-avatar/route.ts';
import { POST as postTryOnRoute } from '../src/app/api/tryon/route.ts';
import { analyzeGarmentForUser } from '../src/lib/analyze.ts';
import { SESSION_COOKIE_NAME, registerAccount } from '../src/lib/auth.ts';
import { computeTryOnCompressedDimensions } from '../src/lib/image-privacy.ts';
import {
  DEFAULT_DASHSCOPE_FAST_TRYON_MODEL,
  DEFAULT_DASHSCOPE_TRYON_MODEL,
  DEFAULT_VOLCENGINE_TRYON_MODEL,
  TryOnProviderError,
  computeDashScopePollDelayMs,
  resolveConfiguredTryOnModel,
  resolveVolcengineResponseFormat,
} from '../src/lib/providers/tryon-provider.ts';
import { getUserDailyFreeTryOnUsage } from '../src/lib/quota.ts';
import { runTryOnForUser } from '../src/lib/tryon.ts';
import {
  computeTryOnSignature,
  formatTryOnModelLabel,
  formatTryOnTimingsTooltip,
  getTryOnProgressStage,
} from '../src/lib/tryon-shared.ts';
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

function pngBase64(salt: string): string {
  return Buffer.concat([BASE_PNG, Buffer.from(salt, 'utf8')]).toString('base64');
}

function resetEnv() {
  delete process.env.TRYON_PROVIDER;
  delete process.env.TRYON_DASHSCOPE_API_KEY;
  delete process.env.TRYON_DASHSCOPE_MODEL;
  delete process.env.TRYON_DASHSCOPE_FAST_MODEL;
  delete process.env.TRYON_VOLCENGINE_API_KEY;
  delete process.env.TRYON_VOLCENGINE_MODEL;
  delete process.env.TRYON_VOLCENGINE_FAST_MODEL;
  delete process.env.TRYON_VOLCENGINE_RESPONSE_FORMAT;
  delete process.env.DAILY_LIVE_TRYON_CAP;
  delete process.env.DAILY_FREE_TRYON_LIMIT;
  process.env.VLM_PROVIDER = 'mock';
  process.env.TRYON_PROVIDER = 'mock';
}

function assertValidTimings(timings: Record<string, unknown>) {
  const keys = [
    'parseAndValidateMs',
    'quotaReserveMs',
    'upstreamSubmitMs',
    'upstreamInferMs',
    'resultDecodeMs',
    'totalMs',
  ];
  for (const key of keys) {
    const val = timings[key];
    assert.equal(typeof val, 'number', `timings.${key} must be number`);
    assert.ok(Number.isInteger(val) && (val as number) >= 0, `timings.${key} must be non-negative int`);
  }
}

before(async () => {
  const created = await createIsolatedTestDatabase('fitcheck-tryon-speed-');
  db = created.db;
  cleanupDb = created.cleanup;
  globalPrismaSlot.fitcheckPrismaOverride = db;
});

beforeEach(() => {
  resetEnv();
});

after(async () => {
  resetEnv();
  delete globalPrismaSlot.fitcheckPrismaOverride;
  if (cleanupDb) {
    await cleanupDb();
  }
});

test('TC-01: timings returned with all 6 non-negative integer fields & no secret/image leakage', async () => {
  process.env.TRYON_PROVIDER = 'volcengine';
  process.env.TRYON_VOLCENGINE_API_KEY = 'secret-volc-key-should-never-leak';
  const { user } = await registerAccount(
    { username: 'speed_tc01', email: 'speed_tc01@example.com', password: 'Password123!' },
    db,
  );
  const avatarImg = pngDataUrl('avatar-tc01');
  const topImg = pngDataUrl('top-tc01');

  const res = await runTryOnForUser(
    user.id,
    {
      avatarSource: 'L2_BLUR_FACE',
      avatarImageDataUrl: avatarImg,
      slots: { top: { label: '白衬衫', imageDataUrl: topImg } },
    },
    {
      db,
      nowMs: Date.parse('2026-12-29T04:00:00.000Z'),
      fetchImpl: async () =>
        new Response(JSON.stringify({ data: [{ b64_json: pngBase64('result-tc01') }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    },
  );

  assert.equal(res.ok, true);
  assert.equal(res.speedMode, 'fast');
  assertValidTimings(res.timings as unknown as Record<string, unknown>);
  assert.equal(res.timings.upstreamSubmitMs, 0);

  const timingJson = JSON.stringify(res.timings);
  assert.ok(!timingJson.includes('secret-volc-key-should-never-leak'));
  assert.ok(!timingJson.includes('data:image/'));
});

test('TC-02: Volcengine watermark/optimize_prompt_options, model routing, DashScope models and adaptive poll delays', async () => {
  // Model routing defaults
  assert.equal(resolveConfiguredTryOnModel('volcengine', 'quality'), DEFAULT_VOLCENGINE_TRYON_MODEL);
  assert.equal(resolveConfiguredTryOnModel('volcengine', 'fast'), DEFAULT_VOLCENGINE_TRYON_MODEL);
  process.env.TRYON_VOLCENGINE_MODEL = 'volc-quality-custom';
  assert.equal(resolveConfiguredTryOnModel('volcengine', 'fast'), 'volc-quality-custom');
  process.env.TRYON_VOLCENGINE_FAST_MODEL = 'volc-fast-custom';
  assert.equal(resolveConfiguredTryOnModel('volcengine', 'fast'), 'volc-fast-custom');
  assert.equal(resolveConfiguredTryOnModel('volcengine', 'quality'), 'volc-quality-custom');

  assert.equal(resolveConfiguredTryOnModel('dashscope', 'fast'), DEFAULT_DASHSCOPE_FAST_TRYON_MODEL);
  assert.equal(resolveConfiguredTryOnModel('dashscope', 'quality'), DEFAULT_DASHSCOPE_TRYON_MODEL);

  // DashScope adaptive polling schedule
  assert.equal(computeDashScopePollDelayMs(1), 2_000);
  assert.equal(computeDashScopePollDelayMs(2), 2_000);
  assert.equal(computeDashScopePollDelayMs(3), 2_000);
  assert.equal(computeDashScopePollDelayMs(4), 800);
  assert.equal(computeDashScopePollDelayMs(10), 800);
  assert.equal(computeDashScopePollDelayMs(1, 1), 1);
  assert.equal(computeDashScopePollDelayMs(5, 0), 0);

  // Volcengine request payload check for fast vs quality
  process.env.TRYON_PROVIDER = 'volcengine';
  process.env.TRYON_VOLCENGINE_API_KEY = 'test-volc-key-tc02';
  const { user } = await registerAccount(
    { username: 'speed_tc02', email: 'speed_tc02@example.com', password: 'Password123!' },
    db,
  );
  const capturedPayloads: Array<Record<string, unknown>> = [];
  const fakeFetch: typeof fetch = async (_url, init) => {
    capturedPayloads.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    return new Response(JSON.stringify({ data: [{ b64_json: pngBase64('res-tc02') }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const fastRes = await runTryOnForUser(
    user.id,
    {
      avatarSource: 'L2_BLUR_FACE',
      avatarImageDataUrl: pngDataUrl('avatar-tc02'),
      speedMode: 'fast',
      slots: { top: { label: '针织开衫', imageDataUrl: pngDataUrl('top-tc02') } },
    },
    { db, nowMs: Date.parse('2026-12-29T04:00:00.000Z'), fetchImpl: fakeFetch },
  );
  assert.equal(fastRes.model, 'volc-fast-custom');
  assert.equal(fastRes.speedMode, 'fast');
  assert.equal(capturedPayloads[0].watermark, false);
  assert.deepEqual(capturedPayloads[0].optimize_prompt_options, { mode: 'fast' });

  const qualityRes = await runTryOnForUser(
    user.id,
    {
      avatarSource: 'L2_BLUR_FACE',
      avatarImageDataUrl: pngDataUrl('avatar-tc02'),
      speedMode: 'quality',
      slots: { top: { label: '针织开衫', imageDataUrl: pngDataUrl('top-tc02') } },
    },
    { db, nowMs: Date.parse('2026-12-29T04:00:00.000Z'), fetchImpl: fakeFetch },
  );
  assert.equal(qualityRes.model, 'volc-quality-custom');
  assert.equal(qualityRes.speedMode, 'quality');
  assert.equal(capturedPayloads[1].watermark, false);
  assert.equal('optimize_prompt_options' in capturedPayloads[1], false);
});

test('TC-03: resolveVolcengineResponseFormat defaults to b64_json, supports url, and handles both response shapes', async () => {
  assert.equal(resolveVolcengineResponseFormat(), 'b64_json');
  assert.equal(resolveVolcengineResponseFormat('URL'), 'url');
  assert.equal(resolveVolcengineResponseFormat('b64_json'), 'b64_json');
  assert.equal(resolveVolcengineResponseFormat('invalid'), 'b64_json');

  process.env.TRYON_PROVIDER = 'volcengine';
  process.env.TRYON_VOLCENGINE_API_KEY = 'test-volc-key-tc03';
  const { user } = await registerAccount(
    { username: 'speed_tc03', email: 'speed_tc03@example.com', password: 'Password123!' },
    db,
  );

  // b64_json default
  let sentFormat: unknown = null;
  const b64Res = await runTryOnForUser(
    user.id,
    {
      avatarSource: 'L2_BLUR_FACE',
      avatarImageDataUrl: pngDataUrl('avatar-tc03'),
      slots: { top: { label: '衬衫', imageDataUrl: pngDataUrl('top-tc03') } },
    },
    {
      db,
      nowMs: Date.parse('2026-12-29T04:00:00.000Z'),
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        sentFormat = body.response_format;
        return new Response(JSON.stringify({ data: [{ b64_json: pngBase64('res-b64') }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    },
  );
  assert.equal(sentFormat, 'b64_json');
  assert.ok(b64Res.resultImageDataUrl.startsWith('data:image/png;base64,'));

  // url via env override
  process.env.TRYON_VOLCENGINE_RESPONSE_FORMAT = 'url';
  const resultPngBytes = Buffer.concat([BASE_PNG, Buffer.from('res-url', 'utf8')]);
  const urlRes = await runTryOnForUser(
    user.id,
    {
      avatarSource: 'L2_BLUR_FACE',
      avatarImageDataUrl: pngDataUrl('avatar-tc03'),
      slots: { top: { label: '衬衫', imageDataUrl: pngDataUrl('top-tc03') } },
    },
    {
      db,
      nowMs: Date.parse('2026-12-29T04:00:00.000Z'),
      fetchImpl: async (url, init) => {
        const urlStr = String(url);
        if (urlStr.includes('images/generations')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          sentFormat = body.response_format;
          return new Response(
            JSON.stringify({ data: [{ url: 'https://cdn.example.com/tryon-result.png' }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(resultPngBytes, {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      },
    },
  );
  assert.equal(sentFormat, 'url');
  assert.ok(urlRes.resultImageDataUrl.startsWith('data:image/png;base64,'));
});

test('TC-05: invalid speedMode returns 400 INVALID_SPEED_MODE without deducting quota', async () => {
  const { user } = await registerAccount(
    { username: 'speed_tc05', email: 'speed_tc05@example.com', password: 'Password123!' },
    db,
  );
  const nowMs = Date.parse('2026-12-29T04:00:00.000Z');

  for (const badMode of ['ultra', 123]) {
    await assert.rejects(
      () =>
        runTryOnForUser(
          user.id,
          {
            avatarSource: 'L1_PRESET',
            presetAvatarId: 'female-standard-m',
            speedMode: badMode,
            slots: { top: { label: '白 T 恤', imageDataUrl: pngDataUrl('top-tc05') } },
          },
          { db, nowMs },
        ),
      (err: unknown) =>
        err instanceof TryOnProviderError &&
        err.statusCode === 400 &&
        err.code === 'INVALID_SPEED_MODE' &&
        err.isClearlyUnbilled === true,
    );
  }

  const usage = await getUserDailyFreeTryOnUsage(user.id, db, nowMs);
  assert.equal(usage.used, 0);
  assert.equal(usage.remaining, 3);
});

test('TC-06: HTTP 400 on optimize_prompt_options retries once without it; 401/429/500 do NOT retry', async () => {
  process.env.TRYON_PROVIDER = 'volcengine';
  process.env.TRYON_VOLCENGINE_API_KEY = 'test-volc-key-tc06';
  process.env.DAILY_LIVE_TRYON_CAP = '10';
  const { user } = await registerAccount(
    { username: 'speed_tc06', email: 'speed_tc06@example.com', password: 'Password123!' },
    db,
  );
  const nowMs = Date.parse('2026-12-29T04:00:00.000Z');

  // 400 triggers single retry without optimize_prompt_options (keeping watermark: false)
  const retryBodies: Array<Record<string, unknown>> = [];
  const retryRes = await runTryOnForUser(
    user.id,
    {
      avatarSource: 'L2_BLUR_FACE',
      avatarImageDataUrl: pngDataUrl('avatar-tc06'),
      speedMode: 'fast',
      slots: { top: { label: '风衣', imageDataUrl: pngDataUrl('top-tc06') } },
    },
    {
      db,
      nowMs,
      fetchImpl: async (_url, init) => {
        retryBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        if (retryBodies.length === 1) {
          return new Response(JSON.stringify({ error: { message: 'unsupported param' } }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ data: [{ b64_json: pngBase64('res-retry') }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    },
  );
  assert.equal(retryRes.ok, true);
  assert.equal(retryBodies.length, 2);
  assert.deepEqual(retryBodies[0].optimize_prompt_options, { mode: 'fast' });
  assert.equal(retryBodies[0].watermark, false);
  assert.equal('optimize_prompt_options' in retryBodies[1], false);
  assert.equal(retryBodies[1].watermark, false);

  // 401, 429, 500 must NOT retry
  for (const status of [401, 429, 500]) {
    let calls = 0;
    await assert.rejects(
      () =>
        runTryOnForUser(
          user.id,
          {
            avatarSource: 'L2_BLUR_FACE',
            avatarImageDataUrl: pngDataUrl('avatar-tc06'),
            speedMode: 'fast',
            byokApiKey: 'byok-tc06-test-key',
            byokProvider: 'volcengine',
            slots: { top: { label: '风衣', imageDataUrl: pngDataUrl('top-tc06') } },
          },
          {
            db,
            nowMs,
            fetchImpl: async () => {
              calls += 1;
              return new Response(JSON.stringify({ error: 'fail' }), {
                status,
                headers: { 'Content-Type': 'application/json' },
              });
            },
          },
        ),
      (err: unknown) => err instanceof TryOnProviderError,
    );
    assert.equal(calls, 1, `HTTP ${status} must not retry`);
  }
});

test('TC-07: non-HTTPS url rejected cleanly with isClearlyUnbilled=false (retains global cap)', async () => {
  process.env.TRYON_PROVIDER = 'volcengine';
  process.env.TRYON_VOLCENGINE_API_KEY = 'test-volc-key-tc07';
  process.env.DAILY_LIVE_TRYON_CAP = '1';
  const { user } = await registerAccount(
    { username: 'speed_tc07', email: 'speed_tc07@example.com', password: 'Password123!' },
    db,
  );
  const nowMs = Date.parse('2026-12-30T04:00:00.000Z');

  await assert.rejects(
    () =>
      runTryOnForUser(
        user.id,
        {
          avatarSource: 'L2_BLUR_FACE',
          avatarImageDataUrl: pngDataUrl('avatar-tc07'),
          slots: { top: { label: '夹克', imageDataUrl: pngDataUrl('top-tc07') } },
        },
        {
          db,
          nowMs,
          fetchImpl: async () =>
            new Response(
              JSON.stringify({ data: [{ url: 'http://insecure.example.com/result.png' }] }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
        },
      ),
    (err: unknown) =>
      err instanceof TryOnProviderError &&
      err.code === 'UPSTREAM_PARSE_ERROR' &&
      err.isClearlyUnbilled === false,
  );

  // Global cap of 1 must be conservatively retained
  await assert.rejects(
    () =>
      runTryOnForUser(
        user.id,
        {
          avatarSource: 'L2_BLUR_FACE',
          avatarImageDataUrl: pngDataUrl('avatar-tc07'),
          slots: { top: { label: '夹克', imageDataUrl: pngDataUrl('top-tc07') } },
        },
        {
          db,
          nowMs,
          fetchImpl: async () =>
            new Response(JSON.stringify({ data: [{ b64_json: pngBase64('should-not-run') }] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
        },
      ),
    (err: unknown) => err instanceof TryOnProviderError && err.code === 'LIVE_TRYON_DAILY_CAP_REACHED',
  );
});

test('TC-08: omitted speedMode succeeds backward-compatibly', async () => {
  const { user } = await registerAccount(
    { username: 'speed_tc08', email: 'speed_tc08@example.com', password: 'Password123!' },
    db,
  );
  const res = await runTryOnForUser(
    user.id,
    {
      avatarSource: 'L1_PRESET',
      presetAvatarId: 'female-standard-m',
      slots: { top: { label: '条纹衫', imageDataUrl: pngDataUrl('top-tc08') } },
    },
    { db, nowMs: Date.parse('2026-12-29T04:00:00.000Z') },
  );
  assert.equal(res.ok, true);
  assert.equal(res.speedMode, 'fast');
  assertValidTimings(res.timings as unknown as Record<string, unknown>);
});

test('TC-09: computeTryOnSignature matches when omitted/identical and differs between fast and quality', async () => {
  const base = {
    avatarSource: 'L1_PRESET' as const,
    presetAvatarId: 'female-standard-m',
    avatarImageDataUrl: null,
    slots: { top: { label: '毛衣', imageDataUrl: pngDataUrl('top-tc09') } },
  };
  const sigOmitted1 = await computeTryOnSignature(base);
  const sigOmitted2 = await computeTryOnSignature({ ...base });
  const sigFast1 = await computeTryOnSignature({ ...base, speedMode: 'fast' });
  const sigFast2 = await computeTryOnSignature({ ...base, speedMode: 'fast' });
  const sigQuality = await computeTryOnSignature({ ...base, speedMode: 'quality' });

  assert.equal(sigOmitted1, sigOmitted2);
  assert.equal(sigFast1, sigFast2);
  assert.notEqual(sigFast1, sigQuality);
});

test('TC-11: unauthenticated request with speedMode returns 401, cross-user analysisId returns 403, unknown field returns 400', async () => {
  const unauthReq = new Request('http://localhost:3000/api/tryon', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:3000',
    },
    body: JSON.stringify({
      avatarSource: 'L1_PRESET',
      presetAvatarId: 'female-standard-m',
      speedMode: 'fast',
      slots: { top: { label: '衬衫', imageDataUrl: pngDataUrl('top-tc11') } },
    }),
  });
  const unauthRes = await postTryOnRoute(unauthReq);
  assert.equal(unauthRes.status, 401);

  const { user: alice } = await registerAccount(
    { username: 'speed_tc11_a', email: 'speed_tc11_a@example.com', password: 'Password123!' },
    db,
  );
  const { user: bob } = await registerAccount(
    { username: 'speed_tc11_b', email: 'speed_tc11_b@example.com', password: 'Password123!' },
    db,
  );
  const aliceAnalysis = await analyzeGarmentForUser(
    alice.id,
    { garmentImageDataUrl: pngDataUrl('alice-garment-tc11') },
    { db },
  );

  await assert.rejects(
    () =>
      runTryOnForUser(
        bob.id,
        {
          avatarSource: 'L1_PRESET',
          presetAvatarId: 'female-standard-m',
          speedMode: 'fast',
          slots: { top: { analysisId: aliceAnalysis.analysis.id } },
        },
        { db },
      ),
    (err: unknown) => err instanceof TryOnProviderError && err.statusCode === 403 && err.code === 'ANALYSIS_FORBIDDEN',
  );

  await assert.rejects(
    () =>
      runTryOnForUser(
        bob.id,
        {
          avatarSource: 'L1_PRESET',
          presetAvatarId: 'female-standard-m',
          speedMode: 'fast',
          unexpectedExtraField: true,
          slots: { top: { label: '衬衫', imageDataUrl: pngDataUrl('top-tc11') } },
        },
        { db },
      ),
    (err: unknown) => err instanceof TryOnProviderError && err.statusCode === 400 && err.code === 'UNEXPECTED_FIELD',
  );
});

test('Review #11: computeTryOnCompressedDimensions boundaries, shared UI helpers, and model-avatar watermark:false', async () => {
  // 1. computeTryOnCompressedDimensions boundaries
  const downscaled = computeTryOnCompressedDimensions(1792, 1344);
  assert.deepEqual(downscaled, { width: 896, height: 672 });

  const portrait = computeTryOnCompressedDimensions(1200, 1800);
  assert.deepEqual(portrait, { width: 597, height: 896 });

  const small = computeTryOnCompressedDimensions(640, 480);
  assert.deepEqual(small, { width: 640, height: 480 });

  const clampedMax = computeTryOnCompressedDimensions(2000, 1000, 99999);
  assert.deepEqual(clampedMax, { width: 2000, height: 1000 });

  const clampedMin = computeTryOnCompressedDimensions(1000, 500, 10);
  assert.deepEqual(clampedMin, { width: 128, height: 64 });

  // 2. formatTryOnModelLabel
  assert.equal(formatTryOnModelLabel('mock', 'fitcheck-mock-tryon-v1'), 'Mock 零费用试穿示意图');
  assert.equal(formatTryOnModelLabel('dashscope', 'aitryon'), '阿里云百炼 aitryon');
  assert.equal(formatTryOnModelLabel('dashscope', ''), '阿里云百炼试穿');
  assert.equal(formatTryOnModelLabel('volcengine', 'doubao-seedream-5-0-pro-260628'), '火山方舟 doubao-seedream-5-0-pro-260628');
  assert.equal(formatTryOnModelLabel('volcengine', null), '火山方舟 Seedream');
  assert.equal(formatTryOnModelLabel('unknown', null), 'AI 试穿成片');

  // 3. getTryOnProgressStage
  const stage1 = getTryOnProgressStage(0);
  assert.equal(stage1.step, 1);
  assert.equal(stage1.percent, 8);
  const stage1End = getTryOnProgressStage(799);
  assert.equal(stage1End.step, 1);
  assert.ok(stage1End.percent <= 25);

  const stage2 = getTryOnProgressStage(800);
  assert.equal(stage2.step, 2);
  assert.equal(stage2.percent, 25);
  const stage2Mid = getTryOnProgressStage(6_400);
  assert.equal(stage2Mid.step, 2);
  assert.ok(stage2Mid.percent > 25 && stage2Mid.percent <= 82);

  const stage3 = getTryOnProgressStage(12_000);
  assert.equal(stage3.step, 3);
  assert.equal(stage3.percent, 82);
  const stage3Cap = getTryOnProgressStage(120_000);
  assert.equal(stage3Cap.step, 3);
  assert.equal(stage3Cap.percent, 95);

  // 4. formatTryOnTimingsTooltip
  assert.equal(
    formatTryOnTimingsTooltip({
      parseAndValidateMs: 3,
      quotaReserveMs: 24,
      upstreamSubmitMs: 0,
      upstreamInferMs: 23149,
      resultDecodeMs: 2,
      totalMs: 23178,
    }),
    '校验 3ms · 预扣 24ms · 推理 23.1s · 解码 2ms',
  );
  assert.equal(
    formatTryOnTimingsTooltip({
      parseAndValidateMs: 4,
      quotaReserveMs: 20,
      upstreamSubmitMs: 350,
      upstreamInferMs: 12000,
      resultDecodeMs: 180,
      totalMs: 12554,
    }),
    '校验 4ms · 预扣 20ms · 提交 350ms · 推理 12.0s · 解码 180ms',
  );

  // 5. POST /api/model-avatar sends watermark: false
  const prevModelAvatarEnabled = process.env.MODEL_AVATAR_ENABLED;
  process.env.MODEL_AVATAR_ENABLED = 'true';
  process.env.TRYON_PROVIDER = 'volcengine';
  process.env.TRYON_VOLCENGINE_API_KEY = 'test-volc-avatar-watermark';
  process.env.DAILY_LIVE_TRYON_CAP = '10';
  const { sessionToken } = await registerAccount(
    { username: 'speed_avatar_wm', email: 'speed_avatar_wm@example.com', password: 'Password123!' },
    db,
  );
  const originalFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> | null = null;
  globalThis.fetch = async (_url, init) => {
    capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    return new Response(JSON.stringify({ data: [{ b64_json: pngBase64('avatar-wm-res') }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const req = new Request('http://localhost:3000/api/model-avatar', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:3000',
        Cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
      },
      body: JSON.stringify({
        photoImageDataUrl: pngDataUrl('avatar-wm-src'),
        heightCm: 165,
        weightKg: 52,
        bodyShape: '均衡身型',
      }),
    });
    const res = await postModelAvatarRoute(req);
    assert.equal(res.status, 200);
    assert.ok(capturedBody);
    assert.equal((capturedBody as Record<string, unknown>).watermark, false);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevModelAvatarEnabled === undefined) delete process.env.MODEL_AVATAR_ENABLED;
    else process.env.MODEL_AVATAR_ENABLED = prevModelAvatarEnabled;
  }
});
