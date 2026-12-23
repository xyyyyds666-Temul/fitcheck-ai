import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { registerAccount, requireTokenUser } from '../src/lib/auth.ts';
import { createIsolatedTestDatabase } from './helpers/test-db.mts';
import {
  markUserMediaDestroying,
  saveLocalAvatar,
  saveLocalGarmentThumb,
  unmarkUserMediaDestroying,
} from '../src/lib/idb-media.ts';
import {
  applyIrreversibleFaceMaskToRgba,
  assertSafeSourceDimensions,
  computeHeadMaskRects,
  extractDominantColorLabelFromRgba,
  scaleDimensionsToMax,
  sniffImageHeaderDimensions,
} from '../src/lib/image-privacy.ts';
import {
  PRESET_AVATARS,
  isValidPresetAvatarId,
  recommendPresetAvatarId,
} from '../src/lib/preset-avatars.ts';
import {
  MAX_WARDROBE_ITEMS_PER_USER,
  ProfileValidationError,
  addWardrobeItem,
  deleteWardrobeItem,
  destroyUserAccountCompletely,
  getMemorySnapshot,
  updatePrivacySettings,
  upsertBodyProfileAndPrivacy,
} from '../src/lib/profile.ts';
import { readBoundedJsonBody, verifySameOriginMutation } from '../src/lib/security.ts';

let db: PrismaClient;
let cleanupDb: (() => Promise<void>) | null = null;

before(async () => {
  const isolated = await createIsolatedTestDatabase('fitcheck-day2-test-');
  db = isolated.db;
  cleanupDb = isolated.cleanup;
});

after(async () => {
  await cleanupDb?.();
});

test('L1 preset avatar library provides 8 valid SVG assets and deterministic body matching', () => {
  assert.equal(PRESET_AVATARS.length, 8);

  for (const avatar of PRESET_AVATARS) {
    assert.equal(isValidPresetAvatarId(avatar.id), true);
    const diskPath = join(process.cwd(), 'public', avatar.svgUrl.replace(/^\//, ''));
    assert.equal(existsSync(diskPath), true, `Missing preset SVG: ${diskPath}`);
    const content = readFileSync(diskPath, 'utf8');
    assert.ok(content.includes('<svg'), `Invalid SVG content in ${diskPath}`);
    assert.equal(/<script/i.test(content), false, `SVG must not contain scripts: ${diskPath}`);
  }

  assert.equal(recommendPresetAvatarId({ heightCm: 155, weightKg: 44 }), 'female-petite-s');
  assert.equal(
    recommendPresetAvatarId({
      heightCm: 162,
      weightKg: 56,
      bodyShape: '梨形（假胯宽/臀腿丰满）',
    }),
    'female-pear-m',
  );
  assert.equal(recommendPresetAvatarId({ heightCm: 172, weightKg: 57 }), 'female-tall-m');
  assert.equal(recommendPresetAvatarId({ heightCm: 180, weightKg: 82 }), 'male-athletic-xl');
});

test('L2 local face masking covers 100% full-width fallback (off-center faces), multi-face detection, and decompression bomb guards', () => {
  // Guard against NaN / zero / decompression-bomb dimensions (including pre-decode PNG header sniffing), while allowing 48MP smartphone photos.
  assert.throws(() => scaleDimensionsToMax(Number.NaN, 1000, 1280), /尺寸无效/);
  assert.throws(() => assertSafeSourceDimensions(15000, 15000), /分辨率过大/);
  assert.doesNotThrow(() => assertSafeSourceDimensions(8064, 6048)); // 48.8 MP phone photo allowed

  const fakePngBombHeader = new Uint8Array(24);
  fakePngBombHeader.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(fakePngBombHeader.buffer);
  view.setUint32(16, 25000, false);
  view.setUint32(20, 25000, false);
  const sniffed = sniffImageHeaderDimensions(fakePngBombHeader);
  assert.deepEqual(sniffed, { width: 25000, height: 25000 });
  assert.throws(() => assertSafeSourceDimensions(sniffed!.width, sniffed!.height), /分辨率过大/);

  // Also test JPEG SOF0 and WebP VP8X header dimension sniffers.
  const fakeJpegSof0 = new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x07, 0x80, 0x04, 0x38, 0x03,
  ]);
  assert.deepEqual(sniffImageHeaderDimensions(fakeJpegSof0), { width: 1080, height: 1920 });

  const fakeWebpVp8x = new Uint8Array(30);
  fakeWebpVp8x.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], 0);
  fakeWebpVp8x.set([0x56, 0x50, 0x38, 0x58], 12); // 'VP8X'
  // width-1 = 1279 (0x0004FF LE), height-1 = 1799 (0x000707 LE)
  fakeWebpVp8x[24] = 0xff;
  fakeWebpVp8x[25] = 0x04;
  fakeWebpVp8x[27] = 0x07;
  fakeWebpVp8x[28] = 0x07;
  assert.deepEqual(sniffImageHeaderDimensions(fakeWebpVp8x), { width: 1280, height: 1800 });

  const scaled = scaleDimensionsToMax(2400, 3600, 1280);
  assert.equal(scaled.height, 1280);
  assert.equal(scaled.width, 853);

  const width = 100;
  const height = 200;
  const rgba = new Uint8ClampedArray(width * height * 4);

  // Fill top head zone (including far-left x=3 and far-right x=96 off-center faces) with [242, 91, 77]
  // and torso with blue [40, 110, 210].
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      if (y < 48) {
        rgba[idx] = 242;
        rgba[idx + 1] = 91;
        rgba[idx + 2] = 77;
        rgba[idx + 3] = 255;
      } else {
        rgba[idx] = 40;
        rgba[idx + 1] = 110;
        rgba[idx + 2] = 210;
        rgba[idx + 3] = 255;
      }
    }
  }

  // Fallback without FaceDetector must mask 100% full width (x=0..width) so off-center faces never leak.
  const fallbackPlan = computeHeadMaskRects(width, height, 0.24, null);
  assert.equal(fallbackPlan.strategy, 'top-band-fallback');
  assert.equal(fallbackPlan.rects.length, 1);
  assert.equal(fallbackPlan.rects[0].x, 0);
  assert.equal(fallbackPlan.rects[0].width, 100);
  assert.equal(fallbackPlan.rects[0].height, 48);

  applyIrreversibleFaceMaskToRgba(rgba, width, height, fallbackPlan.rects[0], 10);

  // Check far-left (x=3, y=20), center (x=50, y=20), and far-right (x=96, y=20) — zero original RGB survives.
  for (const checkX of [0, 3, 50, 96, 99]) {
    const idx = (20 * width + checkX) * 4;
    assert.notEqual(rgba[idx], 242);
    assert.notEqual(rgba[idx + 1], 91);
  }

  // Lower torso garment pixels remain completely untouched.
  const torsoIdx = (130 * width + 50) * 4;
  assert.equal(rgba[torsoIdx], 40);
  assert.equal(rgba[torsoIdx + 1], 110);
  assert.equal(rgba[torsoIdx + 2], 210);
  assert.equal(extractDominantColorLabelFromRgba(rgba, width, height), '藏青/深蓝');

  // Multi-face detection masks ALL detected faces + overlays full-width top safety band by default (or face-only when overlayTopBand=false).
  const multiBuf = new Uint8ClampedArray(width * height * 4).fill(242);
  const multiPlan = computeHeadMaskRects(width, height, 0.24, [
    { x: 12, y: 18, width: 18, height: 20 },
    { x: 68, y: 55, width: 16, height: 18 },
  ]);
  assert.equal(multiPlan.strategy, 'face-detector+top-band');
  assert.equal(multiPlan.rects.length, 3);
  for (const rect of multiPlan.rects) {
    applyIrreversibleFaceMaskToRgba(multiBuf, width, height, rect, 8);
  }
  const face1Idx = (24 * width + 18) * 4;
  const face2Idx = (62 * width + 74) * 4;
  assert.notEqual(multiBuf[face1Idx], 242);
  assert.notEqual(multiBuf[face2Idx], 242);

  const faceOnlyPlan = computeHeadMaskRects(
    width,
    height,
    0.24,
    [
      { x: 12, y: 18, width: 18, height: 20 },
      { x: 68, y: 55, width: 16, height: 18 },
    ],
    { overlayTopBand: false },
  );
  assert.equal(faceOnlyPlan.strategy, 'face-detector');
  assert.equal(faceOnlyPlan.rects.length, 2);
});

test('Destroying barrier synchronously blocks late local media writes to prevent race re-creation', async () => {
  const sampleUserId = 'race-check-user';
  markUserMediaDestroying(sampleUserId);
  try {
    await assert.rejects(
      () =>
        saveLocalAvatar(sampleUserId, {
          mode: 'L3_FULL_LOCAL',
          blob: new Blob(['x'], { type: 'image/jpeg' }),
          width: 100,
          height: 200,
        }),
      /正在执行销毁清理/,
    );
    await assert.rejects(
      () =>
        saveLocalGarmentThumb(
          sampleUserId,
          'item-1',
          new Blob(['x'], { type: 'image/jpeg' }),
        ),
      /正在执行销毁清理/,
    );
  } finally {
    unmarkUserMediaDestroying(sampleUserId);
  }
});

test('BodyProfile & WardrobeItem enforce key allowlists, auto-recommend L1 avatar, preserve styleMemory, cap at 50 items, and block IDOR', async () => {
  const pass = ['Memory', 'Safe', '2026'].join('!');
  const userA = await registerAccount(
    { username: '测试用户A', email: 'usera@fitcheck.local', password: pass },
    db,
  );
  const userB = await registerAccount(
    { username: '测试用户B', email: 'userb@fitcheck.local', password: pass },
    db,
  );

  // Before BodyProfile exists, updatePrivacySettings persists privacyMode and honestly reports presetPersisted=false.
  const preProfilePatch = await updatePrivacySettings(
    userA.user.id,
    { privacyMode: 'L1_PRESET', presetAvatarId: 'female-tall-m' },
    db,
  );
  assert.equal(preProfilePatch.privacyMode, 'L1_PRESET');
  assert.equal(preProfilePatch.presetPersisted, false);
  assert.equal(preProfilePatch.presetAvatarId, null);

  // Reject out-of-range measurements and unknown/image top-level keys.
  await assert.rejects(
    () => upsertBodyProfileAndPrivacy(userA.user.id, { heightCm: 85, weightKg: 50 }, db),
    (err: unknown) => err instanceof ProfileValidationError && err.statusCode === 400,
  );
  await assert.rejects(
    () =>
      upsertBodyProfileAndPrivacy(
        userA.user.id,
        { heightCm: 165, weightKg: 52, photo: 'raw-bytes' } as never,
        db,
      ),
    (err: unknown) => err instanceof ProfileValidationError && /禁止向服务端提交图片字段/.test(err.message),
  );
  await assert.rejects(
    () =>
      upsertBodyProfileAndPrivacy(
        userA.user.id,
        { heightCm: 165, weightKg: 52, unexpectedField: 123 } as never,
        db,
      ),
    (err: unknown) => err instanceof ProfileValidationError && /不支持的请求参数字段/.test(err.message),
  );
  await assert.rejects(
    () =>
      upsertBodyProfileAndPrivacy(
        userA.user.id,
        {
          heightCm: 164,
          weightKg: 52,
          skinTone: 'data:image/jpeg;base64,AAAA',
        },
        db,
      ),
    (err: unknown) => err instanceof ProfileValidationError && /原图/.test(err.message),
  );

  // Submitting presetAvatarId: null (auto mode) selects recommended avatar AND keeps presetAvatarLocked=false so subsequent measurement edits continue auto-updating!
  const autoAvatarSnap1 = await upsertBodyProfileAndPrivacy(
    userB.user.id,
    {
      heightCm: 155,
      weightKg: 44,
      presetAvatarId: null,
    },
    db,
  );
  assert.equal(autoAvatarSnap1.bodyProfile?.presetAvatarId, 'female-petite-s');
  assert.equal(autoAvatarSnap1.bodyProfile?.presetAvatarLocked, false);

  const autoAvatarSnap2 = await upsertBodyProfileAndPrivacy(
    userB.user.id,
    {
      heightCm: 180,
      weightKg: 82,
      presetAvatarId: null,
    },
    db,
  );
  assert.equal(autoAvatarSnap2.bodyProfile?.presetAvatarId, 'male-athletic-xl');
  assert.equal(autoAvatarSnap2.bodyProfile?.presetAvatarLocked, false);

  // Manually pinning an avatar sets presetAvatarLocked=true; passing null via PATCH restores auto-follow and recomputes on server!
  const lockedPatch = await updatePrivacySettings(
    userB.user.id,
    { privacyMode: 'L1_PRESET', presetAvatarId: 'female-tall-m' },
    db,
  );
  assert.equal(lockedPatch.presetAvatarLocked, true);
  assert.equal(lockedPatch.presetAvatarId, 'female-tall-m');

  const unlockedPatch = await updatePrivacySettings(
    userB.user.id,
    { privacyMode: 'L1_PRESET', presetAvatarId: null },
    db,
  );
  assert.equal(unlockedPatch.presetAvatarLocked, false);
  assert.equal(unlockedPatch.presetAvatarId, 'male-athletic-xl');

  // Persist complete BodyProfile + L2 privacy mode + aesthetic memory for User A.
  const savedSnap = await upsertBodyProfileAndPrivacy(
    userA.user.id,
    {
      heightCm: '163.66',
      weightKg: '52.4',
      chestCm: 84,
      waistCm: 65,
      hipCm: 93,
      shoulderCm: 38,
      bodyShape: '梨形（假胯宽/臀腿丰满）',
      skinTone: '冷白皮',
      privacyMode: 'L2_BLUR_FACE',
      styleMemory: {
        liked: ['高腰直筒', '高腰直筒', '纯棉透气'],
        avoid: ['落肩泡泡袖'],
      },
    },
    db,
  );

  assert.equal(savedSnap.privacyMode, 'L2_BLUR_FACE');
  assert.equal(savedSnap.bodyProfile?.heightCm, 163.7);
  assert.equal(savedSnap.bodyProfile?.presetAvatarId, 'female-pear-m');
  assert.deepEqual(savedSnap.bodyProfile?.styleMemory.liked, ['高腰直筒', '纯棉透气']);

  // Updating measurements without styleMemory preserves historical tags.
  const updatedSnap = await upsertBodyProfileAndPrivacy(
    userA.user.id,
    { heightCm: 164, weightKg: 51.5 },
    db,
  );
  assert.deepEqual(updatedSnap.bodyProfile?.styleMemory.liked, ['高腰直筒', '纯棉透气']);

  // Once BodyProfile exists, updatePrivacySettings persists presetAvatarId and returns presetPersisted=true.
  const postProfilePatch = await updatePrivacySettings(
    userA.user.id,
    { privacyMode: 'L1_PRESET', presetAvatarId: 'female-tall-m' },
    db,
  );
  assert.equal(postProfilePatch.presetPersisted, true);
  assert.equal(postProfilePatch.presetAvatarId, 'female-tall-m');

  // Add wardrobe item & verify cross-user isolation + 50-item cap.
  const jeans = await addWardrobeItem(
    userA.user.id,
    {
      name: '浅蓝高腰直筒牛仔裤',
      category: 'bottom',
      color: '浅蓝色',
      fitStyle: '高腰直筒',
      season: '四季',
    },
    db,
  );
  assert.ok(jeans.summaryText.includes('【下装】'));

  // IDOR attempt by User B must fail with 404 and leave User A's item intact.
  await assert.rejects(
    () => deleteWardrobeItem(userB.user.id, jeans.id, db),
    (err: unknown) => err instanceof ProfileValidationError && err.statusCode === 404,
  );
  await deleteWardrobeItem(userA.user.id, jeans.id, db);
  assert.equal((await getMemorySnapshot(userA.user.id, db)).wardrobeItems.length, 0);

  // Cap check: inserting MAX_WARDROBE_ITEMS_PER_USER succeeds, 51st is rejected with 400.
  for (let i = 0; i < MAX_WARDROBE_ITEMS_PER_USER; i++) {
    await addWardrobeItem(
      userB.user.id,
      {
        name: `常穿单品-${i + 1}`,
        category: 'top',
        color: '白色',
        fitStyle: '合身',
      },
      db,
    );
  }
  await assert.rejects(
    () =>
      addWardrobeItem(
        userB.user.id,
        { name: '超出上限的第51件', category: 'top', color: '黑色', fitStyle: '宽松' },
        db,
      ),
    (err: unknown) => err instanceof ProfileValidationError && err.statusCode === 400,
  );
});

test('CSRF same-origin & bounded JSON body guards fail closed against missing headers, spoofed X-Forwarded-Host, scheme mismatch, and oversized payloads', async () => {
  // 1. Valid same-origin JSON request passes.
  const validReq = new Request('http://localhost:3000/api/profile', {
    method: 'PUT',
    headers: {
      host: 'localhost:3000',
      origin: 'http://localhost:3000',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ heightCm: 165, weightKg: 52 }),
  });
  assert.equal(verifySameOriginMutation(validReq, { requireJsonContentType: true }), null);
  const parsedValid = await readBoundedJsonBody(validReq);
  assert.equal(parsedValid.ok, true);

  // 2. Missing Origin, Referer, and Sec-Fetch-Site must fail closed (403).
  const missingHeadersReq = new Request('http://localhost:3000/api/auth/destroy', {
    method: 'POST',
    headers: {
      host: 'localhost:3000',
      'content-type': 'application/json',
    },
  });
  assert.equal(
    verifySameOriginMutation(missingHeadersReq, { requireJsonContentType: true })?.status,
    403,
  );

  // 3. Spoofed X-Forwarded-Host must NOT allow a foreign Origin through.
  const spoofedForwardedReq = new Request('http://localhost:3000/api/auth/destroy', {
    method: 'POST',
    headers: {
      host: 'localhost:3000',
      'x-forwarded-host': 'evil.attacker.com',
      origin: 'https://evil.attacker.com',
      'content-type': 'application/json',
    },
  });
  assert.equal(
    verifySameOriginMutation(spoofedForwardedReq, { requireJsonContentType: true })?.status,
    403,
  );

  // 4. Cross-subdomain `Sec-Fetch-Site: same-site` and scheme mismatch (`https` origin vs `http` target) must return 403.
  const crossSubdomainReq = new Request('http://app.fitcheck.local/api/profile', {
    method: 'PATCH',
    headers: {
      host: 'app.fitcheck.local',
      origin: 'http:// untrusted.fitcheck.local'.replace(' ', ''),
      'sec-fetch-site': 'same-site',
      'content-type': 'application/json',
    },
  });
  assert.equal(
    verifySameOriginMutation(crossSubdomainReq, { requireJsonContentType: true })?.status,
    403,
  );

  const schemeMismatchReq = new Request('https://fitcheck.local/api/profile', {
    method: 'PATCH',
    headers: {
      host: 'fitcheck.local',
      origin: 'http://fitcheck.local',
      'content-type': 'application/json',
    },
  });
  assert.equal(
    verifySameOriginMutation(schemeMismatchReq, { requireJsonContentType: true })?.status,
    403,
  );

  // 5. Form-encoded POST (missing application/json) returns 415, and oversized body returns 413.
  const formPostReq = new Request('http://localhost:3000/api/auth/destroy', {
    method: 'POST',
    headers: {
      host: 'localhost:3000',
      origin: 'http://localhost:3000',
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: 'confirmText=DESTROY',
  });
  assert.equal(
    verifySameOriginMutation(formPostReq, { requireJsonContentType: true })?.status,
    415,
  );

  // Streaming chunked body without Content-Length header aborts mid-stream as soon as cumulative bytes exceed limit (413).
  let chunksPulled = 0;
  const chunkedStream = new ReadableStream<Uint8Array>({
    pull(controller) {
      chunksPulled++;
      if (chunksPulled > 10) {
        controller.close();
        return;
      }
      controller.enqueue(new Uint8Array(10 * 1024).fill(0x61)); // 10KB per chunk
    },
  });
  const streamReq = new Request('http://localhost:3000/api/profile', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: chunkedStream,
    // @ts-expect-error Node fetch duplex option for streaming Request body
    duplex: 'half',
  });
  const parsedStream = await readBoundedJsonBody(streamReq, 32 * 1024);
  assert.equal(parsedStream.ok, false);
  assert.ok(chunksPulled <= 5, `Expected stream to abort early, pulled ${chunksPulled} chunks`);
  if (!parsedStream.ok) {
    assert.equal(parsedStream.response.status, 413);
  }
});

test('One-click destroy atomically wipes User, Session, BodyProfile, WardrobeItem, GarmentAnalysis, and TryOnLook', async () => {
  const pass = ['Destroy', 'Loop', '2026'].join('#');
  const victim = await registerAccount(
    { username: '待销毁账号', email: 'destroy-me@fitcheck.local', password: pass },
    db,
  );
  const bystander = await registerAccount(
    { username: '旁观保留账号', email: 'keep-me@fitcheck.local', password: pass },
    db,
  );

  await upsertBodyProfileAndPrivacy(victim.user.id, { heightCm: 168, weightKg: 58 }, db);
  await addWardrobeItem(
    victim.user.id,
    { name: '黑色西装外套', category: 'outerwear', color: '黑色', fitStyle: '廓形' },
    db,
  );
  await db.garmentAnalysis.create({
    data: {
      userId: victim.user.id,
      imageSha256: 'a'.repeat(64),
      category: 'top',
      parsedSpecsJson: '{}',
      fitReportJson: '{}',
      wardrobeScore: 85,
    },
  });
  await db.tryOnLook.create({
    data: {
      userId: victim.user.id,
      title: '测试穿搭',
      slotsJson: '{}',
      localImageKey: `result:${victim.user.id}:1`,
    },
  });

  // Wrong confirmation phrase must be rejected with 400 and leave data intact.
  await assert.rejects(
    () => destroyUserAccountCompletely(victim.user.id, 'delete', db),
    (err: unknown) => err instanceof ProfileValidationError && err.statusCode === 400,
  );

  // Exact DESTROY phrase wipes every table row belonging to victim.
  const res = await destroyUserAccountCompletely(victim.user.id, 'DESTROY', db);
  assert.equal(res.destroyedUserId, victim.user.id);

  assert.equal(await db.user.count({ where: { id: victim.user.id } }), 0);
  assert.equal(await db.session.count({ where: { userId: victim.user.id } }), 0);
  assert.equal(await db.bodyProfile.count({ where: { userId: victim.user.id } }), 0);
  assert.equal(await db.wardrobeItem.count({ where: { userId: victim.user.id } }), 0);
  assert.equal(await db.garmentAnalysis.count({ where: { userId: victim.user.id } }), 0);
  assert.equal(await db.tryOnLook.count({ where: { userId: victim.user.id } }), 0);

  // Previous session token must immediately return 401 UNAUTHORIZED.
  const authCheck = await requireTokenUser(victim.sessionToken, db);
  assert.equal(authCheck.ok, false);
  if (!authCheck.ok) {
    assert.equal(authCheck.status, 401);
  }

  // Unrelated user account remains untouched.
  assert.equal(await db.user.count({ where: { id: bystander.user.id } }), 1);
});
