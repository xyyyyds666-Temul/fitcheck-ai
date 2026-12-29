import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { POST as destroyRoutePost } from '../src/app/api/auth/destroy/route.ts';
import {
  analyzeGarmentForUser,
  getDailyLiveVlmUsageSnapshot,
  serializeGarmentAnalysis,
} from '../src/lib/analyze.ts';
import {
  describeSizeChartSource,
  performVerifiedLogout,
  resolveWorkbenchSubmissionImages,
} from '../src/lib/analyze-shared.ts';
import { SESSION_COOKIE_NAME, registerAccount } from '../src/lib/auth.ts';
import {
  type KeyValueStorageLike,
  type LocalAvatarRecord,
  executePrivacyTierTransition,
  executeVerifiedAccountDestroy,
  getPendingAvatarCleanupMarker,
  reconcileLocalAvatarWithPrivacyMode,
  setPendingAvatarCleanupMarker,
} from '../src/lib/idb-media.ts';
import {
  applyIrreversibleFaceMaskToRgba,
  computeHeadMaskRects,
} from '../src/lib/image-privacy.ts';
import { destroyUserAccountCompletely } from '../src/lib/profile.ts';
import {
  VlmAnalyzerError,
  assertMeaningfulUpstreamGarmentObject,
  normalizeCategory,
  parseWeightRangeToKg,
  resolveConfiguredVlmProvider,
  sanitizeParsedGarmentSpecs,
} from '../src/lib/providers/vlm-analyzer.ts';
import { buildQuotaSummary, parseVlmProviderEnv } from '../src/lib/quota.ts';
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

function createMemoryStorage(): KeyValueStorageLike {
  const store = new Map<string, string>();
  return {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: key => {
      store.delete(key);
    },
  };
}

before(async () => {
  const isolated = await createIsolatedTestDatabase('fitcheck-audit-reg-');
  db = isolated.db;
  cleanupDb = isolated.cleanup;
  globalPrismaSlot.fitcheckPrismaOverride = db;
  process.env.VLM_PROVIDER = 'mock';
});

after(async () => {
  delete globalPrismaSlot.fitcheckPrismaOverride;
  await cleanupDb?.();
});

test('[Audit 01] Privacy tier transition wipes L3 local photo independent of component unmount and recovers after interruption', async () => {
  const storage = createMemoryStorage();
  let storedAvatar: LocalAvatarRecord | null = {
    key: 'avatar:u-privacy-01',
    userId: 'u-privacy-01',
    mode: 'L3_FULL_LOCAL',
    blob: new Blob(['l3-raw-photo'], { type: 'image/jpeg' }),
    width: 720,
    height: 1280,
    updatedAt: new Date().toISOString(),
  };

  // 1. L3 -> L1 normal & unmount-mid-flight simulation: component unmounts while PATCH is in flight,
  //    yet `executePrivacyTierTransition` still deletes and verifies `storedAvatar === null`!
  let componentUnmountedDuringFetch = false;
  const patchFetchL1 = (async () => {
    componentUnmountedDuringFetch = true; // Simulate route navigation unmounting the React component before response arrives
    return new Response(
      JSON.stringify({
        ok: true,
        privacyMode: 'L1_PRESET',
        presetAvatarId: 'female-standard-m',
        presetAvatarLocked: false,
        presetPersisted: true,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as unknown as typeof fetch;

  const l3ToL1 = await executePrivacyTierTransition({
    userId: 'u-privacy-01',
    prevMode: 'L3_FULL_LOCAL',
    nextMode: 'L1_PRESET',
    prevManualPresetId: null,
    fetchImpl: patchFetchL1,
    readAvatar: async () => storedAvatar,
    removeAvatar: async () => {
      storedAvatar = null;
    },
    storage,
  });

  assert.equal(componentUnmountedDuringFetch, true);
  assert.equal(l3ToL1.ok, true);
  assert.equal(storedAvatar, null, 'L3 photo must be physically removed even if component unmounted');
  assert.equal(getPendingAvatarCleanupMarker('u-privacy-01', storage), null);

  // 2. L3 -> L2 transition also purges unmasked L3 photo before reporting completion
  storedAvatar = {
    key: 'avatar:u-privacy-01',
    userId: 'u-privacy-01',
    mode: 'L3_FULL_LOCAL',
    blob: new Blob(['l3-raw-photo-2'], { type: 'image/jpeg' }),
    width: 720,
    height: 1280,
    updatedAt: new Date().toISOString(),
  };
  const patchFetchL2 = (async () =>
    new Response(
      JSON.stringify({ ok: true, privacyMode: 'L2_BLUR_FACE', presetPersisted: false }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )) as unknown as typeof fetch;

  const l3ToL2 = await executePrivacyTierTransition({
    userId: 'u-privacy-01',
    prevMode: 'L3_FULL_LOCAL',
    nextMode: 'L2_BLUR_FACE',
    prevManualPresetId: null,
    fetchImpl: patchFetchL2,
    readAvatar: async () => storedAvatar,
    removeAvatar: async () => {
      storedAvatar = null;
    },
    storage,
  });
  assert.equal(l3ToL2.ok, true);
  if (l3ToL2.ok) assert.equal(l3ToL2.purgedIncompatiblePhoto, true);
  assert.equal(storedAvatar, null);

  // 3. Browser crash / network drop mid-request: pending marker survives and global `reconcileLocalAvatarWithPrivacyMode` finishes cleanup on next load
  storedAvatar = {
    key: 'avatar:u-privacy-01',
    userId: 'u-privacy-01',
    mode: 'L3_FULL_LOCAL',
    blob: new Blob(['l3-raw-photo-3'], { type: 'image/jpeg' }),
    width: 720,
    height: 1280,
    updatedAt: new Date().toISOString(),
  };
  const dropNetworkFetch = (async () => {
    throw new TypeError('network disconnected after request sent');
  }) as unknown as typeof fetch;

  const interrupted = await executePrivacyTierTransition({
    userId: 'u-privacy-01',
    prevMode: 'L3_FULL_LOCAL',
    nextMode: 'L1_PRESET',
    prevManualPresetId: null,
    fetchImpl: dropNetworkFetch,
    readAvatar: async () => storedAvatar,
    removeAvatar: async () => {
      storedAvatar = null;
    },
    storage,
  });
  assert.equal(interrupted.ok, false, 'Must NOT announce completion before cleanup');
  assert.equal(
    getPendingAvatarCleanupMarker('u-privacy-01', storage),
    'L1_PRESET',
    'Recoverable pending cleanup marker preserved across crash/disconnect',
  );

  // Next page load (e.g. Navbar on `/` or `/profile`) reconciles against server's committed L1_PRESET mode:
  setPendingAvatarCleanupMarker('u-privacy-01', 'L1_PRESET', storage);
  const reconciled = await reconcileLocalAvatarWithPrivacyMode('u-privacy-01', 'L1_PRESET', {
    readAvatar: async () => storedAvatar,
    removeAvatar: async () => {
      storedAvatar = null;
    },
    storage,
  });
  // Stale SSR / BFCache snapshot (`L3_FULL_LOCAL`) when a stricter pending marker (`L1_PRESET`) exists:
  // queries `/api/auth/me` to honor server's authoritative downgraded mode and purges L3 photo!
  storedAvatar = {
    key: 'avatar:u-privacy-01',
    userId: 'u-privacy-01',
    mode: 'L3_FULL_LOCAL',
    blob: new Blob(['l3-raw-photo-bfcache'], { type: 'image/jpeg' }),
    width: 720,
    height: 1280,
    updatedAt: new Date().toISOString(),
  };
  setPendingAvatarCleanupMarker('u-privacy-01', 'L1_PRESET', storage);
  const reconciledStaleSsr = await reconcileLocalAvatarWithPrivacyMode(
    'u-privacy-01',
    'L3_FULL_LOCAL',
    {
      readAvatar: async () => storedAvatar,
      removeAvatar: async () => {
        storedAvatar = null;
      },
      storage,
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({ user: { id: 'u-privacy-01', privacyMode: 'L1_PRESET' } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as unknown as typeof fetch,
    },
  );
  assert.equal(reconciledStaleSsr.purgedIncompatiblePhoto, true);
  assert.equal(storedAvatar, null);
  assert.equal(getPendingAvatarCleanupMarker('u-privacy-01', storage), null);
});

test('[Audit 02] Account destroy verifies active identity on both client and server to prevent cross-tab account mismatch deletion', async () => {
  const pass = ['Audit02', 'Safe', '2026'].join('#');
  const accA = await registerAccount(
    { username: '销毁确认账号A', email: 'audit02-a@fitcheck.local', password: pass },
    db,
  );
  const accB = await registerAccount(
    { username: '切号活跃账号B', email: 'audit02-b@fitcheck.local', password: pass },
    db,
  );

  // 1. Client pre-flight check: page initialized as Account A, another tab switched session to Account B.
  //    Must abort BEFORE purging Account A's local photos OR calling /api/auth/destroy!
  let localPurgeCalledFor: string | null = null;
  let destroyEndpointCalled = false;
  const mismatchedSessionFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('/api/auth/me')) {
      return new Response(JSON.stringify({ user: accB.user }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    destroyEndpointCalled = true;
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;

  const clientBlocked = await executeVerifiedAccountDestroy({
    expectedUserId: accA.user.id,
    confirmText: 'DESTROY',
    fetchImpl: mismatchedSessionFetch,
    purgeLocalMedia: async uid => {
      localPurgeCalledFor = uid;
    },
  });
  assert.equal(clientBlocked.ok, false);
  if (!clientBlocked.ok) {
    assert.equal(clientBlocked.code, 'IDENTITY_MISMATCH');
    assert.equal(clientBlocked.localPurged, false);
  }
  assert.equal(localPurgeCalledFor, null, 'Local photos must not be deleted on identity mismatch');
  assert.equal(destroyEndpointCalled, false, 'Server destroy must not be called on identity mismatch');

  // 2. Server route & domain guard: Cookie belongs to Account B, payload expects Account A -> 409 Conflict, NEITHER account deleted!
  const bCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(accB.sessionToken)}`;
  const mismatchRouteRes = await destroyRoutePost(
    new Request('http://localhost:3000/api/auth/destroy', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:3000',
        cookie: bCookie,
      },
      body: JSON.stringify({
        confirmText: 'DESTROY',
        expectedUserId: accA.user.id,
      }),
    }),
  );
  assert.equal(mismatchRouteRes.status, 409);
  assert.equal(await db.user.count({ where: { id: accA.user.id } }), 1);
  assert.equal(await db.user.count({ where: { id: accB.user.id } }), 1);

  await assert.rejects(
    () =>
      destroyUserAccountCompletely(accB.user.id, 'DESTROY', {
        expectedUserId: accA.user.id,
        requireExpectedUserId: true,
        db,
      }),
    /不一致/,
  );

  // 3. Matching identity (`accA` cookie + `expectedUserId: accA.user.id`) deletes ONLY Account A while leaving Account B intact
  const aCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(accA.sessionToken)}`;
  const validDestroyRes = await destroyRoutePost(
    new Request('http://localhost:3000/api/auth/destroy', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:3000',
        cookie: aCookie,
      },
      body: JSON.stringify({
        confirmText: 'DESTROY',
        expectedUserId: accA.user.id,
      }),
    }),
  );
  assert.equal(validDestroyRes.status, 200);
  assert.equal(await db.user.count({ where: { id: accA.user.id } }), 0);
  assert.equal(await db.user.count({ where: { id: accB.user.id } }), 1);
});

test('[Audit 03] L2 face masking overlays adjustable full-width top band on detected faces (no box, single box, multi-box, partial miss)', () => {
  const w = 600;
  const h = 1000;
  const singleFace = { x: 260, y: 80, width: 72, height: 90 };

  // 1. No detected boxes -> full-width top band scales with ratio
  const noBox24 = computeHeadMaskRects(w, h, 0.24, []);
  assert.equal(noBox24.strategy, 'top-band-fallback');
  assert.deepEqual(noBox24.rects, [{ x: 0, y: 0, width: 600, height: 240 }]);

  // 2. Single detected box with ratio raised from 24% -> 48%: coverage MUST expand from 240px to 480px while preserving detected face box
  const single24 = computeHeadMaskRects(w, h, 0.24, [singleFace]);
  const single48 = computeHeadMaskRects(w, h, 0.48, [singleFace]);
  assert.equal(single24.strategy, 'face-detector+top-band');
  assert.equal(single48.strategy, 'face-detector+top-band');
  assert.equal(single24.rects[0].width, 600);
  assert.equal(single24.rects[0].height, 240);
  assert.equal(single48.rects[0].width, 600);
  assert.equal(single48.rects[0].height, 480);
  assert.deepEqual(single24.rects[1], single48.rects[1], 'Detected face rect remains preserved');

  // 3. Partial miss on synthetic RGBA image:
  //    - Face A at (x=450, y=360) is MISSED by FaceDetector;
  //    - Face B at (x=140, y=560) IS detected by FaceDetector (below the 48% top band).
  //    Raising manual top-band ratio to 48% must physically erase MISSED Face A while still erasing detected Face B!
  const smallW = 120;
  const smallH = 200;
  const rgba = new Uint8ClampedArray(smallW * smallH * 4).fill(250);
  const missedFaceY = 72; // 36% height -> missed at 24%, covered when user raises slider to 48%
  const missedFaceX = 92;
  const detectedLowerFace = { x: 24, y: 112, width: 20, height: 24 }; // ~56% height

  const plan24 = computeHeadMaskRects(smallW, smallH, 0.24, [detectedLowerFace]);
  const buf24 = new Uint8ClampedArray(rgba);
  for (const r of plan24.rects) applyIrreversibleFaceMaskToRgba(buf24, smallW, smallH, r, 8);
  assert.equal(
    buf24[(missedFaceY * smallW + missedFaceX) * 4],
    250,
    'At 24% top band, missed face at y=36% was not yet covered',
  );

  const plan48 = computeHeadMaskRects(smallW, smallH, 0.48, [detectedLowerFace]);
  const buf48 = new Uint8ClampedArray(rgba);
  for (const r of plan48.rects) applyIrreversibleFaceMaskToRgba(buf48, smallW, smallH, r, 8);
  assert.notEqual(
    buf48[(missedFaceY * smallW + missedFaceX) * 4],
    250,
    'Raising manual ratio to 48% erases the missed face',
  );
  assert.notEqual(
    buf48[(120 * smallW + 32) * 4],
    250,
    'Detected lower face outside the 48% band remains erased too',
  );
});

test('[Audit 04] UI quota summary and backend VLM selector share identical provider parser (case, whitespace, default, unknown)', async () => {
  const pass = ['Audit04', 'Cfg', '2026'].join('!');
  const { user } = await registerAccount(
    { username: '配置一致性用户', email: 'audit04@fitcheck.local', password: pass },
    db,
  );

  const prevVlm = process.env.VLM_PROVIDER;
  try {
    const cases: Array<[string | undefined, 'mock' | 'zhipu' | 'dashscope']> = [
      ['mock', 'mock'],
      ['DASHSCOPE', 'dashscope'],
      ['zhipu ', 'zhipu'],
      ['  ZhiPu\t', 'zhipu'],
      ['', 'mock'],
      [undefined, 'mock'],
      ['unknown-provider', 'mock'],
    ];

    for (const [rawInput, expected] of cases) {
      if (rawInput === undefined) delete process.env.VLM_PROVIDER;
      else process.env.VLM_PROVIDER = rawInput;

      const uiSummary = buildQuotaSummary(user);
      const backendResolved = resolveConfiguredVlmProvider();
      assert.equal(uiSummary.vlmProvider, expected, `UI mismatch for ${String(rawInput)}`);
      assert.equal(backendResolved, expected, `Backend mismatch for ${String(rawInput)}`);
      assert.equal(parseVlmProviderEnv(rawInput), expected);
    }

    // When resolved provider is Mock and no BYOK is supplied, external fetch calls MUST be strictly 0
    process.env.VLM_PROVIDER = 'UNKNOWN_VALUE ';
    assert.equal(buildQuotaSummary(user).vlmProvider, 'mock');
    let externalFetchCount = 0;
    const forbiddenFetch = (async () => {
      externalFetchCount += 1;
      throw new Error('External network must not be called in Mock mode');
    }) as unknown as typeof fetch;

    await analyzeGarmentForUser(
      user.id,
      { garmentImageDataUrl: pngDataUrl('audit04-mock-zero-net') },
      { db, fetchImpl: forbiddenFetch },
    );
    assert.equal(externalFetchCount, 0);
  } finally {
    process.env.VLM_PROVIDER = prevVlm ?? 'mock';
  }
});

test('[Audit 05] Weight unit parser distinguishes 公斤/kg from 斤 across strings & arrays and stays idempotent on DB re-read', () => {
  assert.deepEqual(parseWeightRangeToKg('60-70公斤'), [60, 70]);
  assert.deepEqual(parseWeightRangeToKg('120-140斤'), [60, 70]);
  assert.deepEqual(parseWeightRangeToKg('60-70kg'), [60, 70]);
  assert.deepEqual(parseWeightRangeToKg(['120斤', '140斤']), [60, 70]);
  assert.deepEqual(parseWeightRangeToKg(['120', '140斤']), [60, 70]);
  assert.deepEqual(parseWeightRangeToKg(['60公斤', '70公斤']), [60, 70]);
  assert.equal(parseWeightRangeToKg('建议体重: -50~60公斤'), null);
  assert.equal(parseWeightRangeToKg('60--70公斤'), null);

  const specs = sanitizeParsedGarmentSpecs(
    {
      garmentName: '藏青西装裤',
      category: '西装裤',
      sizeChart: [
        { size: 'L', waistCm: 76, recommendedWeightKgRange: '60-70公斤' },
        { size: 'XL', waistCm: 80, recommendedWeightKgRange: ['120斤', '140斤'] },
      ],
    },
    { hasSizeChartImage: true, provider: 'zhipu', model: 'glm-4v-flash' },
  );
  assert.deepEqual(specs.sizeChart[0].recommendedWeightKgRange, [60, 70]);
  assert.deepEqual(specs.sizeChart[1].recommendedWeightKgRange, [60, 70]);

  // DB re-read via serializeGarmentAnalysis must NOT halve [60, 70] into [30, 35]
  const rehydrated = serializeGarmentAnalysis({
    id: 'audit05-row',
    userId: 'u-audit05',
    imageSha256: 'b'.repeat(64),
    title: specs.garmentName,
    platformTag: null,
    priceCny: null,
    category: specs.category,
    parsedSpecsJson: JSON.stringify(specs),
    fitReportJson: '{}',
    wardrobeScore: 0,
    createdAt: new Date(),
  });
  assert.deepEqual(rehydrated.parsedSpecs.sizeChart[0].recommendedWeightKgRange, [60, 70]);
  assert.deepEqual(rehydrated.parsedSpecs.sizeChart[1].recommendedWeightKgRange, [60, 70]);
});

test('[Audit 06] Cache hit checks provider, model, and parserVersion without persisting API keys', async () => {
  const pass = ['Audit06', 'Cache', '2026'].join('!');
  const { user } = await registerAccount(
    { username: '跨通道缓存用户', email: 'audit06@fitcheck.local', password: pass },
    db,
  );

  const garment = pngDataUrl('audit06-same-garment');
  let zhipuCalls = 0;
  let dashCalls = 0;

  const routingFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('bigmodel.cn')) {
      zhipuCalls += 1;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  garmentName: '智谱识别针织衫',
                  category: 'top',
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    dashCalls += 1;
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                garmentName: '百炼识别针织衫',
                category: 'top',
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as unknown as typeof fetch;

  // 1. First request with Zhipu BYOK writes Zhipu result
  const r1 = await analyzeGarmentForUser(
    user.id,
    {
      garmentImageDataUrl: garment,
      byokApiKey: 'sk-zhipu-private-001',
      byokProvider: 'zhipu',
    },
    { db, fetchImpl: routingFetch },
  );
  assert.equal(r1.cacheHit, false);
  assert.equal(r1.analysis.parsedSpecs.analyzerMeta.provider, 'zhipu');
  assert.equal(zhipuCalls, 2); // Stage 1 extraction + Stage 2 Fashion Director

  // 2. Repeat under same Zhipu provider & model -> cacheHit=true, zero extra upstream calls
  const r1Repeat = await analyzeGarmentForUser(
    user.id,
    {
      garmentImageDataUrl: garment,
      byokApiKey: 'sk-zhipu-private-002',
      byokProvider: 'zhipu',
    },
    { db, fetchImpl: routingFetch },
  );
  assert.equal(r1Repeat.cacheHit, true);
  assert.equal(zhipuCalls, 2);

  // 3. Explicit switch to DashScope BYOK on the SAME image -> must NOT reuse Zhipu cache!
  const r2 = await analyzeGarmentForUser(
    user.id,
    {
      garmentImageDataUrl: garment,
      byokApiKey: 'sk-dash-private-999',
      byokProvider: 'dashscope',
    },
    { db, fetchImpl: routingFetch },
  );
  assert.equal(r2.cacheHit, false);
  assert.equal(r2.analysis.parsedSpecs.analyzerMeta.provider, 'dashscope');
  assert.equal(r2.analysis.parsedSpecs.garmentName, '百炼识别针织衫');
  assert.equal(dashCalls, 2);

  // Ensure neither BYOK key was persisted anywhere in DB
  const rowDump = JSON.stringify(
    await db.garmentAnalysis.findUniqueOrThrow({ where: { id: r2.analysis.id } }),
  );
  assert.equal(rowDump.includes('sk-zhipu-private'), false);
  assert.equal(rowDump.includes('sk-dash-private'), false);

  // 4. Changing DASHSCOPE_VLM_MODEL on the SAME provider & image must invalidate cache
  const prevDashModel = process.env.DASHSCOPE_VLM_MODEL;
  const altDashModel =
    r2.analysis.parsedSpecs.analyzerMeta.model === 'qwen-vl-max'
      ? 'qwen-vl-plus-alt'
      : 'qwen-vl-max';
  const requestedModels: string[] = [];
  const modelCapturingFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (typeof init?.body === 'string') {
      try {
        const parsedBody = JSON.parse(init.body) as { model?: string };
        if (typeof parsedBody.model === 'string') requestedModels.push(parsedBody.model);
      } catch {
        // Ignore non-JSON body.
      }
    }
    return routingFetch(input, init);
  }) as unknown as typeof fetch;

  process.env.DASHSCOPE_VLM_MODEL = altDashModel;
  try {
    const r3 = await analyzeGarmentForUser(
      user.id,
      {
        garmentImageDataUrl: garment,
        byokApiKey: 'sk-dash-private-999',
        byokProvider: 'dashscope',
      },
      { db, fetchImpl: modelCapturingFetch },
    );
    assert.equal(r3.cacheHit, false);
    assert.equal(r3.analysis.parsedSpecs.analyzerMeta.model, altDashModel);
    assert.equal(requestedModels[0], altDashModel);
    assert.equal(dashCalls, 4);

    // 5. Lowering stored parserVersion in DB must also invalidate cache on next call
    const currentRow = await db.garmentAnalysis.findUniqueOrThrow({ where: { id: r3.analysis.id } });
    const specsObj = JSON.parse(currentRow.parsedSpecsJson) as {
      analyzerMeta: { parserVersion?: number };
    };
    specsObj.analyzerMeta.parserVersion = 1;
    await db.garmentAnalysis.update({
      where: { id: r3.analysis.id },
      data: { parsedSpecsJson: JSON.stringify(specsObj) },
    });

    const r4 = await analyzeGarmentForUser(
      user.id,
      {
        garmentImageDataUrl: garment,
        byokApiKey: 'sk-dash-private-999',
        byokProvider: 'dashscope',
      },
      { db, fetchImpl: modelCapturingFetch },
    );
    assert.equal(r4.cacheHit, false);
    assert.equal(r4.analysis.parsedSpecs.analyzerMeta.parserVersion, 2);
    assert.equal(dashCalls, 6);
  } finally {
    if (prevDashModel === undefined) delete process.env.DASHSCOPE_VLM_MODEL;
    else process.env.DASHSCOPE_VLM_MODEL = prevDashModel;
  }
});

test('[Audit 07] Empty or unrelated JSON from upstream is rejected and never overwrites existing valid analysis', async () => {
  assert.throws(() => assertMeaningfulUpstreamGarmentObject({}), VlmAnalyzerError);
  assert.throws(
    () => assertMeaningfulUpstreamGarmentObject({ foo: 'bar', random: 123 }),
    VlmAnalyzerError,
  );
  assert.throws(
    () => assertMeaningfulUpstreamGarmentObject({ garmentName: '未知', category: 'unknown' }),
    VlmAnalyzerError,
  );
  // Skip-chart response with real garment info remains valid
  assert.doesNotThrow(() =>
    assertMeaningfulUpstreamGarmentObject({
      garmentName: '卡其色双排扣风衣',
      category: 'outerwear',
    }),
  );

  const pass = ['Audit07', 'Json', '2026'].join('!');
  const { user } = await registerAccount(
    { username: '空对象拦截用户', email: 'audit07@fitcheck.local', password: pass },
    db,
  );

  const emptyFetch = (async () =>
    new Response(
      JSON.stringify({ choices: [{ message: { content: '{}' } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )) as unknown as typeof fetch;

  const freshGarment = pngDataUrl('audit07-empty-first');
  await assert.rejects(
    () =>
      analyzeGarmentForUser(
        user.id,
        {
          garmentImageDataUrl: freshGarment,
          byokApiKey: 'sk-test-empty',
          byokProvider: 'zhipu',
        },
        { db, fetchImpl: emptyFetch },
      ),
    (err: unknown) => err instanceof VlmAnalyzerError && err.code === 'UPSTREAM_EMPTY_SPECS',
  );
  assert.equal(
    await db.garmentAnalysis.count({ where: { userId: user.id } }),
    0,
    'Empty JSON must never create a fake cached garment record',
  );

  // Verify force-refresh returning `{}` does NOT overwrite a previously saved valid garment analysis
  const validFetch = (async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({ garmentName: '真实蓝色牛仔衬衫', category: 'top' }),
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )) as unknown as typeof fetch;

  const savedValid = await analyzeGarmentForUser(
    user.id,
    {
      garmentImageDataUrl: freshGarment,
      byokApiKey: 'sk-test-valid',
      byokProvider: 'zhipu',
    },
    { db, fetchImpl: validFetch },
  );
  assert.equal(savedValid.analysis.parsedSpecs.garmentName, '真实蓝色牛仔衬衫');

  await assert.rejects(
    () =>
      analyzeGarmentForUser(
        user.id,
        {
          garmentImageDataUrl: freshGarment,
          byokApiKey: 'sk-test-valid',
          byokProvider: 'zhipu',
          forceRefresh: true,
        },
        { db, fetchImpl: emptyFetch },
      ),
    (err: unknown) => err instanceof VlmAnalyzerError && err.code === 'UPSTREAM_EMPTY_SPECS',
  );

  const preservedRow = await db.garmentAnalysis.findUniqueOrThrow({
    where: { id: savedValid.analysis.id },
  });
  assert.equal(preservedRow.title, '真实蓝色牛仔衬衫');
});

test('[Audit 08] Daily live VLM cap distinguishes pre-send fail, explicit reject, billing-uncertain body timeout, and confirmed success', async () => {
  const pass = ['Audit08', 'Quota', '2026'].join('!');
  const { user } = await registerAccount(
    { username: '响应超时额度用户', email: 'audit08@fitcheck.local', password: pass },
    db,
  );

  const prevProvider = process.env.VLM_PROVIDER;
  const prevZhipuKey = process.env.ZHIPU_API_KEY;
  const prevCap = process.env.DAILY_LIVE_VLM_CAP;

  await db.liveUsageCounter.deleteMany({});
  process.env.VLM_PROVIDER = 'zhipu';
  delete process.env.ZHIPU_API_KEY;
  process.env.DAILY_LIVE_VLM_CAP = '1';

  try {
    // 1. Pre-send failure (missing API key): 0 reserved
    await assert.rejects(
      () =>
        analyzeGarmentForUser(
          user.id,
          { garmentImageDataUrl: pngDataUrl('audit08-presend') },
          { db },
        ),
      (err: unknown) => err instanceof VlmAnalyzerError && err.code === 'MISSING_VLM_API_KEY',
    );
    let snap = await getDailyLiveVlmUsageSnapshot(db);
    assert.equal(snap.reservedTotal, 0);

    process.env.ZHIPU_API_KEY = 'server-zhipu-key-08';

    // 2. Explicit gateway rejection (HTTP 401): unbilled -> refunded to 0
    const reject401Fetch = (async () =>
      new Response('{"error":"unauthorized"}', { status: 401 })) as unknown as typeof fetch;
    await assert.rejects(
      () =>
        analyzeGarmentForUser(
          user.id,
          { garmentImageDataUrl: pngDataUrl('audit08-401') },
          { db, fetchImpl: reject401Fetch },
        ),
      (err: unknown) => err instanceof VlmAnalyzerError && err.code === 'UPSTREAM_AUTH_FAILED',
    );
    snap = await getDailyLiveVlmUsageSnapshot(db);
    assert.equal(snap.reservedTotal, 0);
    assert.equal(snap.uncertainCount, 0);

    // 3. HTTP 200 headers received, then response body reading times out (`UPSTREAM_BODY_TIMEOUT`):
    //    Billing is uncertain -> MUST conservatively retain daily cap slot (1/1) and record `uncertainCount = 1`!
    let upstreamCalls = 0;
    const bodyTimeoutFetch = (async () => {
      upstreamCalls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => {
          const abortErr = new Error('Body stream aborted on timeout');
          abortErr.name = 'AbortError';
          throw abortErr;
        },
      } as unknown as Response;
    }) as unknown as typeof fetch;

    await assert.rejects(
      () =>
        analyzeGarmentForUser(
          user.id,
          { garmentImageDataUrl: pngDataUrl('audit08-body-timeout-1') },
          { db, fetchImpl: bodyTimeoutFetch },
        ),
      (err: unknown) => err instanceof VlmAnalyzerError && err.code === 'UPSTREAM_BODY_TIMEOUT',
    );

    snap = await getDailyLiveVlmUsageSnapshot(db);
    assert.equal(snap.reservedTotal, 1, 'Daily slot retained conservatively on body timeout');
    assert.equal(snap.uncertainCount, 1, 'Billing-uncertain counter incremented');
    assert.equal(snap.confirmedCount, 0);

    // Second live request with DAILY_LIVE_VLM_CAP=1 MUST be blocked BEFORE calling upstream!
    await assert.rejects(
      () =>
        analyzeGarmentForUser(
          user.id,
          { garmentImageDataUrl: pngDataUrl('audit08-body-timeout-2') },
          { db, fetchImpl: bodyTimeoutFetch },
        ),
      (err: unknown) =>
        err instanceof VlmAnalyzerError && err.code === 'LIVE_VLM_DAILY_CAP_REACHED',
    );
    assert.equal(upstreamCalls, 1, 'Total outbound upstream requests strictly capped at 1');

    // 4. Raise cap to 2 and verify normal success increments `confirmedCount`
    process.env.DAILY_LIVE_VLM_CAP = '2';
    const okFetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({ garmentName: '白色纯棉衬衫', category: 'top' }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as unknown as typeof fetch;

    await analyzeGarmentForUser(
      user.id,
      { garmentImageDataUrl: pngDataUrl('audit08-ok') },
      { db, fetchImpl: okFetch },
    );
    snap = await getDailyLiveVlmUsageSnapshot(db);
    assert.equal(snap.reservedTotal, 2);
    assert.equal(snap.uncertainCount, 1);
    assert.equal(snap.confirmedCount, 1);
  } finally {
    process.env.VLM_PROVIDER = prevProvider ?? 'mock';
    if (prevZhipuKey === undefined) delete process.env.ZHIPU_API_KEY;
    else process.env.ZHIPU_API_KEY = prevZhipuKey;
    if (prevCap === undefined) delete process.env.DAILY_LIVE_VLM_CAP;
    else process.env.DAILY_LIVE_VLM_CAP = prevCap;
  }
});

test('[Audit 09] Force-refresh replays last submitted image selection (skip, dual, remove, replace)', () => {
  const g1 = { id: 'garment-1' };
  const c1 = { id: 'chart-1' };
  const c2 = { id: 'chart-2' };

  // 1. User picked both g1 and c1, then clicked "Skip size chart"
  const firstSkipped = resolveWorkbenchSubmissionImages({
    mode: 'regular',
    skipSizeChart: true,
    currentGarment: g1,
    currentSizeChart: c1,
    lastSubmitted: null,
    draftChangedSinceLastSubmit: true,
  });
  assert.deepEqual(firstSkipped, { garment: g1, sizeChart: null, skippedSizeChart: true });

  // Force refresh WITHOUT changing drafts MUST keep `sizeChart: null` (never sneak `c1` back in!)
  const refreshAfterSkip = resolveWorkbenchSubmissionImages({
    mode: 'force_refresh',
    currentGarment: g1,
    currentSizeChart: c1,
    lastSubmitted: firstSkipped,
    draftChangedSinceLastSubmit: false,
  });
  assert.deepEqual(refreshAfterSkip, { garment: g1, sizeChart: null, skippedSizeChart: true });

  // 2. Dual-image submission -> force refresh keeps dual images
  const firstDual = resolveWorkbenchSubmissionImages({
    mode: 'regular',
    skipSizeChart: false,
    currentGarment: g1,
    currentSizeChart: c1,
    lastSubmitted: firstSkipped,
    draftChangedSinceLastSubmit: false,
  });
  assert.deepEqual(firstDual, { garment: g1, sizeChart: c1, skippedSizeChart: false });

  const refreshAfterDual = resolveWorkbenchSubmissionImages({
    mode: 'force_refresh',
    currentGarment: g1,
    currentSizeChart: c1,
    lastSubmitted: firstDual,
    draftChangedSinceLastSubmit: false,
  });
  assert.deepEqual(refreshAfterDual, { garment: g1, sizeChart: c1, skippedSizeChart: false });

  // 3. Removing size chart (`currentSizeChart: null`, `draftChangedSinceLastSubmit: true`) -> submits `null`
  const afterRemove = resolveWorkbenchSubmissionImages({
    mode: 'force_refresh',
    currentGarment: g1,
    currentSizeChart: null,
    lastSubmitted: firstDual,
    draftChangedSinceLastSubmit: true,
  });
  assert.deepEqual(afterRemove, { garment: g1, sizeChart: null, skippedSizeChart: true });

  // 4. Replacing size chart with `c2` (`draftChangedSinceLastSubmit: true`) -> submits `c2`
  const afterReplace = resolveWorkbenchSubmissionImages({
    mode: 'force_refresh',
    currentGarment: g1,
    currentSizeChart: c2,
    lastSubmitted: firstSkipped,
    draftChangedSinceLastSubmit: true,
  });
  assert.deepEqual(afterReplace, { garment: g1, sizeChart: c2, skippedSizeChart: false });
});

test('[Audit 10] Size chart source distinguishes mock template, real OCR, uploaded-unrecognized, and not-uploaded across specs & UI', () => {
  const sampleRow = [{ size: 'M', chestCm: 100 }];

  const mockWithChart = sanitizeParsedGarmentSpecs(
    { garmentName: '模拟开衫', category: 'top', sizeChart: sampleRow },
    { hasSizeChartImage: true, provider: 'mock', model: 'fitcheck-mock-vlm-v2' },
  );
  assert.equal(mockWithChart.sizeChartSource, 'mock_from_chart');

  const liveOcrWithChart = sanitizeParsedGarmentSpecs(
    { garmentName: '实模开衫', category: 'top', sizeChart: sampleRow },
    { hasSizeChartImage: true, provider: 'zhipu', model: 'glm-4v-flash' },
  );
  assert.equal(liveOcrWithChart.sizeChartSource, 'ocr_from_chart');

  const uploadedButEmpty = sanitizeParsedGarmentSpecs(
    { garmentName: '无字糊图开衫', category: 'top', sizeChart: [] },
    { hasSizeChartImage: true, provider: 'zhipu', model: 'glm-4v-flash' },
  );
  assert.equal(uploadedButEmpty.sizeChartSource, 'chart_uploaded_unrecognized');
  assert.deepEqual(uploadedButEmpty.sizeChart, []);

  const notUploaded = sanitizeParsedGarmentSpecs(
    { garmentName: '单图开衫', category: 'top', sizeChart: sampleRow },
    { hasSizeChartImage: false, provider: 'zhipu', model: 'glm-4v-flash' },
  );
  assert.equal(notUploaded.sizeChartSource, 'inferred_no_chart');
  assert.deepEqual(notUploaded.sizeChart, []);

  // Result card & history list badges clearly differentiate all 4 states
  const uiMock = describeSizeChartSource('mock_from_chart', 4);
  const uiOcr = describeSizeChartSource('ocr_from_chart', 4);
  const uiUnrec = describeSizeChartSource('chart_uploaded_unrecognized', 0);
  const uiNoChart = describeSizeChartSource('inferred_no_chart', 0);

  assert.match(uiMock.badgeLabel, /Mock 模拟/);
  assert.match(uiMock.historyLabel, /模拟模板/);
  assert.ok(uiMock.mockBanner);
  assert.match(uiOcr.badgeLabel, /OCR 已提取/);
  assert.equal(uiOcr.mockBanner, null);
  assert.match(uiUnrec.badgeLabel, /未识别/);
  assert.match(uiNoChart.badgeLabel, /未上传/);
});

test('[Audit 11] Compound garment categories match 连体裤 as dress while keeping 西装裤/牛仔裤 as bottom', () => {
  assert.equal(normalizeCategory('连体裤'), 'dress');
  assert.equal(normalizeCategory('牛仔连体裤'), 'dress');
  assert.equal(normalizeCategory('法式连衣裙'), 'dress');
  assert.equal(normalizeCategory('西装裤'), 'bottom');
  assert.equal(normalizeCategory('高腰牛仔裤'), 'bottom');
  assert.equal(normalizeCategory('包臀裙'), 'bottom');
  assert.equal(normalizeCategory('廓形西装'), 'outerwear');
  assert.equal(normalizeCategory('连帽卫衣'), 'top');
  assert.equal(normalizeCategory('棒球帽'), 'accessory');
});

test('[Audit 12] Logout client helper only allows redirect on confirmed HTTP success and surfaces error on HTTP failure or disconnect', async () => {
  const okLogout = await performVerifiedLogout((async () =>
    new Response(JSON.stringify({ ok: true }), { status: 200 })) as unknown as typeof fetch);
  assert.equal(okLogout.ok, true);
  assert.equal(okLogout.errorMessage, null);

  const http500Logout = await performVerifiedLogout((async () =>
    new Response(JSON.stringify({ message: '服务繁忙' }), { status: 500 })) as unknown as typeof fetch);
  assert.equal(http500Logout.ok, false);
  assert.match(http500Logout.errorMessage ?? '', /服务繁忙/);

  const offlineLogout = await performVerifiedLogout((async () => {
    throw new TypeError('Failed to fetch');
  }) as unknown as typeof fetch);
  assert.equal(offlineLogout.ok, false);
  assert.match(offlineLogout.errorMessage ?? '', /网络/);
});
