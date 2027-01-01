import assert from 'node:assert/strict';
import test, { after, before, beforeEach } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { POST as postModelAvatarRoute } from '../src/app/api/model-avatar/route.ts';
import { POST as postTryOnRoute } from '../src/app/api/tryon/route.ts';
import { analyzeGarmentForUser } from '../src/lib/analyze.ts';
import { SESSION_COOKIE_NAME, registerAccount } from '../src/lib/auth.ts';
import {
  computeTryOnCompressedDimensions,
  computeTryOnNormalizedCanvasLayout,
} from '../src/lib/image-privacy.ts';
import {
  DEFAULT_DASHSCOPE_FAST_TRYON_MODEL,
  DEFAULT_DASHSCOPE_TRYON_MODEL,
  DEFAULT_VOLCENGINE_TRYON_MODEL,
  TryOnProviderError,
  computeDashScopePollDelayMs,
  extractUpstreamErrorDetail,
  resolveConfiguredTryOnModel,
  resolveVolcengineResponseFormat,
  sanitizeTryOnPromptSlotLabel,
  sanitizeUpstreamErrorText,
  supportsVolcengineFastPromptOptimize,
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

test('Auto-normalize: computeTryOnNormalizedCanvasLayout handles normal, tiny, and extreme aspect ratio images', () => {
  // Normal portrait & landscape: zero padding, exact same dimensions
  assert.deepEqual(computeTryOnNormalizedCanvasLayout(1200, 1800), {
    canvasWidth: 597,
    canvasHeight: 896,
    drawX: 0,
    drawY: 0,
    drawWidth: 597,
    drawHeight: 896,
    wasPadded: false,
    wasScaled: true,
  });
  assert.deepEqual(computeTryOnNormalizedCanvasLayout(640, 480), {
    canvasWidth: 640,
    canvasHeight: 480,
    drawX: 0,
    drawY: 0,
    drawWidth: 640,
    drawHeight: 480,
    wasPadded: false,
    wasScaled: false,
  });

  // Tiny images: upscaled proportionally so shortest side >= 256 and longest <= 896
  assert.deepEqual(computeTryOnNormalizedCanvasLayout(10, 10), {
    canvasWidth: 256,
    canvasHeight: 256,
    drawX: 0,
    drawY: 0,
    drawWidth: 256,
    drawHeight: 256,
    wasPadded: false,
    wasScaled: true,
  });
  assert.deepEqual(computeTryOnNormalizedCanvasLayout(80, 100), {
    canvasWidth: 256,
    canvasHeight: 320,
    drawX: 0,
    drawY: 0,
    drawWidth: 256,
    drawHeight: 320,
    wasPadded: false,
    wasScaled: true,
  });

  // Extreme tall image: 400x2000 -> padded to 1:3 then scaled to 299x896 centered
  const tall = computeTryOnNormalizedCanvasLayout(400, 2000);
  assert.equal(tall.canvasWidth, 299);
  assert.equal(tall.canvasHeight, 896);
  assert.equal(tall.drawWidth, 179);
  assert.equal(tall.drawHeight, 896);
  assert.equal(tall.drawX, 60);
  assert.equal(tall.drawY, 0);
  assert.equal(tall.wasPadded, true);
  assert.equal(tall.wasScaled, true);

  // Extreme wide image: 2000x400 -> padded to 3:1 then scaled to 896x299 centered
  const wide = computeTryOnNormalizedCanvasLayout(2000, 400);
  assert.equal(wide.canvasWidth, 896);
  assert.equal(wide.canvasHeight, 299);
  assert.equal(wide.drawWidth, 896);
  assert.equal(wide.drawHeight, 179);
  assert.equal(wide.drawX, 0);
  assert.equal(wide.drawY, 60);
  assert.equal(wide.wasPadded, true);
  assert.equal(wide.wasScaled, true);

  // Tiny extreme tall image: 10x300 -> padded to 100x300 then scaled to 256x768
  const tinyTall = computeTryOnNormalizedCanvasLayout(10, 300);
  assert.equal(tinyTall.canvasWidth, 256);
  assert.equal(tinyTall.canvasHeight, 768);
  assert.ok(tinyTall.canvasWidth >= 256 && tinyTall.canvasHeight <= 896);
  assert.equal(tinyTall.wasPadded, true);
  assert.equal(tinyTall.wasScaled, true);
});

test('Volcengine Flash/Lite skips optimize_prompt_options; Pro safety block does not retry and rolls back quota', async () => {
  assert.equal(supportsVolcengineFastPromptOptimize('doubao-seedream-5-0-flash-260915'), false);
  assert.equal(supportsVolcengineFastPromptOptimize('doubao-seedream-5-0-lite'), false);
  assert.equal(supportsVolcengineFastPromptOptimize('doubao-seedream-5-0-pro-260628'), true);
  assert.equal(supportsVolcengineFastPromptOptimize('volc-fast-custom'), true);

  process.env.TRYON_PROVIDER = 'volcengine';
  process.env.TRYON_VOLCENGINE_API_KEY = 'ark-secret-key-12345678';
  process.env.TRYON_VOLCENGINE_FAST_MODEL = 'doubao-seedream-5-0-flash-260915';
  process.env.DAILY_LIVE_TRYON_CAP = '10';
  const { user } = await registerAccount(
    { username: 'speed_flash_400', email: 'speed_flash_400@example.com', password: 'Password123!' },
    db,
  );
  const nowMs = Date.parse('2026-12-30T04:00:00.000Z');

  // Flash model makes exactly 1 request without optimize_prompt_options
  const flashBodies: Array<Record<string, unknown>> = [];
  const flashRes = await runTryOnForUser(
    user.id,
    {
      avatarSource: 'L2_BLUR_FACE',
      avatarImageDataUrl: pngDataUrl('avatar-flash'),
      speedMode: 'fast',
      slots: { top: { label: '针织衫', imageDataUrl: pngDataUrl('top-flash') } },
    },
    {
      db,
      nowMs,
      fetchImpl: async (_url, init) => {
        flashBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
        return new Response(JSON.stringify({ data: [{ b64_json: pngBase64('res-flash') }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    },
  );
  assert.equal(flashRes.ok, true);
  assert.equal(flashBodies.length, 1);
  assert.equal('optimize_prompt_options' in flashBodies[0], false);
  assert.equal(flashBodies[0].model, 'doubao-seedream-5-0-flash-260915');

  // Pro model + safety block 400 must NOT retry and must roll back daily quota
  delete process.env.TRYON_VOLCENGINE_FAST_MODEL;
  const { user: safetyUser } = await registerAccount(
    { username: 'speed_safety', email: 'speed_safety@example.com', password: 'Password123!' },
    db,
  );
  const origWarn = console.warn;
  const warnLogs: unknown[][] = [];
  console.warn = (...args: unknown[]) => {
    warnLogs.push(args);
  };
  let safetyCalls = 0;
  try {
    await assert.rejects(
      () =>
        runTryOnForUser(
          safetyUser.id,
          {
            avatarSource: 'L2_BLUR_FACE',
            avatarImageDataUrl: pngDataUrl('avatar-safety'),
            speedMode: 'fast',
            slots: { top: { label: '连衣裙', imageDataUrl: pngDataUrl('top-safety') } },
          },
          {
            db,
            nowMs,
            fetchImpl: async () => {
              safetyCalls += 1;
              return new Response(
                JSON.stringify({
                  error: {
                    code: 'InputImageSensitiveContentDetected.PrivacyInformation',
                    message: 'The input image may contain real-person privacy information. Request id: req-abc-123',
                  },
                }),
                { status: 400, headers: { 'Content-Type': 'application/json' } },
              );
            },
          },
        ),
      (err: unknown) =>
        err instanceof TryOnProviderError &&
        err.code === 'UPSTREAM_BAD_REQUEST' &&
        err.statusCode === 502 &&
        err.isClearlyUnbilled === true &&
        err.message.includes('安全审核拦截') &&
        err.message.includes('InputImageSensitiveContentDetected.PrivacyInformation'),
    );
    assert.equal(safetyCalls, 1, 'Safety block 400 must NOT retry');
    assert.ok(warnLogs.length >= 1, 'Must log structured diagnostic warning');
    const serializedLog = JSON.stringify(warnLogs);
    assert.ok(serializedLog.includes('InputImageSensitiveContentDetected.PrivacyInformation'));
    assert.ok(!serializedLog.includes('ark-secret-key-12345678'));
  } finally {
    console.warn = origWarn;
  }
  const safetyUsage = await getUserDailyFreeTryOnUsage(safetyUser.id, db, nowMs);
  assert.equal(safetyUsage.used, 0);
  assert.equal(safetyUsage.remaining, 3);
});

test('Upstream 400 diagnostics: redacts secrets/base64 and handles non-JSON bodies cleanly', async () => {
  const dirty =
    'Bad token Bearer abc.def.ghi key sk-1234567890abcdef data:image/png;base64,AAAA' +
    'B'.repeat(90) +
    ' url https://example.com/a?token=secret123';
  const sanitized = sanitizeUpstreamErrorText(dirty, 220);
  assert.ok(!sanitized.includes('abc.def.ghi'));
  assert.ok(!sanitized.includes('sk-1234567890abcdef'));
  assert.ok(!sanitized.includes('token=secret123'));
  assert.ok(sanitized.includes('[image-redacted]'));

  const detail = extractUpstreamErrorDetail({
    error: {
      code: 'InvalidParameter',
      param: 'size',
      message: 'size invalid Bearer secretToken123 Request id: req-xyz-789',
    },
  });
  assert.equal(detail.code, 'InvalidParameter');
  assert.equal(detail.param, 'size');
  assert.equal(detail.requestId, 'req-xyz-789');
  assert.equal(detail.isSafetyBlocked, false);
  assert.ok(detail.message && !detail.message.includes('secretToken123'));

  process.env.TRYON_PROVIDER = 'volcengine';
  process.env.TRYON_VOLCENGINE_API_KEY = 'ark-secret-diag-99999999';
  process.env.TRYON_VOLCENGINE_FAST_MODEL = 'doubao-seedream-5-0-flash-260915';
  const { user } = await registerAccount(
    { username: 'speed_diag', email: 'speed_diag@example.com', password: 'Password123!' },
    db,
  );
  const nowMs = Date.parse('2026-12-30T04:00:00.000Z');
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    // JSON InvalidParameter surfaces code + param + sanitized message
    await assert.rejects(
      () =>
        runTryOnForUser(
          user.id,
          {
            avatarSource: 'L2_BLUR_FACE',
            avatarImageDataUrl: pngDataUrl('avatar-diag-1'),
            speedMode: 'fast',
            slots: { top: { label: '衬衫', imageDataUrl: pngDataUrl('top-diag-1') } },
          },
          {
            db,
            nowMs,
            fetchImpl: async () =>
              new Response(
                JSON.stringify({
                  error: {
                    code: 'InvalidParameter',
                    param: 'size',
                    message: 'Invalid size Bearer secretToken999 data:image/jpeg;base64,ABCDEFGH',
                  },
                }),
                { status: 400, headers: { 'Content-Type': 'application/json' } },
              ),
          },
        ),
      (err: unknown) =>
        err instanceof TryOnProviderError &&
        err.message.includes('InvalidParameter') &&
        err.message.includes('param: size') &&
        !err.message.includes('secretToken999') &&
        !err.message.includes('ABCDEFGH'),
    );

    // Non-JSON / empty 400 falls back cleanly
    await assert.rejects(
      () =>
        runTryOnForUser(
          user.id,
          {
            avatarSource: 'L2_BLUR_FACE',
            avatarImageDataUrl: pngDataUrl('avatar-diag-2'),
            speedMode: 'fast',
            slots: { top: { label: '衬衫', imageDataUrl: pngDataUrl('top-diag-2') } },
          },
          {
            db,
            nowMs,
            fetchImpl: async () => new Response('not json', { status: 400 }),
          },
        ),
      (err: unknown) =>
        err instanceof TryOnProviderError &&
        err.message === '火山方舟拒绝了本次请求参数（HTTP 400）。',
    );
  } finally {
    console.warn = origWarn;
  }
});

test('DeepSeek review regressions: bare key scrubbing, URL userinfo/fragment, and DashScope poll uncertain billing wording', async () => {
  // 1. Bare non-prefixed API key + api_key= + URL userinfo/fragment scrubbing
  const bareKey = '9f8e7d6c5b4a3210fedcba9876543210';
  const scrubbed = sanitizeUpstreamErrorText(
    `echo ${bareKey} api_key=rawval999 https://user:pass@example.com/p#frag123`,
    220,
    [bareKey],
  );
  assert.ok(!scrubbed.includes(bareKey));
  assert.ok(!scrubbed.includes('rawval999'));
  assert.ok(!scrubbed.includes('user:pass'));
  assert.ok(!scrubbed.includes('frag123'));

  // 2. DashScope polling 400 safety block MUST NOT claim quota was unbilled
  process.env.TRYON_PROVIDER = 'dashscope';
  process.env.TRYON_DASHSCOPE_API_KEY = 'custom-plain-ds-key-8888';
  process.env.DAILY_LIVE_TRYON_CAP = '10';
  const { user } = await registerAccount(
    { username: 'speed_ds_poll', email: 'speed_ds_poll@example.com', password: 'Password123!' },
    db,
  );
  const nowMs = Date.parse('2026-12-30T04:00:00.000Z');
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    await assert.rejects(
      () =>
        runTryOnForUser(
          user.id,
          {
            avatarSource: 'L2_BLUR_FACE',
            avatarImageDataUrl: pngDataUrl('avatar-ds-poll'),
            speedMode: 'fast',
            slots: { top: { label: '外套', imageDataUrl: pngDataUrl('top-ds-poll') } },
          },
          {
            db,
            nowMs,
            pollIntervalMs: 0,
            maxPollAttempts: 2,
            fetchImpl: async (url) => {
              if (String(url).includes('image-synthesis')) {
                return new Response(JSON.stringify({ output: { task_id: 'task-ds-400' } }), {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                });
              }
              return new Response(
                JSON.stringify({
                  code: 'DataInspectionFailed',
                  message: 'Input content sensitive echo custom-plain-ds-key-8888',
                }),
                { status: 400, headers: { 'Content-Type': 'application/json' } },
              );
            },
          },
        ),
      (err: unknown) =>
        err instanceof TryOnProviderError &&
        err.isClearlyUnbilled === false &&
        err.message.includes('安全审核拦截') &&
        err.message.includes('DataInspectionFailed') &&
        err.message.includes('计费状态不确定') &&
        !err.message.includes('本次未扣除每日免费额度') &&
        !err.message.includes('custom-plain-ds-key-8888'),
    );
  } finally {
    console.warn = origWarn;
  }
});

test('Flash prompt sanitization & PolicyViolation auto-fallback to Pro model', async () => {
  // 1. Prompt slot label sanitization
  assert.equal(sanitizeTryOnPromptSlotLabel('ca899045a916c6a857cc179713a'), '');
  assert.equal(sanitizeTryOnPromptSlotLabel('image'), '');
  assert.equal(sanitizeTryOnPromptSlotLabel('pasted-screenshot'), '');
  assert.equal(sanitizeTryOnPromptSlotLabel('mmexport1700000000000'), '');
  assert.equal(sanitizeTryOnPromptSlotLabel('Screenshot 2024-10-10 at 12.34.56'), '');
  assert.equal(sanitizeTryOnPromptSlotLabel('微信图片_20241010123456'), '');
  assert.equal(sanitizeTryOnPromptSlotLabel('DSC_0001'), '');
  assert.equal(sanitizeTryOnPromptSlotLabel('白色针织衫'), '白色针织衫');
  assert.equal(sanitizeTryOnPromptSlotLabel('black wool coat'), 'black wool coat');

  process.env.TRYON_PROVIDER = 'volcengine';
  process.env.TRYON_VOLCENGINE_API_KEY = 'ark-fallback-secret-12345';
  process.env.TRYON_VOLCENGINE_MODEL = 'doubao-seedream-5-0-pro-260628';
  process.env.TRYON_VOLCENGINE_FAST_MODEL = 'doubao-seedream-5-0-flash-260915';
  process.env.DAILY_LIVE_TRYON_CAP = '20';
  const nowMs = Date.parse('2026-12-30T06:00:00.000Z');

  // 2. Flash PolicyViolation -> auto-fallback to Pro succeeds, returns Pro model, deducts 1 credit
  const { user: fbUser } = await registerAccount(
    { username: 'speed_fb_ok', email: 'speed_fb_ok@example.com', password: 'Password123!' },
    db,
  );
  const fbCalls: Array<{ model: unknown; prompt: unknown }> = [];
  const origWarn = console.warn;
  const warnLogs: unknown[][] = [];
  console.warn = (...args: unknown[]) => {
    warnLogs.push(args);
  };
  try {
    const fbRes = await runTryOnForUser(
      fbUser.id,
      {
        avatarSource: 'L2_BLUR_FACE',
        avatarImageDataUrl: pngDataUrl('avatar-fb-ok'),
        speedMode: 'fast',
        slots: { top: { label: 'ca899045a916c6a857cc179713a', imageDataUrl: pngDataUrl('top-fb-ok') } },
      },
      {
        db,
        nowMs,
        fetchImpl: async (_url, init) => {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          fbCalls.push({ model: parsed.model, prompt: parsed.prompt });
          if (fbCalls.length === 1) {
            return new Response(
              JSON.stringify({
                error: {
                  code: 'OutputImageSensitiveContentDetected.PolicyViolation',
                  message: 'The request failed because the output image may be related to copyright restrictions.',
                },
              }),
              { status: 400, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(JSON.stringify({ data: [{ b64_json: pngBase64('res-pro-fb') }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        },
      },
    );
    assert.equal(fbCalls.length, 2);
    assert.equal(fbCalls[0].model, 'doubao-seedream-5-0-flash-260915');
    assert.equal(fbCalls[1].model, 'doubao-seedream-5-0-pro-260628');
    assert.ok(!String(fbCalls[0].prompt).includes('ca899045a916c6a857cc179713a'));
    assert.ok(String(fbCalls[0].prompt).includes('忽略并去除参考图中的品牌Logo'));
    assert.equal(fbRes.model, 'doubao-seedream-5-0-pro-260628');
    assert.equal(fbRes.freeTryOnCreditsRemaining, 2);
    assert.ok(!JSON.stringify(warnLogs).includes('ark-fallback-secret-12345'));

    // 3. Both Flash and Pro blocked by PolicyViolation -> stops after 2 calls, copyright message, quota rolled back
    const { user: bothBlockedUser } = await registerAccount(
      { username: 'speed_fb_fail', email: 'speed_fb_fail@example.com', password: 'Password123!' },
      db,
    );
    let bothCalls = 0;
    await assert.rejects(
      () =>
        runTryOnForUser(
          bothBlockedUser.id,
          {
            avatarSource: 'L2_BLUR_FACE',
            avatarImageDataUrl: pngDataUrl('avatar-fb-fail'),
            speedMode: 'fast',
            slots: { top: { label: '针织衫', imageDataUrl: pngDataUrl('top-fb-fail') } },
          },
          {
            db,
            nowMs,
            fetchImpl: async () => {
              bothCalls += 1;
              return new Response(
                JSON.stringify({
                  error: {
                    code: 'OutputImageSensitiveContentDetected.PolicyViolation',
                    message: 'copyright restrictions',
                  },
                }),
                { status: 400, headers: { 'Content-Type': 'application/json' } },
              );
            },
          },
        ),
      (err: unknown) =>
        err instanceof TryOnProviderError &&
        err.isClearlyUnbilled === true &&
        err.message.includes('版权或品牌标识审核拦截') &&
        err.message.includes('OutputImageSensitiveContentDetected.PolicyViolation'),
    );
    assert.equal(bothCalls, 2);
    const usageAfterRollback = await getUserDailyFreeTryOnUsage(bothBlockedUser.id, db, nowMs);
    assert.equal(usageAfterRollback.remaining, 3);

    // 4. Non-safety 400 / 401 / 429 / 500 on Flash MUST NOT fall back to Pro
    for (const errCase of [
      { status: 400, body: { error: { code: 'InvalidParameter', message: 'bad size' } } },
      { status: 401, body: { error: { code: 'AuthFailed', message: 'bad key' } } },
      { status: 429, body: { error: { code: 'RateLimit', message: 'slow down' } } },
      { status: 500, body: { error: { code: 'ServerError', message: 'boom' } } },
    ]) {
      let calls = 0;
      await assert.rejects(
        () =>
          runTryOnForUser(
            fbUser.id,
            {
              avatarSource: 'L2_BLUR_FACE',
              avatarImageDataUrl: pngDataUrl('avatar-no-fb'),
              speedMode: 'fast',
              byokApiKey: 'byok-no-fb-test-1234',
              byokProvider: 'volcengine',
              slots: { top: { label: '衬衫', imageDataUrl: pngDataUrl('top-no-fb') } },
            },
            {
              db,
              nowMs,
              fetchImpl: async () => {
                calls += 1;
                return new Response(JSON.stringify(errCase.body), {
                  status: errCase.status,
                  headers: { 'Content-Type': 'application/json' },
                });
              },
            },
          ),
      );
      assert.equal(calls, 1, `HTTP ${errCase.status} must not fall back to Pro`);
    }

    // 5. Remaining timeout < 1000ms skips Pro fallback
    let lowTimeoutCalls = 0;
    await assert.rejects(
      () =>
        runTryOnForUser(
          fbUser.id,
          {
            avatarSource: 'L2_BLUR_FACE',
            avatarImageDataUrl: pngDataUrl('avatar-low-to'),
            speedMode: 'fast',
            byokApiKey: 'byok-low-to-test-1234',
            byokProvider: 'volcengine',
            slots: { top: { label: '衬衫', imageDataUrl: pngDataUrl('top-low-to') } },
          },
          {
            db,
            nowMs,
            timeoutMs: 200,
            fetchImpl: async () => {
              lowTimeoutCalls += 1;
              return new Response(
                JSON.stringify({
                  error: {
                    code: 'OutputImageSensitiveContentDetected.PolicyViolation',
                    message: 'copyright restrictions',
                  },
                }),
                { status: 400, headers: { 'Content-Type': 'application/json' } },
              );
            },
          },
        ),
    );
    assert.equal(lowTimeoutCalls, 1, 'Insufficient remaining timeout must skip Pro fallback');
  } finally {
    console.warn = origWarn;
  }
});
