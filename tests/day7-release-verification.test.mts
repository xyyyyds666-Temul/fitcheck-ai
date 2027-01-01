import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test, { after, afterEach, before, beforeEach } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { DELETE as deleteAnalyzeRoute, GET as getAnalyzeRoute, POST as postAnalyzeRoute } from '../src/app/api/analyze/route.ts';
import { POST as postAuthDestroyRoute } from '../src/app/api/auth/destroy/route.ts';
import { GET as getAuthMeRoute } from '../src/app/api/auth/me/route.ts';
import { GET as getLooksRoute, POST as postLooksRoute } from '../src/app/api/looks/route.ts';
import { DELETE as deleteLookByIdRoute, PATCH as patchLookByIdRoute } from '../src/app/api/looks/[id]/route.ts';
import { POST as postLooksRecommendRoute } from '../src/app/api/looks/recommend/route.ts';
import { POST as postModelAvatarRoute } from '../src/app/api/model-avatar/route.ts';
import { GET as getProfileRoute, PATCH as patchProfileRoute, PUT as putProfileRoute } from '../src/app/api/profile/route.ts';
import {
  GET as getWardrobeRoute,
  POST as postWardrobeRoute,
} from '../src/app/api/profile/wardrobe/route.ts';
import { DELETE as deleteWardrobeByIdRoute } from '../src/app/api/profile/wardrobe/[id]/route.ts';
import { GET as getQuotaRoute } from '../src/app/api/quota/route.ts';
import { POST as postTryOnRoute } from '../src/app/api/tryon/route.ts';
import { SESSION_COOKIE_NAME, registerAccount } from '../src/lib/auth.ts';
import { TryOnProviderError } from '../src/lib/providers/tryon-provider.ts';
import { formatShanghaiDayKey, getUserDailyFreeTryOnUsage } from '../src/lib/quota.ts';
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

function resetEnv() {
  delete process.env.MODEL_AVATAR_ENABLED;
  delete process.env.TRYON_PROVIDER;
  delete process.env.TRYON_VOLCENGINE_API_KEY;
  delete process.env.TRYON_DASHSCOPE_API_KEY;
  delete process.env.TRYON_VOLCENGINE_MODEL;
  delete process.env.TRYON_TIMEOUT_MS;
  delete process.env.DAILY_LIVE_TRYON_CAP;
  delete process.env.DAILY_FREE_TRYON_LIMIT;
  delete process.env.DASHSCOPE_API_KEY;
  delete process.env.ZHIPU_API_KEY;
  process.env.VLM_PROVIDER = 'mock';
  process.env.TRYON_PROVIDER = 'mock';
}

function makeJsonRequest(
  url: string,
  body: unknown,
  options?: {
    method?: string;
    origin?: string;
    contentType?: string;
    cookie?: string;
  },
): Request {
  const headers: Record<string, string> = {
    Origin: options?.origin ?? 'http://localhost:3000',
    'Content-Type': options?.contentType ?? 'application/json',
  };
  if (options?.cookie) {
    headers.Cookie = options.cookie;
  }
  return new Request(url, {
    method: options?.method ?? 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function avatarUserScopeKey(email: string, dayKey = formatShanghaiDayKey()): string {
  const userDigest = createHash('sha256')
    .update(`fitcheck:avatar:email:${email.trim().toLowerCase()}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
  return `avatar:user:${userDigest}:${dayKey}`;
}

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const st = statSync(fullPath);
    if (st.isDirectory()) {
      results.push(...collectSourceFiles(fullPath));
    } else if (/\.(ts|tsx|mts|mjs|js|jsx)$/.test(entry)) {
      results.push(fullPath);
    }
  }
  return results;
}

before(async () => {
  const created = await createIsolatedTestDatabase('fitcheck-day7-');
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

test('POST /api/model-avatar: contract validation, CSRF, content-type, mock SVG response, and zero image persistence', async () => {
  const prevModelAvatarEnabled = process.env.MODEL_AVATAR_ENABLED;
  process.env.MODEL_AVATAR_ENABLED = 'true';
  try {
    const { user, sessionToken } = await registerAccount(
      { username: 'day7_av_mock', email: 'day7_av_mock@example.com', password: 'Password123!' },
      db,
    );
    const authCookie = `${SESSION_COOKIE_NAME}=${sessionToken}`;
    const validPhoto = pngDataUrl('avatar-mock-photo');

    // 1) Unauthenticated -> 401
    const unauthRes = await postModelAvatarRoute(
      makeJsonRequest('http://localhost:3000/api/model-avatar', {
        photoImageDataUrl: validPhoto,
      }),
    );
    assert.equal(unauthRes.status, 401);
    assert.equal(((await unauthRes.json()) as { error?: string }).error, 'UNAUTHORIZED');

    // 2) Cross-origin CSRF mutation -> 403
    const csrfRes = await postModelAvatarRoute(
      makeJsonRequest(
        'http://localhost:3000/api/model-avatar',
        { photoImageDataUrl: validPhoto },
        { origin: 'https://evil.example.com', cookie: authCookie },
      ),
    );
    assert.equal(csrfRes.status, 403);

    // 3) Wrong Content-Type -> 415
    const wrongCtRes = await postModelAvatarRoute(
      makeJsonRequest(
        'http://localhost:3000/api/model-avatar',
        '{}',
        { contentType: 'text/plain', cookie: authCookie },
      ),
    );
    assert.equal(wrongCtRes.status, 415);

    // 4) Unexpected field -> 400 UNEXPECTED_FIELD
    const unexpectedRes = await postModelAvatarRoute(
      makeJsonRequest(
        'http://localhost:3000/api/model-avatar',
        { photoImageDataUrl: validPhoto, evilExtra: 1 },
        { cookie: authCookie },
      ),
    );
    assert.equal(unexpectedRes.status, 400);
    assert.equal(((await unexpectedRes.json()) as { error?: string }).error, 'UNEXPECTED_FIELD');

    // 5) Invalid image -> 400
    const badImgRes = await postModelAvatarRoute(
      makeJsonRequest(
        'http://localhost:3000/api/model-avatar',
        { photoImageDataUrl: 'data:text/plain;base64,aGVsbG8=' },
        { cookie: authCookie },
      ),
    );
    assert.equal(badImgRes.status, 400);

    // 6) Malformed byokApiKey -> 400 INVALID_BYOK_KEY
    const badByokRes = await postModelAvatarRoute(
      makeJsonRequest(
        'http://localhost:3000/api/model-avatar',
        { photoImageDataUrl: validPhoto, byokApiKey: 'short' },
        { cookie: authCookie },
      ),
    );
    assert.equal(badByokRes.status, 400);
    assert.equal(((await badByokRes.json()) as { error?: string }).error, 'INVALID_BYOK_KEY');

    // 7) Mock mode -> 200 with valid SVG data URL and zero DB image persistence
    const okRes = await postModelAvatarRoute(
      makeJsonRequest(
        'http://localhost:3000/api/model-avatar',
        {
          photoImageDataUrl: validPhoto,
          heightCm: 168,
          weightKg: 54,
          bodyShape: '梨形',
        },
        { cookie: authCookie },
      ),
    );
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as {
      ok: boolean;
      modelImageDataUrl: string;
      provider: string;
      usedByok: boolean;
    };
    assert.equal(okBody.ok, true);
    assert.equal(okBody.provider, 'mock');
    assert.equal(okBody.usedByok, false);
    assert.ok(okBody.modelImageDataUrl.startsWith('data:image/svg+xml;base64,'));

    // Confirm no image data/base64 persisted in DB records for this user
    const persistedUser = await db.user.findUnique({ where: { id: user.id } });
    const serializedUser = JSON.stringify(persistedUser);
    assert.doesNotMatch(serializedUser, /data:image\//);
    assert.equal(await db.garmentAnalysis.count({ where: { userId: user.id } }), 0);
    assert.equal(await db.tryOnLook.count({ where: { userId: user.id } }), 0);
  } finally {
    if (prevModelAvatarEnabled === undefined) delete process.env.MODEL_AVATAR_ENABLED;
    else process.env.MODEL_AVATAR_ENABLED = prevModelAvatarEnabled;
  }
});

test('POST /api/model-avatar live mode: inflight lock, billing rollback vs timeout retention, per-user & global caps, no key leak', async () => {
  const prevModelAvatarEnabled = process.env.MODEL_AVATAR_ENABLED;
  process.env.MODEL_AVATAR_ENABLED = 'true';
  try {
    const serverKey = 'sk-server-avatar-secret-99999';
    const byokKey = 'sk-user-byok-avatar-secret-88888';
    const dayKey = formatShanghaiDayKey();

    process.env.TRYON_PROVIDER = 'volcengine';
    process.env.TRYON_VOLCENGINE_API_KEY = serverKey;
    process.env.DAILY_LIVE_TRYON_CAP = '20';

    const { user: alice, sessionToken: aliceToken } = await registerAccount(
      { username: 'day7_av_live_a', email: 'day7_av_live_a@example.com', password: 'Password123!' },
      db,
    );
    const aliceCookie = `${SESSION_COOKIE_NAME}=${aliceToken}`;
    const aliceScope = avatarUserScopeKey(alice.email, dayKey);
    const validPhoto = pngDataUrl('avatar-live-photo');

    // 1) Concurrent duplicate request from same user hits 429 GENERATION_IN_FLIGHT
    let releaseUpstream!: () => void;
    const upstreamGate = new Promise<void>((resolve) => {
      releaseUpstream = resolve;
    });
    let notifyFetchStarted!: () => void;
    const fetchStarted = new Promise<void>((resolve) => {
      notifyFetchStarted = resolve;
    });

    globalThis.fetch = async () => {
      notifyFetchStarted();
      await upstreamGate;
      return new Response(
        JSON.stringify({ data: [{ b64_json: BASE_PNG.toString('base64') }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const firstPromise = postModelAvatarRoute(
      makeJsonRequest(
        'http://localhost:3000/api/model-avatar',
        { photoImageDataUrl: validPhoto },
        { cookie: aliceCookie },
      ),
    );
    await fetchStarted;

    const duplicateRes = await postModelAvatarRoute(
      makeJsonRequest(
        'http://localhost:3000/api/model-avatar',
        { photoImageDataUrl: validPhoto },
        { cookie: aliceCookie },
      ),
    );
    assert.equal(duplicateRes.status, 429);
    assert.equal(
      ((await duplicateRes.json()) as { error?: string }).error,
      'GENERATION_IN_FLIGHT',
    );

    releaseUpstream();
    const firstRes = await firstPromise;
    assert.equal(firstRes.status, 200);
    const firstBody = (await firstRes.json()) as { provider: string; modelImageDataUrl: string };
    assert.equal(firstBody.provider, 'volcengine');
    assert.ok(firstBody.modelImageDataUrl.startsWith('data:image/png;base64,'));

    // Counter is now 1 for alice
    assert.equal(
      (await db.liveUsageCounter.findUnique({ where: { scopeKey: aliceScope } }))?.usedCount,
      1,
    );

    // 2) Upstream 401 (explicitly unbilled) rolls back daily counter slot and never leaks server key
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: `bad key ${serverKey}` }), { status: 401 });

    const unbilledRes = await postModelAvatarRoute(
      makeJsonRequest(
        'http://localhost:3000/api/model-avatar',
        { photoImageDataUrl: validPhoto },
        { cookie: aliceCookie },
      ),
    );
    assert.equal(unbilledRes.status, 401);
    const unbilledText = await unbilledRes.text();
    assert.equal(unbilledText.includes(serverKey), false, 'Response must never leak server API key');
    assert.equal(
      (await db.liveUsageCounter.findUnique({ where: { scopeKey: aliceScope } }))?.usedCount,
      1,
      'Unbilled 401 must roll back slot',
    );

    // BYOK 401 also never leaks user byokApiKey
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: `bad key ${byokKey}` }), { status: 401 });

    const byokFailRes = await postModelAvatarRoute(
      makeJsonRequest(
        'http://localhost:3000/api/model-avatar',
        { photoImageDataUrl: validPhoto, byokApiKey: byokKey },
        { cookie: aliceCookie },
      ),
    );
    assert.equal(byokFailRes.status, 401);
    const byokFailText = await byokFailRes.text();
    assert.equal(byokFailText.includes(byokKey), false, 'Response must never leak user BYOK key');

    // 3) AbortError timeout (billing uncertain) conservatively retains slot (1 -> 2)
    globalThis.fetch = async () => {
      const abortErr = new Error('The operation was aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    };
    const timeoutRes = await postModelAvatarRoute(
      makeJsonRequest(
        'http://localhost:3000/api/model-avatar',
        { photoImageDataUrl: validPhoto },
        { cookie: aliceCookie },
      ),
    );
    assert.equal(timeoutRes.status, 504);
    assert.equal(
      ((await timeoutRes.json()) as { error?: string }).error,
      'UPSTREAM_TIMEOUT',
    );
    assert.equal(
      (await db.liveUsageCounter.findUnique({ where: { scopeKey: aliceScope } }))?.usedCount,
      2,
      'Timeout must conservatively retain daily counter slot',
    );

    // 4) Per-user daily limit of 5 enforced (already at 2 -> 3 more succeed, 6th returns 429)
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ data: [{ b64_json: BASE_PNG.toString('base64') }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    for (let i = 0; i < 3; i += 1) {
      const ok = await postModelAvatarRoute(
        makeJsonRequest(
          'http://localhost:3000/api/model-avatar',
          { photoImageDataUrl: validPhoto },
          { cookie: aliceCookie },
        ),
      );
      assert.equal(ok.status, 200);
    }
    const sixthRes = await postModelAvatarRoute(
      makeJsonRequest(
        'http://localhost:3000/api/model-avatar',
        { photoImageDataUrl: validPhoto },
        { cookie: aliceCookie },
      ),
    );
    assert.equal(sixthRes.status, 429);
    assert.equal(
      ((await sixthRes.json()) as { error?: string }).error,
      'DAILY_MODEL_AVATAR_LIMIT_REACHED',
    );

    // 5) Global DAILY_LIVE_TRYON_CAP enforced across accounts
    process.env.DAILY_LIVE_TRYON_CAP = '5'; // already used 5 global slots (1 ok + 1 timeout + 3 ok)
    const { sessionToken: bobToken } = await registerAccount(
      { username: 'day7_av_live_b', email: 'day7_av_live_b@example.com', password: 'Password123!' },
      db,
    );
    const bobCookie = `${SESSION_COOKIE_NAME}=${bobToken}`;
    const capRes = await postModelAvatarRoute(
      makeJsonRequest(
        'http://localhost:3000/api/model-avatar',
        { photoImageDataUrl: validPhoto },
        { cookie: bobCookie },
      ),
    );
    assert.equal(capRes.status, 429);
    assert.equal(
      ((await capRes.json()) as { error?: string }).error,
      'LIVE_TRYON_DAILY_CAP_REACHED',
    );
  } finally {
    if (prevModelAvatarEnabled === undefined) delete process.env.MODEL_AVATAR_ENABLED;
    else process.env.MODEL_AVATAR_ENABLED = prevModelAvatarEnabled;
  }
});

test('Protected route auth matrix: no-cookie requests return 401 UNAUTHORIZED', async () => {
  const routes: Array<{ name: string; call: () => Promise<Response> }> = [
    {
      name: 'GET /api/auth/me',
      call: () => getAuthMeRoute(new Request('http://localhost:3000/api/auth/me')),
    },
    {
      name: 'GET /api/quota',
      call: () => getQuotaRoute(new Request('http://localhost:3000/api/quota')),
    },
    {
      name: 'GET /api/profile',
      call: () => getProfileRoute(),
    },
    {
      name: 'PUT /api/profile',
      call: () => putProfileRoute(makeJsonRequest('http://localhost:3000/api/profile', {})),
    },
    {
      name: 'PATCH /api/profile',
      call: () =>
        patchProfileRoute(
          makeJsonRequest('http://localhost:3000/api/profile', { privacyMode: 'L1_PRESET' }, { method: 'PATCH' }),
        ),
    },
    {
      name: 'POST /api/auth/destroy',
      call: () =>
        postAuthDestroyRoute(
          makeJsonRequest('http://localhost:3000/api/auth/destroy', {
            confirmText: 'DESTROY',
            expectedUserId: 'unauth-user',
          }),
        ),
    },
    {
      name: 'GET /api/profile/wardrobe',
      call: () => getWardrobeRoute(),
    },
    {
      name: 'POST /api/profile/wardrobe',
      call: () =>
        postWardrobeRoute(makeJsonRequest('http://localhost:3000/api/profile/wardrobe', {})),
    },
    {
      name: 'DELETE /api/profile/wardrobe/[id]',
      call: () =>
        deleteWardrobeByIdRoute(
          new Request('http://localhost:3000/api/profile/wardrobe/fake-id', {
            method: 'DELETE',
            headers: { origin: 'http://localhost:3000' },
          }),
          { params: Promise.resolve({ id: 'fake-id' }) },
        ),
    },
    {
      name: 'GET /api/analyze',
      call: () => getAnalyzeRoute(new Request('http://localhost:3000/api/analyze')),
    },
    {
      name: 'POST /api/analyze',
      call: () => postAnalyzeRoute(makeJsonRequest('http://localhost:3000/api/analyze', {})),
    },
    {
      name: 'DELETE /api/analyze',
      call: () =>
        deleteAnalyzeRoute(
          new Request('http://localhost:3000/api/analyze?id=fake-id', {
            method: 'DELETE',
            headers: { origin: 'http://localhost:3000' },
          }),
        ),
    },
    {
      name: 'POST /api/tryon',
      call: () => postTryOnRoute(makeJsonRequest('http://localhost:3000/api/tryon', {})),
    },
    {
      name: 'POST /api/model-avatar',
      call: () =>
        postModelAvatarRoute(makeJsonRequest('http://localhost:3000/api/model-avatar', {})),
    },
    {
      name: 'GET /api/looks',
      call: () => getLooksRoute(new Request('http://localhost:3000/api/looks')),
    },
    {
      name: 'POST /api/looks',
      call: () => postLooksRoute(makeJsonRequest('http://localhost:3000/api/looks', {})),
    },
    {
      name: 'PATCH /api/looks/[id]',
      call: () =>
        patchLookByIdRoute(
          makeJsonRequest('http://localhost:3000/api/looks/fake-id', { isFavorite: true }, { method: 'PATCH' }),
          { params: Promise.resolve({ id: 'fake-id' }) },
        ),
    },
    {
      name: 'DELETE /api/looks/[id]',
      call: () =>
        deleteLookByIdRoute(
          new Request('http://localhost:3000/api/looks/fake-id', {
            method: 'DELETE',
            headers: { origin: 'http://localhost:3000' },
          }),
          { params: Promise.resolve({ id: 'fake-id' }) },
        ),
    },
    {
      name: 'POST /api/looks/recommend',
      call: () =>
        postLooksRecommendRoute(makeJsonRequest('http://localhost:3000/api/looks/recommend', {})),
    },
  ];

  for (const route of routes) {
    const res = await route.call();
    assert.equal(res.status, 401, `${route.name} must return 401 without session cookie`);
    const body = (await res.json()) as { error?: string };
    assert.equal(body.error, 'UNAUTHORIZED', `${route.name} must return UNAUTHORIZED error code`);
  }
});

test('20-concurrency stress: single account free try-on quota (3 ok / 17 402), global cap (2 ok / 18 429), and destroy+re-register preserves counter', async () => {
  const nowMs = Date.parse('2026-12-29T08:00:00.000Z');

  // A) Single account with 3 daily free credits receiving 20 concurrent calls
  const { user: singleUser } = await registerAccount(
    { username: 'day7_stress_1', email: 'day7_stress_1@example.com', password: 'Password123!' },
    db,
  );
  const singleResults = await Promise.allSettled(
    Array.from({ length: 20 }, (_, i) =>
      runTryOnForUser(
        singleUser.id,
        {
          avatarSource: 'L1_PRESET',
          presetAvatarId: 'female-standard-m',
          slots: { top: { label: `压力上衣${i}`, imageDataUrl: pngDataUrl(`s1-${i}`) } },
        },
        { db, nowMs },
      ),
    ),
  );

  const singleOk = singleResults.filter((r) => r.status === 'fulfilled');
  const singleErr = singleResults.filter((r) => r.status === 'rejected');
  assert.equal(singleOk.length, 3, 'Strictly 3 calls must succeed');
  assert.equal(singleErr.length, 17, 'Strictly 17 calls must be rejected');
  for (const r of singleErr) {
    assert.ok(r.reason instanceof TryOnProviderError);
    assert.equal(r.reason.statusCode, 402);
    assert.equal(r.reason.code, 'DAILY_FREE_TRYON_CREDITS_EXHAUSTED');
  }
  const usageAfterSingle = await getUserDailyFreeTryOnUsage(
    singleUser.id,
    db,
    nowMs,
    singleUser.email,
  );
  assert.equal(usageAfterSingle.used, 3);
  assert.equal(usageAfterSingle.remaining, 0);

  // Destroy + re-register with same email must preserve LiveUsageCounter (never reset daily counter)
  const reusedEmail = singleUser.email;
  await db.user.delete({ where: { id: singleUser.id } });
  const { user: recreated } = await registerAccount(
    { username: 'day7_stress_1b', email: reusedEmail, password: 'Password123!' },
    db,
  );
  const usageAfterReregister = await getUserDailyFreeTryOnUsage(
    recreated.id,
    db,
    nowMs,
    recreated.email,
  );
  assert.equal(usageAfterReregister.used, 3);
  assert.equal(usageAfterReregister.remaining, 0);

  // B) Multiple accounts hitting global DAILY_LIVE_TRYON_CAP=2 (mocked fetch live mode) with 20 concurrent calls
  process.env.TRYON_PROVIDER = 'volcengine';
  process.env.TRYON_VOLCENGINE_API_KEY = 'sk-day7-cap-stress-key';
  process.env.DAILY_LIVE_TRYON_CAP = '2';

  const capUsers = await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      registerAccount(
        {
          username: `day7_cap_${i}`,
          email: `day7_cap_${i}@example.com`,
          password: 'Password123!',
        },
        db,
      ),
    ),
  );

  const capResults = await Promise.allSettled(
    capUsers.map(({ user }, i) =>
      runTryOnForUser(
        user.id,
        {
          avatarSource: 'L3_FULL_LOCAL',
          avatarImageDataUrl: pngDataUrl(`cap-av-${i}`),
          slots: { top: { label: `并发${i}`, imageDataUrl: pngDataUrl(`cap-top-${i}`) } },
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
      ),
    ),
  );

  const capOk = capResults.filter((r) => r.status === 'fulfilled');
  const capErr = capResults.filter((r) => r.status === 'rejected');
  assert.equal(capOk.length, 2, 'Strictly 2 calls must succeed under global cap=2');
  assert.equal(capErr.length, 18, 'Strictly 18 calls must be rejected under global cap=2');
  for (const r of capErr) {
    assert.ok(r.reason instanceof TryOnProviderError);
    assert.equal(r.reason.statusCode, 429);
    assert.equal(r.reason.code, 'LIVE_TRYON_DAILY_CAP_REACHED');
  }
});

test('.env.example completeness: every process.env.<NAME> referenced in src/ (except NODE_ENV) is declared', () => {
  const srcDir = join(process.cwd(), 'src');
  const envExamplePath = join(process.cwd(), '.env.example');
  const envExampleContent = readFileSync(envExamplePath, 'utf8');

  const declared = new Set<string>();
  for (const line of envExampleContent.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=/);
    if (match) declared.add(match[1]);
  }

  const used = new Set<string>();
  const envPattern = /process\.env\.([A-Z][A-Z0-9_]*)/g;
  for (const file of collectSourceFiles(srcDir)) {
    const content = readFileSync(file, 'utf8');
    let m: RegExpExecArray | null;
    while ((m = envPattern.exec(content)) !== null) {
      if (m[1] !== 'NODE_ENV') used.add(m[1]);
    }
  }

  const missing = [...used].filter((name) => !declared.has(name)).sort();
  assert.deepEqual(
    missing,
    [],
    `Missing env vars in .env.example: ${missing.join(', ')}`,
  );
});
