import assert from 'node:assert/strict';
import test, { after, before, beforeEach } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import {
  DELETE as deleteLookRoute,
  PATCH as patchLookRoute,
} from '../src/app/api/looks/[id]/route.ts';
import { GET as getLooksRoute, POST as postLooksRoute } from '../src/app/api/looks/route.ts';
import { registerAccount } from '../src/lib/auth.ts';
import {
  LooksValidationError,
  createUserLook,
  deleteUserLook,
  listUserLooks,
  updateUserLook,
} from '../src/lib/looks.ts';
import { buildLookSummaryMetrics } from '../src/lib/looks-shared.ts';
import {
  destroyUserAccountCompletely,
  getMemorySnapshot,
  upsertBodyProfileAndPrivacy,
} from '../src/lib/profile.ts';
import { createIsolatedTestDatabase } from './helpers/test-db.mts';

let db: PrismaClient;
let cleanupDb: (() => Promise<void>) | null = null;
const globalPrismaSlot = globalThis as unknown as { fitcheckPrismaOverride?: PrismaClient };

before(async () => {
  const created = await createIsolatedTestDatabase('fitcheck-day6-');
  db = created.db;
  cleanupDb = created.cleanup;
  globalPrismaSlot.fitcheckPrismaOverride = db;
});

beforeEach(() => {
  process.env.VLM_PROVIDER = 'mock';
  process.env.TRYON_PROVIDER = 'mock';
});

after(async () => {
  delete globalPrismaSlot.fitcheckPrismaOverride;
  if (cleanupDb) await cleanupDb();
});

async function createSeededUser(suffix: string) {
  const email = `day6-${suffix}-${Date.now()}-${Math.random().toString(16).slice(2)}@example.com`;
  const username = `d6_${suffix}_${Math.random().toString(36).slice(2, 8)}`;
  const { user, sessionToken } = await registerAccount(
    {
      username,
      email,
      password: 'StrongPassword!123',
    },
    db,
  );
  return { user, cookie: `fitcheck_session=${sessionToken}` };
}

function makeRequest(
  path: string,
  options: {
    method?: string;
    cookie?: string;
    origin?: string | null;
    contentType?: string;
    body?: unknown;
  } = {},
) {
  const headers = new Headers();
  if (options.cookie) headers.set('cookie', options.cookie);
  if (options.origin !== null) {
    headers.set('origin', options.origin ?? 'http://localhost:3000');
  }
  if (options.contentType !== undefined) {
    headers.set('content-type', options.contentType);
  } else if (options.body !== undefined) {
    headers.set('content-type', 'application/json');
  }
  return new Request(`http://localhost:3000${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
}

async function seedAnalysis(
  userId: string,
  hashSuffix: string,
  overrides: {
    title?: string;
    silhouette?: string;
    waistline?: string;
    fabric?: Array<{ material: string; percentage: number }>;
    roastWarnings?: string[];
    recommendedSize?: string;
    wardrobeScore?: number;
  } = {},
) {
  return db.garmentAnalysis.create({
    data: {
      userId,
      imageSha256: hashSuffix.padEnd(64, 'a').slice(0, 64),
      title: overrides.title ?? '高腰直筒牛仔裤',
      platformTag: '淘宝',
      priceCny: 159,
      category: 'bottom',
      parsedSpecsJson: JSON.stringify({
        schemaVersion: 1,
        garmentName: overrides.title ?? '高腰直筒牛仔裤',
        category: 'bottom',
        subCategory: '直筒牛仔裤',
        primaryColor: '浅蓝',
        secondaryColors: [],
        silhouette: overrides.silhouette ?? 'regular',
        lengthClass: 'long',
        neckline: null,
        sleeveStyle: null,
        waistline: overrides.waistline ?? 'high',
        fabricComposition: overrides.fabric ?? [{ material: '纯棉', percentage: 98 }],
        fabricFeelSummary: '硬挺有型',
        craftHighlights: [],
        riskHintsFromVisual: overrides.roastWarnings ?? [],
      }),
      fitReportJson: JSON.stringify({
        schemaVersion: 1,
        stage: 'day4_evaluated',
        recommendedSize: overrides.recommendedSize ?? 'M',
        summaryHeadline: '余量合适',
        roastWarnings: overrides.roastWarnings ?? [],
        sizeChartReady: true,
        isSimulatedData: true,
      }),
      wardrobeScore: overrides.wardrobeScore ?? 86,
    },
  });
}

test('unauthenticated requests to /api/looks endpoints return 401', async () => {
  const getRes = await getLooksRoute(makeRequest('/api/looks'));
  assert.equal(getRes.status, 401);

  const postRes = await postLooksRoute(
    makeRequest('/api/looks', { method: 'POST', body: { title: 't' } }),
  );
  assert.equal(postRes.status, 401);

  const patchRes = await patchLookRoute(
    makeRequest('/api/looks/abc', { method: 'PATCH', body: { isFavorite: true } }),
    { params: Promise.resolve({ id: 'abc' }) },
  );
  assert.equal(patchRes.status, 401);

  const delRes = await deleteLookRoute(makeRequest('/api/looks/abc', { method: 'DELETE' }), {
    params: Promise.resolve({ id: 'abc' }),
  });
  assert.equal(delRes.status, 401);
});

test('CSRF cross-origin mutations and wrong Content-Type are rejected', async () => {
  const { cookie } = await createSeededUser('csrf');

  const crossOrigin = await postLooksRoute(
    makeRequest('/api/looks', {
      method: 'POST',
      cookie,
      origin: 'https://evil.example.com',
      body: { title: 'x' },
    }),
  );
  assert.equal(crossOrigin.status, 403);

  const wrongMime = await postLooksRoute(
    makeRequest('/api/looks', {
      method: 'POST',
      cookie,
      contentType: 'text/plain',
      body: { title: 'x' },
    }),
  );
  assert.equal(wrongMime.status, 415);

  const patchCrossOrigin = await patchLookRoute(
    makeRequest('/api/looks/abc', {
      method: 'PATCH',
      cookie,
      origin: 'https://evil.example.com',
      body: { isFavorite: true },
    }),
    { params: Promise.resolve({ id: 'abc' }) },
  );
  assert.equal(patchCrossOrigin.status, 403);

  const patchWrongMime = await patchLookRoute(
    makeRequest('/api/looks/abc', {
      method: 'PATCH',
      cookie,
      contentType: 'text/plain',
      body: { isFavorite: true },
    }),
    { params: Promise.resolve({ id: 'abc' }) },
  );
  assert.equal(patchWrongMime.status, 415);

  const deleteCrossOrigin = await deleteLookRoute(
    makeRequest('/api/looks/abc', {
      method: 'DELETE',
      cookie,
      origin: 'https://evil.example.com',
    }),
    { params: Promise.resolve({ id: 'abc' }) },
  );
  assert.equal(deleteCrossOrigin.status, 403);
});

test('create, list, filter by pkGroupName and onlyFavorites work cleanly', async () => {
  const { user, cookie } = await createSeededUser('crud');
  const analysis = await seedAnalysis(user.id, '1111');

  const createRes = await postLooksRoute(
    makeRequest('/api/looks', {
      method: 'POST',
      cookie,
      body: {
        title: '淘宝通勤裤套装',
        localImageKey: `tryon:${user.id}:sig-1`,
        slots: {
          bottom: { label: '浅蓝直筒裤', analysisId: analysis.id },
        },
        platformTag: '淘宝',
        priceCny: 159.5,
        pkGroupName: '春装通勤裤对比',
      },
    }),
  );
  assert.equal(createRes.status, 201);
  const createdJson = (await createRes.json()) as {
    ok: boolean;
    look: {
      id: string;
      title: string;
      platformTag: string;
      priceCny: number;
      pkGroupName: string;
      linkedAnalyses: Array<{ recommendedSize: string; wardrobeScore: number }>;
    };
  };
  assert.equal(createdJson.ok, true);
  assert.equal(createdJson.look.platformTag, '淘宝');
  assert.equal(createdJson.look.priceCny, 159.5);
  assert.equal(createdJson.look.linkedAnalyses[0]?.recommendedSize, 'M');

  const second = await createUserLook(
    user.id,
    {
      title: '拼多多备选套装',
      localImageKey: `tryon:${user.id}:sig-2`,
      platformTag: '拼多多',
      priceCny: 69,
      pkGroupName: '周末出游',
    },
    db,
  );

  // Filter by group
  const groupRes = await getLooksRoute(
    makeRequest('/api/looks?pkGroupName=' + encodeURIComponent('春装通勤裤对比'), { cookie }),
  );
  assert.equal(groupRes.status, 200);
  const groupJson = (await groupRes.json()) as { looks: Array<{ id: string }> };
  assert.equal(groupJson.looks.length, 1);
  assert.equal(groupJson.looks[0]?.id, createdJson.look.id);

  // Favorite second look and verify onlyFavorites filter
  await updateUserLook(user.id, second.id, { isFavorite: true }, db);
  const favRes = await getLooksRoute(makeRequest('/api/looks?onlyFavorites=true', { cookie }));
  const favJson = (await favRes.json()) as { looks: Array<{ id: string }> };
  assert.equal(favJson.looks.length, 1);
  assert.equal(favJson.looks[0]?.id, second.id);

  // Summary metrics helper check
  const metrics = buildLookSummaryMetrics(createdJson.look as never);
  assert.deepEqual(metrics.recommendedSizes, ['M']);
  assert.equal(metrics.avgWardrobeScore, 86);
});

test('image payloads, unexpected fields, forged localImageKey, and invalid inputs are rejected', async () => {
  const { user } = await createSeededUser('validate');
  const other = await createSeededUser('other');

  await assert.rejects(
    () =>
      createUserLook(
        user.id,
        {
          title: '含图非法请求',
          localImageKey: `tryon:${user.id}:sig-a`,
          imageDataUrl: 'data:image/png;base64,abc',
        },
        db,
      ),
    (err: unknown) => err instanceof LooksValidationError && err.code === 'UNEXPECTED_FIELD',
  );

  // Nested Base64 data URL inside an allowed slot label must trigger IMAGE_PAYLOAD_FORBIDDEN.
  await assert.rejects(
    () =>
      createUserLook(
        user.id,
        {
          title: '嵌套 Base64 非法请求',
          localImageKey: `tryon:${user.id}:sig-nested`,
          slots: {
            bottom: { label: 'data:image/png;base64,iVBORw0KGgo=' },
          },
        },
        db,
      ),
    (err: unknown) =>
      err instanceof LooksValidationError && err.code === 'IMAGE_PAYLOAD_FORBIDDEN',
  );

  await assert.rejects(
    () =>
      createUserLook(
        user.id,
        {
          title: '伪造他人键名',
          localImageKey: `tryon:${other.user.id}:sig-stolen`,
        },
        db,
      ),
    (err: unknown) =>
      err instanceof LooksValidationError && err.code === 'INVALID_LOCAL_IMAGE_KEY',
  );

  await assert.rejects(
    () =>
      createUserLook(
        user.id,
        {
          title: '   ',
          localImageKey: `tryon:${user.id}:sig-b`,
        },
        db,
      ),
    (err: unknown) => err instanceof LooksValidationError && err.code === 'INVALID_TITLE',
  );

  await assert.rejects(
    () =>
      createUserLook(
        user.id,
        {
          title: '负价格',
          localImageKey: `tryon:${user.id}:sig-c`,
          priceCny: -10,
        },
        db,
      ),
    (err: unknown) => err instanceof LooksValidationError && err.code === 'INVALID_PRICE',
  );
});

test('strict cross-account isolation on analysis references, update, list, and delete', async () => {
  const alice = await createSeededUser('alice');
  const bob = await createSeededUser('bob');
  const aliceAnalysis = await seedAnalysis(alice.user.id, 'aaaa');

  // Bob cannot link Alice's analysisId
  await assert.rejects(
    () =>
      createUserLook(
        bob.user.id,
        {
          title: '越权引用',
          localImageKey: `tryon:${bob.user.id}:sig-1`,
          slots: { bottom: { label: '偷来的分析', analysisId: aliceAnalysis.id } },
        },
        db,
      ),
    (err: unknown) => err instanceof LooksValidationError && err.code === 'ANALYSIS_NOT_FOUND',
  );

  const aliceLook = await createUserLook(
    alice.user.id,
    {
      title: 'Alice 专属套装',
      localImageKey: `tryon:${alice.user.id}:sig-1`,
    },
    db,
  );

  // Bob cannot see, patch, or delete Alice's look
  const bobLooks = await listUserLooks(bob.user.id, {}, db);
  assert.equal(bobLooks.length, 0);

  await assert.rejects(
    () => updateUserLook(bob.user.id, aliceLook.id, { isFavorite: true }, db),
    (err: unknown) => err instanceof LooksValidationError && err.statusCode === 404,
  );

  await assert.rejects(
    () => deleteUserLook(bob.user.id, aliceLook.id, db),
    (err: unknown) => err instanceof LooksValidationError && err.statusCode === 404,
  );
});

test('favorite and eliminate update BodyProfile styleMemoryJson while preserving presetLocked and deduplicating', async () => {
  const { user } = await createSeededUser('memory');

  // Set up BodyProfile with manually locked preset avatar
  await upsertBodyProfileAndPrivacy(
    user.id,
    {
      heightCm: 162,
      weightKg: 52,
      presetAvatarId: 'female-petite-s',
      styleMemory: { liked: ['法式极简'], avoid: [] },
    },
    db,
  );

  const favAnalysis = await seedAnalysis(user.id, '2222', {
    silhouette: 'slim',
    waistline: 'high',
    fabric: [{ material: '纯棉', percentage: 98 }],
  });
  const badAnalysis = await seedAnalysis(user.id, '3333', {
    silhouette: 'oversized',
    fabric: [{ material: '聚酯纤维', percentage: 90 }],
    roastWarnings: ['高比例涤纶易起球显廉价'],
  });

  const favLook = await createUserLook(
    user.id,
    {
      title: '显瘦高腰套',
      localImageKey: `tryon:${user.id}:fav-1`,
      slots: { bottom: { label: '高腰直筒裤', analysisId: favAnalysis.id } },
    },
    db,
  );
  const badLook = await createUserLook(
    user.id,
    {
      title: '踩雷涤纶套',
      localImageKey: `tryon:${user.id}:bad-1`,
      slots: { top: { label: '廉价涤纶外套', analysisId: badAnalysis.id } },
    },
    db,
  );

  // Favorite updates liked tags and preserves presetLocked
  const favUpdate = await updateUserLook(
    user.id,
    favLook.id,
    { isFavorite: true, verdict: 'favorite' },
    db,
  );
  assert.equal(favUpdate.hasBodyProfile, true);
  assert.ok(favUpdate.updatedStyleMemory.liked.includes('法式极简'));
  assert.ok(favUpdate.updatedStyleMemory.liked.includes('高腰线'));
  assert.ok(favUpdate.updatedStyleMemory.liked.includes('纯棉'));

  // Repeat favorite adds zero duplicate tags
  const repeatFav = await updateUserLook(
    user.id,
    favLook.id,
    { isFavorite: true, verdict: 'favorite' },
    db,
  );
  assert.equal(repeatFav.addedTags.length, 0);

  // Unfavorite keeps existing liked tags intact
  const unfaved = await updateUserLook(user.id, favLook.id, { isFavorite: false }, db);
  assert.equal(unfaved.look.isFavorite, false);
  assert.ok(unfaved.updatedStyleMemory.liked.includes('高腰线'));

  // Eliminate adds avoid tags
  const elim = await updateUserLook(user.id, badLook.id, { verdict: 'eliminate' }, db);
  assert.equal(elim.look.verdict, 'eliminate');
  assert.ok(elim.updatedStyleMemory.avoid.includes('高比例聚酯纤维'));

  // Verify presetAvatarLocked remained true!
  const snapshot = await getMemorySnapshot(user.id, db);
  assert.equal(snapshot.bodyProfile?.presetAvatarLocked, true);
  assert.equal(snapshot.bodyProfile?.presetAvatarId, 'female-petite-s');
});

test('favorite without BodyProfile succeeds safely without crashing', async () => {
  const { user } = await createSeededUser('noprofile');
  const look = await createUserLook(
    user.id,
    {
      title: '无建档临时试穿',
      localImageKey: `tryon:${user.id}:tmp-1`,
    },
    db,
  );

  const res = await updateUserLook(
    user.id,
    look.id,
    { isFavorite: true, verdict: 'favorite' },
    db,
  );
  assert.equal(res.look.isFavorite, true);
  assert.equal(res.hasBodyProfile, false);
  assert.deepEqual(res.updatedStyleMemory, { liked: [], avoid: [] });
});

test('delete returns canDeleteLocalImage based on remaining references and destroy cascades looks', async () => {
  const { user } = await createSeededUser('delete');
  const sharedKey = `tryon:${user.id}:shared-sig`;

  const look1 = await createUserLook(user.id, { title: '搭配 A', localImageKey: sharedKey }, db);
  const look2 = await createUserLook(user.id, { title: '搭配 B', localImageKey: sharedKey }, db);

  const del1 = await deleteUserLook(user.id, look1.id, db);
  assert.equal(del1.canDeleteLocalImage, false);

  const del2 = await deleteUserLook(user.id, look2.id, db);
  assert.equal(del2.canDeleteLocalImage, true);

  // Cascade delete on account destroy
  await createUserLook(user.id, { title: '待销毁搭配', localImageKey: sharedKey }, db);
  await destroyUserAccountCompletely(user.id, 'DESTROY', {
    db,
    expectedUserId: user.id,
    requireExpectedUserId: true,
  });
  const remaining = await db.tryOnLook.count({ where: { userId: user.id } });
  assert.equal(remaining, 0);
});
