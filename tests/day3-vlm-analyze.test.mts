import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { DELETE, GET, POST } from '../src/app/api/analyze/route.ts';
import {
  analyzeGarmentForUser,
  deleteUserGarmentAnalysis,
  listUserGarmentAnalyses,
  serializeGarmentAnalysis,
} from '../src/lib/analyze.ts';
import { SESSION_COOKIE_NAME, registerAccount } from '../src/lib/auth.ts';
import {
  VlmAnalyzerError,
  analyzeGarmentWithVlm,
  computeCompositeAnalysisSha256,
  extractFirstJsonObject,
  parseAndValidateImageDataUrl,
  sanitizeParsedGarmentSpecs,
} from '../src/lib/providers/vlm-analyzer.ts';
import { readBoundedJsonBody } from '../src/lib/security.ts';
import { createIsolatedTestDatabase } from './helpers/test-db.mts';

let db: PrismaClient;
let cleanupDb: (() => Promise<void>) | null = null;
const globalPrismaSlot = globalThis as unknown as { fitcheckPrismaOverride?: PrismaClient };

// Valid 1x1 PNG; trailing salt bytes after IEND yield distinct SHA-256 digests while keeping magic & IHDR intact.
const BASE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

function pngDataUrl(salt: string): string {
  const bytes = Buffer.concat([BASE_PNG, Buffer.from(salt, 'utf8')]);
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

before(async () => {
  const isolated = await createIsolatedTestDatabase('fitcheck-day3-test-');
  db = isolated.db;
  cleanupDb = isolated.cleanup;
  globalPrismaSlot.fitcheckPrismaOverride = db;
  process.env.VLM_PROVIDER = 'mock';
});

after(async () => {
  delete globalPrismaSlot.fitcheckPrismaOverride;
  await cleanupDb?.();
});

test('/api/analyze Route Handlers enforce 401 auth, 403 CSRF, 415 media-type, 413 payload limit, and cross-user IDOR isolation', async () => {
  // 1. Unauthenticated GET / POST / DELETE directly against route.ts handlers return 401
  const unauthGet = await GET(new Request('http://localhost:3000/api/analyze'));
  assert.equal(unauthGet.status, 401);

  const unauthPost = await POST(
    new Request('http://localhost:3000/api/analyze', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:3000',
      },
      body: JSON.stringify({ garmentImageDataUrl: pngDataUrl('unauth') }),
    }),
  );
  assert.equal(unauthPost.status, 401);

  const unauthDelete = await DELETE(
    new Request('http://localhost:3000/api/analyze?id=nonexistent', {
      method: 'DELETE',
      headers: { origin: 'http://localhost:3000' },
    }),
  );
  assert.equal(unauthDelete.status, 401);

  // 2. Cross-origin POST & DELETE rejected with 403 before business logic
  const crossOriginPost = await POST(
    new Request('http://localhost:3000/api/analyze', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://evil.example',
        'sec-fetch-site': 'cross-site',
      },
      body: '{}',
    }),
  );
  assert.equal(crossOriginPost.status, 403);

  const crossOriginDelete = await DELETE(
    new Request('http://localhost:3000/api/analyze?id=abc', {
      method: 'DELETE',
      headers: {
        origin: 'https://evil.example',
        'sec-fetch-site': 'cross-site',
      },
    }),
  );
  assert.equal(crossOriginDelete.status, 403);

  // 3. Non-JSON Content-Type rejected with 415
  const formPost = await POST(
    new Request('http://localhost:3000/api/analyze', {
      method: 'POST',
      headers: {
        'content-type': 'text/plain',
        origin: 'http://localhost:3000',
      },
      body: 'hello',
    }),
  );
  assert.equal(formPost.status, 415);

  // 4. Oversized body rejected with 413
  const oversized = new Request('http://localhost:3000/api/analyze', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ garmentImageDataUrl: 'a'.repeat(2048) }),
  });
  const tooLarge = await readBoundedJsonBody(oversized, 1024);
  assert.equal(tooLarge.ok, false);
  if (!tooLarge.ok) assert.equal(tooLarge.response.status, 413);

  // 5. Authenticated end-to-end route execution (POST -> GET -> cross-user DELETE 404 -> owner DELETE 200)
  const pass = ['Route', 'Guard', '2026'].join('!');
  const regOwner = await registerAccount(
    { username: '路由用户Owner', email: 'route-owner@fitcheck.local', password: pass },
    db,
  );
  const regOther = await registerAccount(
    { username: '路由用户Other', email: 'route-other@fitcheck.local', password: pass },
    db,
  );

  const ownerCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(regOwner.sessionToken)}`;
  const otherCookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(regOther.sessionToken)}`;

  const postRes = await POST(
    new Request('http://localhost:3000/api/analyze', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:3000',
        cookie: ownerCookie,
      },
      body: JSON.stringify({
        garmentImageDataUrl: pngDataUrl('route-garment'),
        platformTag: '小红书',
        priceCny: 168,
      }),
    }),
  );
  assert.equal(postRes.status, 200);
  const postJson = (await postRes.json()) as {
    ok: boolean;
    cacheHit: boolean;
    analysis: { id: string; platformTag: string | null; priceCny: number | null };
  };
  assert.equal(postJson.ok, true);
  assert.equal(postJson.cacheHit, false);
  assert.equal(postJson.analysis.platformTag, '小红书');

  const getRes = await GET(
    new Request('http://localhost:3000/api/analyze?limit=5', {
      headers: { cookie: ownerCookie },
    }),
  );
  assert.equal(getRes.status, 200);
  const getJson = (await getRes.json()) as { analyses: Array<{ id: string }> };
  assert.equal(getJson.analyses.length, 1);
  assert.equal(getJson.analyses[0].id, postJson.analysis.id);

  // Other user cannot see or delete owner's analysis
  const otherGetRes = await GET(
    new Request('http://localhost:3000/api/analyze', {
      headers: { cookie: otherCookie },
    }),
  );
  const otherGetJson = (await otherGetRes.json()) as { analyses: Array<{ id: string }> };
  assert.equal(otherGetJson.analyses.length, 0);

  const crossDeleteRes = await DELETE(
    new Request(`http://localhost:3000/api/analyze?id=${postJson.analysis.id}`, {
      method: 'DELETE',
      headers: { origin: 'http://localhost:3000', cookie: otherCookie },
    }),
  );
  assert.equal(crossDeleteRes.status, 404);

  const ownerDeleteRes = await DELETE(
    new Request(`http://localhost:3000/api/analyze?id=${postJson.analysis.id}`, {
      method: 'DELETE',
      headers: { origin: 'http://localhost:3000', cookie: ownerCookie },
    }),
  );
  assert.equal(ownerDeleteRes.status, 200);
});

test('image Data URL validator enforces MIME allowlist, magic bytes and canonical SHA-256', () => {
  const ok = parseAndValidateImageDataUrl(pngDataUrl('a'));
  assert.equal(ok.mime, 'image/png');
  assert.equal(ok.width, 1);
  assert.equal(ok.sha256.length, 64);

  assert.throws(
    () => parseAndValidateImageDataUrl('data:image/gif;base64,R0lGODlhAQABAAAAACw='),
    VlmAnalyzerError,
  );
  assert.throws(() => parseAndValidateImageDataUrl('not-a-data-url'), VlmAnalyzerError);

  const mismatch = pngDataUrl('m').replace('image/png', 'image/jpeg');
  assert.throws(() => parseAndValidateImageDataUrl(mismatch), /不一致/);

  const junk = `data:image/png;base64,${Buffer.alloc(64, 7).toString('base64')}`;
  assert.throws(() => parseAndValidateImageDataUrl(junk), /不是合法/);

  assert.notEqual(
    computeCompositeAnalysisSha256(ok.sha256, null),
    computeCompositeAnalysisSha256(ok.sha256, ok.sha256),
  );
});

test('dual-image & skip-chart modes, SHA-256 cache metadata clearing, concurrency dedupe, and untouched credits', async () => {
  const pass = ['Day3', 'Vlm', '2026'].join('!');
  const { user: userA } = await registerAccount(
    { username: '识衣用户A', email: 'day3a@fitcheck.local', password: pass },
    db,
  );
  const { user: userB } = await registerAccount(
    { username: '识衣用户B', email: 'day3b@fitcheck.local', password: pass },
    db,
  );
  const creditsBefore = (await db.user.findUniqueOrThrow({ where: { id: userA.id } }))
    .freeTryOnCredits;

  const garment = pngDataUrl('garment-1');
  const chart = pngDataUrl('chart-1');

  const dual = await analyzeGarmentForUser(
    userA.id,
    {
      garmentImageDataUrl: garment,
      sizeChartImageDataUrl: chart,
      platformTag: '淘宝',
      priceCny: 129,
      clientHintColor: '浅蓝色',
    },
    { db },
  );
  assert.equal(dual.cacheHit, false);
  assert.equal(dual.analysis.parsedSpecs.sizeChartSource, 'mock_from_chart');
  assert.equal(dual.analysis.fitReport.isSimulatedData, true);
  assert.ok(dual.analysis.parsedSpecs.sizeChart.length >= 3);
  assert.equal(dual.analysis.platformTag, '淘宝');
  assert.equal(dual.analysis.priceCny, 129);
  assert.equal(dual.analysis.parsedSpecs.analyzerMeta.provider, 'mock');

  const skip = await analyzeGarmentForUser(
    userA.id,
    { garmentImageDataUrl: garment, sizeChartImageDataUrl: null },
    { db },
  );
  assert.equal(skip.cacheHit, false, 'different composite hash for skip-chart mode');
  assert.equal(skip.analysis.parsedSpecs.sizeChartSource, 'inferred_no_chart');
  assert.deepEqual(skip.analysis.parsedSpecs.sizeChart, []);

  // Repeat identical screenshots -> SHA-256 cache hit, zero upstream calls, AND supports updating + clearing metadata to null
  let upstreamCalls = 0;
  const countingFetch = (async () => {
    upstreamCalls += 1;
    throw new Error('should not be called');
  }) as unknown as typeof fetch;

  const repeatUpdate = await analyzeGarmentForUser(
    userA.id,
    { garmentImageDataUrl: garment, sizeChartImageDataUrl: chart, priceCny: 99 },
    { db, fetchImpl: countingFetch },
  );
  assert.equal(repeatUpdate.cacheHit, true);
  assert.equal(repeatUpdate.analysis.id, dual.analysis.id);
  assert.equal(repeatUpdate.analysis.priceCny, 99);
  assert.equal(repeatUpdate.analysis.platformTag, '淘宝');
  assert.equal(upstreamCalls, 0);

  // Explicitly clearing platformTag and priceCny to null on cache hit persists null cleanly
  const repeatClear = await analyzeGarmentForUser(
    userA.id,
    {
      garmentImageDataUrl: garment,
      sizeChartImageDataUrl: chart,
      platformTag: null,
      priceCny: null,
    },
    { db, fetchImpl: countingFetch },
  );
  assert.equal(repeatClear.cacheHit, true);
  assert.equal(repeatClear.analysis.platformTag, null);
  assert.equal(repeatClear.analysis.priceCny, null);
  assert.equal(upstreamCalls, 0);

  // Concurrent duplicate submission produces strictly 1 unique row per (userId, imageSha256)
  const concurrentGarment = pngDataUrl('concurrent-garment');
  const [c1, c2] = await Promise.all([
    analyzeGarmentForUser(userA.id, { garmentImageDataUrl: concurrentGarment }, { db }),
    analyzeGarmentForUser(userA.id, { garmentImageDataUrl: concurrentGarment }, { db }),
  ]);
  assert.equal(c1.analysis.imageSha256, c2.analysis.imageSha256);
  const matchingConcurrentRows = await db.garmentAnalysis.count({
    where: { userId: userA.id, imageSha256: c1.analysis.imageSha256 },
  });
  assert.equal(matchingConcurrentRows, 1);

  // Cross-user isolation
  const bResult = await analyzeGarmentForUser(
    userB.id,
    { garmentImageDataUrl: garment, sizeChartImageDataUrl: chart },
    { db },
  );
  assert.equal(bResult.cacheHit, false);
  assert.notEqual(bResult.analysis.id, dual.analysis.id);
  const listB = await listUserGarmentAnalyses(userB.id, 20, db);
  assert.equal(listB.length, 1);
  assert.ok(listB.every(item => item.userId === userB.id));

  await assert.rejects(
    () => deleteUserGarmentAnalysis(userB.id, dual.analysis.id, db),
    (err: unknown) => err instanceof VlmAnalyzerError && err.statusCode === 404,
  );

  // Free try-on credits are never deducted by the analysis layer
  const creditsAfter = (await db.user.findUniqueOrThrow({ where: { id: userA.id } }))
    .freeTryOnCredits;
  assert.equal(creditsAfter, creditsBefore);

  // Unknown fields & negative prices rejected
  await assert.rejects(
    () =>
      analyzeGarmentForUser(userA.id, { garmentImageDataUrl: garment, avatarBlob: 'x' }, { db }),
    /未授权/,
  );
  await assert.rejects(
    () => analyzeGarmentForUser(userA.id, { garmentImageDataUrl: garment, priceCny: -5 }, { db }),
    /参考价格/,
  );

  await deleteUserGarmentAnalysis(userA.id, skip.analysis.id, db);
  await deleteUserGarmentAnalysis(userA.id, c1.analysis.id, db);
  assert.equal((await listUserGarmentAnalyses(userA.id, 20, db)).length, 1);
});

test('dirty LLM output sanitizer & stored-record serialization are strictly idempotent (including boundary 64~65cm full chest)', () => {
  const raw = extractFirstJsonObject(
    '好的，以下是结果：\n```json\n{"garmentName":"黑色 {经典} 西装","category":"外套","silhouette":"宽松","lengthClass":"超长","sizeChart":[{"size":"xs","chestCm":64,"garmentLengthCm":66},{"size":"m","chestCm":"52cm","garmentLengthCm":"70","recommendedWeightKgRange":"100-120斤"},{"size":"M","chestCm":200},{"size":"L"}],"fabricComposition":["聚酯纤维 65%","棉35%"]}\n```',
  );
  const specs = sanitizeParsedGarmentSpecs(raw, {
    hasSizeChartImage: true,
    provider: 'zhipu',
    model: 'glm-4v-flash',
  });
  assert.equal(specs.garmentName, '黑色 {经典} 西装');
  assert.equal(specs.category, 'outerwear');
  assert.equal(specs.silhouette, 'loose');
  assert.equal(specs.lengthClass, 'long');
  assert.equal(specs.sizeChart.length, 2, 'duplicate & empty rows dropped');
  assert.equal(specs.sizeChart[0].size, 'XS');
  assert.equal(specs.sizeChart[0].chestCm, 64, '64cm full chest preserved');
  assert.equal(specs.sizeChart[1].size, 'M');
  assert.equal(specs.sizeChart[1].chestCm, 104, '52cm half chest doubled once');
  assert.deepEqual(specs.sizeChart[1].recommendedWeightKgRange, [50, 60]);

  // Repeated serialization from stored DB row must never double 64cm into 128cm
  const fakeRow = {
    id: 'row-1',
    userId: 'u-1',
    imageSha256: 'a'.repeat(64),
    title: specs.garmentName,
    platformTag: null,
    priceCny: null,
    category: specs.category,
    parsedSpecsJson: JSON.stringify(specs),
    fitReportJson: '{}',
    wardrobeScore: 0,
    createdAt: new Date(),
  };
  const serializedOnce = serializeGarmentAnalysis(fakeRow);
  const serializedTwice = serializeGarmentAnalysis({
    ...fakeRow,
    parsedSpecsJson: JSON.stringify(serializedOnce.parsedSpecs),
  });
  assert.equal(serializedOnce.parsedSpecs.sizeChart[0].chestCm, 64);
  assert.equal(serializedTwice.parsedSpecs.sizeChart[0].chestCm, 64);
  assert.equal(serializedTwice.parsedSpecs.sizeChart[1].chestCm, 104);

  assert.throws(() => extractFirstJsonObject('no json here'), VlmAnalyzerError);
  assert.throws(() => extractFirstJsonObject('{"a": 1'), VlmAnalyzerError);
});

test('zhipu & dashscope providers, BYOK zero-persistence in DB, and DAILY_LIVE_VLM_CAP anti-abuse guard', async () => {
  const pass = ['Live', 'Cap', '2026'].join('!');
  const { user } = await registerAccount(
    { username: '实模防刷测试', email: 'livecap@fitcheck.local', password: pass },
    db,
  );

  const captured: Array<{ url: string; body: Record<string, unknown>; auth: string }> = [];
  const stubFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    captured.push({
      url: String(url),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      auth: headers.get('authorization') ?? '',
    });
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content:
                '```json\n{"garmentName":"白色正肩T恤","category":"top","sizeChart":[{"size":"S","chestCm":96}]}\n```',
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as unknown as typeof fetch;

  // 1. BYOK end-to-end persistence check: neither BYOK secret nor raw Base64 image may exist in SQLite row
  const secretByok = 'sk-byok-never-persist-99887766';
  const garmentSample = pngDataUrl('byok-garment-sample');
  const chartSample = pngDataUrl('byok-chart-sample');

  const byokResult = await analyzeGarmentForUser(
    user.id,
    {
      garmentImageDataUrl: garmentSample,
      sizeChartImageDataUrl: chartSample,
      byokApiKey: secretByok,
      byokProvider: 'zhipu',
    },
    { db, fetchImpl: stubFetch },
  );
  assert.equal(byokResult.analysis.parsedSpecs.analyzerMeta.provider, 'zhipu');
  assert.equal(byokResult.analysis.parsedSpecs.analyzerMeta.usedByok, true);
  assert.match(captured[0].url, /open\.bigmodel\.cn/);
  assert.equal(captured[0].auth, `Bearer ${secretByok}`);

  const rawPersistedRow = await db.garmentAnalysis.findUniqueOrThrow({
    where: { id: byokResult.analysis.id },
  });
  const dumpedRow = JSON.stringify(rawPersistedRow);
  assert.equal(dumpedRow.includes(secretByok), false, 'BYOK key must never be stored in DB');
  assert.equal(
    dumpedRow.includes('data:image/'),
    false,
    'Raw image Data URL must never be stored in DB',
  );

  // 2. Server-funded live VLM daily cap (DAILY_LIVE_VLM_CAP = 1) blocks excess server-key calls while allowing BYOK
  const prevProvider = process.env.VLM_PROVIDER;
  const prevDashKey = process.env.DASHSCOPE_API_KEY;
  const prevCap = process.env.DAILY_LIVE_VLM_CAP;

  process.env.VLM_PROVIDER = 'dashscope';
  process.env.DASHSCOPE_API_KEY = 'server-dashscope-key';
  process.env.DAILY_LIVE_VLM_CAP = '2';

  try {
    // First server-funded call succeeds (consumes 1 of 2 daily slots; BYOK record above did NOT consume server cap!)
    const firstServerLive = await analyzeGarmentForUser(
      user.id,
      { garmentImageDataUrl: pngDataUrl('server-live-1') },
      { db, fetchImpl: stubFetch },
    );
    assert.equal(firstServerLive.analysis.parsedSpecs.analyzerMeta.provider, 'dashscope');
    assert.equal(firstServerLive.analysis.parsedSpecs.analyzerMeta.usedByok, undefined);

    // Immediate forceRefresh on same image while daily quota still has 1 slot left -> specifically hits 30s sliding cooldown lock!
    await assert.rejects(
      () =>
        analyzeGarmentForUser(
          user.id,
          { garmentImageDataUrl: pngDataUrl('server-live-1'), forceRefresh: true },
          { db, fetchImpl: stubFetch },
        ),
      (err: unknown) =>
        err instanceof VlmAnalyzerError &&
        err.code === 'LIVE_VLM_REFRESH_COOLDOWN' &&
        err.statusCode === 429,
    );

    // Unbilled upstream failures (429 rate-limit & network error) MUST roll back daily/rate/cooldown reservations!
    const rateLimitedFetch = (async () =>
      new Response('{}', { status: 429 })) as unknown as typeof fetch;
    const networkFailFetch = (async () => {
      throw new TypeError('socket hang up');
    }) as unknown as typeof fetch;

    await assert.rejects(
      () =>
        analyzeGarmentForUser(
          user.id,
          { garmentImageDataUrl: pngDataUrl('server-live-rollback-target') },
          { db, fetchImpl: rateLimitedFetch },
        ),
      (err: unknown) =>
        err instanceof VlmAnalyzerError && err.code === 'UPSTREAM_RATE_LIMITED',
    );
    await assert.rejects(
      () =>
        analyzeGarmentForUser(
          user.id,
          { garmentImageDataUrl: pngDataUrl('server-live-rollback-target') },
          { db, fetchImpl: networkFailFetch },
        ),
      (err: unknown) =>
        err instanceof VlmAnalyzerError && err.code === 'UPSTREAM_NETWORK_ERROR',
    );

    // Because both unbilled failures rolled back both daily quota and cooldown lock, retrying the SAME image now succeeds (consuming slot 2 of 2)!
    const recoveredLive = await analyzeGarmentForUser(
      user.id,
      { garmentImageDataUrl: pngDataUrl('server-live-rollback-target') },
      { db, fetchImpl: stubFetch },
    );
    assert.equal(recoveredLive.analysis.parsedSpecs.analyzerMeta.provider, 'dashscope');

    // Third distinct image using server key now hits DAILY_LIVE_VLM_CAP (2) -> 429
    await assert.rejects(
      () =>
        analyzeGarmentForUser(
          user.id,
          { garmentImageDataUrl: pngDataUrl('server-live-3') },
          { db, fetchImpl: stubFetch },
        ),
      (err: unknown) =>
        err instanceof VlmAnalyzerError &&
        err.code === 'LIVE_VLM_DAILY_CAP_REACHED' &&
        err.statusCode === 429,
    );

    // Deleting business GarmentAnalysis records MUST NOT reset consumed daily server quota!
    await deleteUserGarmentAnalysis(user.id, firstServerLive.analysis.id, db);
    await deleteUserGarmentAnalysis(user.id, recoveredLive.analysis.id, db);
    await assert.rejects(
      () =>
        analyzeGarmentForUser(
          user.id,
          { garmentImageDataUrl: pngDataUrl('server-live-after-delete') },
          { db, fetchImpl: stubFetch },
        ),
      (err: unknown) =>
        err instanceof VlmAnalyzerError &&
        err.code === 'LIVE_VLM_DAILY_CAP_REACHED' &&
        err.statusCode === 429,
    );

    // Concurrent burst guard: raise cap from 2 -> 4 (2 slots left) and fire 5 distinct requests in parallel.
    // Strictly 2 may reach upstream `stubFetch`, and 3 must fail closed with 429 BEFORE firing upstream HTTP!
    process.env.DAILY_LIVE_VLM_CAP = '4';
    const callsBeforeBurst = captured.length;
    const burstOutcomes = await Promise.allSettled(
      [1, 2, 3, 4, 5].map(idx =>
        analyzeGarmentForUser(
          user.id,
          { garmentImageDataUrl: pngDataUrl(`burst-distinct-${idx}`) },
          { db, fetchImpl: stubFetch },
        ),
      ),
    );
    const fulfilledBurst = burstOutcomes.filter(r => r.status === 'fulfilled');
    const rejectedBurst = burstOutcomes.filter(r => r.status === 'rejected');
    assert.equal(fulfilledBurst.length, 2, 'strictly 2 remaining daily slots fulfilled');
    assert.equal(rejectedBurst.length, 3, '3 excess concurrent requests blocked');
    assert.equal(
      captured.length - callsBeforeBurst,
      4,
      '2 fulfilled analyses x 2 VLM stages (extraction + director) fired strictly 4 times',
    );

    // Supplying user's own BYOK key bypasses server cap cleanly
    const byokFallback = await analyzeGarmentForUser(
      user.id,
      {
        garmentImageDataUrl: pngDataUrl('server-live-2'),
        byokApiKey: 'user-own-dash-key',
        byokProvider: 'dashscope',
      },
      { db, fetchImpl: stubFetch },
    );
    assert.equal(byokFallback.analysis.parsedSpecs.analyzerMeta.usedByok, true);
  } finally {
    process.env.VLM_PROVIDER = prevProvider ?? 'mock';
    if (prevDashKey === undefined) delete process.env.DASHSCOPE_API_KEY;
    else process.env.DASHSCOPE_API_KEY = prevDashKey;
    if (prevCap === undefined) delete process.env.DAILY_LIVE_VLM_CAP;
    else process.env.DAILY_LIVE_VLM_CAP = prevCap;
  }

  // 3. Missing key fails closed with 503, upstream 401 never echoes secret
  const garment = parseAndValidateImageDataUrl(pngDataUrl('p-err'));
  const prevZhipu = process.env.ZHIPU_API_KEY;
  delete process.env.ZHIPU_API_KEY;
  await assert.rejects(
    () => analyzeGarmentWithVlm({ garmentImage: garment, provider: 'zhipu', fetchImpl: stubFetch }),
    (err: unknown) => err instanceof VlmAnalyzerError && err.statusCode === 503,
  );
  if (prevZhipu !== undefined) process.env.ZHIPU_API_KEY = prevZhipu;

  const unauthorizedFetch = (async () =>
    new Response('{}', { status: 401 })) as unknown as typeof fetch;
  await assert.rejects(
    () =>
      analyzeGarmentWithVlm({
        garmentImage: garment,
        provider: 'zhipu',
        byokApiKey: 'secret-should-not-leak',
        fetchImpl: unauthorizedFetch,
      }),
    (err: unknown) =>
      err instanceof VlmAnalyzerError &&
      err.code === 'UPSTREAM_AUTH_FAILED' &&
      !err.message.includes('secret-should-not-leak'),
  );
});
