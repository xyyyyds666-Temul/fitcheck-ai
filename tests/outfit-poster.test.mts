import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  HERO_FACE_SAFE_ZONE,
  POSTER_HEIGHT,
  POSTER_THEMES,
  POSTER_THEME_LIST,
  POSTER_WIDTH,
  type PosterThemeId,
  buildPosterLayoutStorageKey,
  calculatePosterTotalCents,
  clampPosterOffset,
  computePaddingCompensatedStickerRect,
  enforceBottomLayer,
  formatPosterPrice,
  getDefaultPosterBoxes,
  getDefaultPosterElementText,
  getLockedBottomElementId,
  getRotatedBoundingBox,
  isOpaqueGarmentFilename,
  normalizePosterLayoutState,
  resolvePosterZOrder,
  truncateText,
} from '../src/lib/outfit-poster.ts';

test('poster canvas dimensions stay 1080x1350 (4:5) with 3 editorial templates', () => {
  assert.equal(POSTER_WIDTH, 1080);
  assert.equal(POSTER_HEIGHT, 1350);
  assert.equal(POSTER_THEME_LIST.length, 3);
  assert.deepEqual(
    POSTER_THEME_LIST.map((t) => t.id),
    ['editorial-pink', 'sky-scrapbook', 'kraft-lookbook'],
  );
  assert.equal(POSTER_THEMES['editorial-pink'].label, '粉樱杂志');
  assert.equal(POSTER_THEMES['sky-scrapbook'].label, '天空手账');
  assert.equal(POSTER_THEMES['kraft-lookbook'].label, '牛皮纸图鉴');
});

test('formatPosterPrice preserves cent precision without rounding 19.99 to 20.0', () => {
  assert.equal(formatPosterPrice(19.99), '¥ 19.99');
  assert.equal(formatPosterPrice(99.95), '¥ 99.95');
  assert.equal(formatPosterPrice(120), '¥ 120');
  assert.equal(formatPosterPrice(45.5), '¥ 45.5');
  assert.equal(formatPosterPrice(0), '待填价格');
  assert.equal(formatPosterPrice(-10), '待填价格');
  assert.equal(formatPosterPrice(null), '待填价格');
  assert.equal(formatPosterPrice(undefined), '待填价格');
});

test('calculatePosterTotalCents sums accurately in integer cents across valid items', () => {
  const totalCents = calculatePosterTotalCents([
    { slotLabel: '上装', name: '白衬衫', priceYuan: 19.99, imageUrl: null },
    { slotLabel: '下装', name: '阔腿裤', priceYuan: 99.95, imageUrl: null },
    { slotLabel: '配饰', name: '耳钉', priceYuan: null, imageUrl: null },
    { slotLabel: '鞋子', name: '乐福鞋', priceYuan: 0, imageUrl: null },
  ]);
  assert.equal(totalCents, 11994);
  assert.equal(formatPosterPrice(totalCents / 100), '¥ 119.94');
  assert.equal(calculatePosterTotalCents([]), 0);
});

test('truncateText slices by code points so emoji are never split into broken surrogates', () => {
  const fakeCtx = {
    measureText(str: string) {
      return { width: Array.from(str).length * 10 };
    },
  } as unknown as CanvasRenderingContext2D;

  const result = truncateText(fakeCtx, '法式连衣裙👗✨🎀', 70);
  assert.equal(result, '法式连衣裙👗…');
  assert.ok(!/[\uD800-\uDBFF]$/.test(result.slice(0, -1)));
  assert.equal(truncateText(fakeCtx, '短名', 100), '短名');
});

function rectsOverlap(
  a: { minX: number; minY: number; maxX: number; maxY: number },
  b: { minX: number; minY: number; maxX: number; maxY: number },
): boolean {
  return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
}

test('editorial-pink keeps hero-frame face safe zone unobstructed for 1..5 items', () => {
  const safeZone = {
    minX: HERO_FACE_SAFE_ZONE.x,
    minY: HERO_FACE_SAFE_ZONE.y,
    maxX: HERO_FACE_SAFE_ZONE.x + HERO_FACE_SAFE_ZONE.w,
    maxY: HERO_FACE_SAFE_ZONE.y + HERO_FACE_SAFE_ZONE.h,
  };

  for (let count = 1; count <= 5; count += 1) {
    const boxes = getDefaultPosterBoxes(count, undefined, 'editorial-pink');
    for (const box of boxes) {
      if (box.id === 'hero-frame') continue;
      const rotated = getRotatedBoundingBox(box);
      assert.equal(
        rectsOverlap(rotated, safeZone),
        false,
        `count=${count} element=${box.id} overlaps face safe zone: ${JSON.stringify(rotated)} vs ${JSON.stringify(safeZone)}`,
      );
    }
  }
});

test('all 3 templates generate valid non-empty draggable boxes for itemsCount 1..5 and enforce bottom-layer invariants', () => {
  const templates: PosterThemeId[] = ['editorial-pink', 'sky-scrapbook', 'kraft-lookbook'];

  for (const templateId of templates) {
    const expectedBottomId = getLockedBottomElementId(templateId);
    for (let count = 1; count <= 5; count += 1) {
      const boxes = getDefaultPosterBoxes(count, ['衬衫', '牛仔裤', '风衣', '乐福鞋', '腋下包'], templateId);
      assert.ok(boxes.length > count, `template=${templateId} count=${count} should have base + items`);
      assert.equal(
        boxes[0]?.id,
        expectedBottomId,
        `template=${templateId} count=${count} must lock ${expectedBottomId} at bottom layer`,
      );

      for (const box of boxes) {
        assert.ok(box.w > 0 && box.h > 0, `box ${box.id} in ${templateId} must have positive dims`);
        assert.ok(Number.isFinite(box.x) && Number.isFinite(box.y));
        assert.ok(Number.isFinite(box.angle));
      }

      const garmentIds = boxes.filter((b) => b.kind === 'garment').map((b) => b.id);
      assert.equal(garmentIds.length, count, `template=${templateId} should have ${count} garments`);

      if (templateId === 'sky-scrapbook') {
        const calloutIds = boxes.filter((b) => b.kind === 'callout').map((b) => b.id);
        assert.equal(calloutIds.length, count, 'sky-scrapbook must include matching callouts');
        assert.ok(boxes.some((b) => b.id === 'total'));
      }

      if (templateId === 'kraft-lookbook') {
        assert.ok(boxes.some((b) => b.id === 'header-tape'));
        assert.ok(boxes.some((b) => b.id === 'footer-signature'));
      }

      if (templateId === 'editorial-pink') {
        assert.ok(boxes.some((b) => b.id === 'hero-frame'));
        assert.ok(boxes.some((b) => b.id === 'person'));
        assert.ok(boxes.some((b) => b.id === 'caption-top'));
        assert.ok(boxes.some((b) => b.id === 'caption-bottom'));
      }
    }
  }
});

test('enforceBottomLayer keeps hero-frame/person pinned beneath foreground items', () => {
  assert.deepEqual(
    enforceBottomLayer(['garment-0', 'person', 'hero-frame', 'caption-top'], 'hero-frame'),
    ['hero-frame', 'garment-0', 'person', 'caption-top'],
  );
  assert.deepEqual(
    enforceBottomLayer(['garment-0', 'callout-0', 'person', 'total'], 'person'),
    ['person', 'garment-0', 'callout-0', 'total'],
  );
});

test('clampPosterOffset keeps dragged elements inside visible canvas bounds and resolvePosterZOrder puts brought-to-front last', () => {
  const box = { x: 100, y: 500, w: 280, h: 320 };
  const farLeft = clampPosterOffset(box, { dx: -5000, dy: -5000 });
  assert.ok(box.x + farLeft.dx >= -box.w + 64);
  assert.ok(box.y + farLeft.dy >= 80 - box.h + 64);

  const farRight = clampPosterOffset(box, { dx: 5000, dy: 5000 });
  assert.ok(box.x + farRight.dx <= POSTER_WIDTH - 64);
  assert.ok(box.y + farRight.dy <= POSTER_HEIGHT - 64);

  const nanSafe = clampPosterOffset(box, { dx: Number.NaN, dy: Number.POSITIVE_INFINITY });
  assert.deepEqual(nanSafe, { dx: 0, dy: 0 });

  const order = resolvePosterZOrder(
    ['person', 'garment-0', 'note-0', 'total'],
    ['unknown-id', 'note-0', 'person', 'note-0'],
  );
  assert.deepEqual(order, ['note-0', 'person', 'garment-0', 'total']);
});

test('poster layout storage keys isolate by userId, outfitKey, and templateId and normalize corrupted JSON safely', () => {
  const k1 = buildPosterLayoutStorageKey('user-a', 'top:1|bottom:2', 'editorial-pink');
  const k2 = buildPosterLayoutStorageKey('user-a', 'top:1|bottom:3', 'editorial-pink');
  const k3 = buildPosterLayoutStorageKey('user-b', 'top:1|bottom:2', 'editorial-pink');
  const k4 = buildPosterLayoutStorageKey('user-a', 'top:1|bottom:2', 'sky-scrapbook');
  const k5 = buildPosterLayoutStorageKey('user-a', 'top:1|bottom:2', 'kraft-lookbook');

  assert.ok(k1.startsWith('fitcheck:user-a:'));
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);
  assert.notEqual(k1, k4);
  assert.notEqual(k1, k5);
  assert.notEqual(k4, k5);

  // Backwards-compatible 2-arg call defaults templateId safely
  const kDefault = buildPosterLayoutStorageKey('user-a', 'top:1|bottom:2');
  assert.ok(kDefault.includes(':default:'));

  assert.equal(normalizePosterLayoutState(null), null);
  assert.equal(normalizePosterLayoutState('bad'), null);

  const parsed = normalizePosterLayoutState({
    offsets: {
      'garment-0': { dx: 24.5, dy: -12 },
      broken: { dx: 'nope', dy: 10 },
      nanItem: { dx: Number.NaN, dy: 10 },
    },
    zOrder: ['person', 123, '', 'garment-0'],
    locked: true,
  });
  assert.deepEqual(parsed, {
    offsets: {
      'garment-0': { dx: 24.5, dy: -12 },
    },
    zOrder: ['person', 'garment-0'],
    locked: true,
  });
});

test('person/hero base elements support bounded drag offsets and persistence normalization', () => {
  const personBox = getDefaultPosterBoxes(2, undefined, 'sky-scrapbook')[0];
  assert.ok(personBox);
  assert.equal(personBox.id, 'person');

  const farTopLeft = clampPosterOffset(personBox, { dx: -5000, dy: -5000 });
  assert.ok(personBox.x + farTopLeft.dx >= -personBox.w + 64);
  assert.ok(personBox.y + farTopLeft.dy >= 80 - personBox.h + 64);

  const farBottomRight = clampPosterOffset(personBox, { dx: 5000, dy: 5000 });
  assert.ok(personBox.x + farBottomRight.dx <= POSTER_WIDTH - 64);
  assert.ok(personBox.y + farBottomRight.dy <= POSTER_HEIGHT - 64);

  const invalid = clampPosterOffset(personBox, { dx: Number.NaN, dy: Number.NEGATIVE_INFINITY });
  assert.deepEqual(invalid, { dx: 0, dy: 0 });

  const restored = normalizePosterLayoutState({
    offsets: { person: { dx: -48, dy: 36.5 } },
    zOrder: ['person', 'garment-0', 'total'],
    locked: false,
  });
  assert.deepEqual(restored, {
    offsets: { person: { dx: -48, dy: 36.5 } },
    zOrder: ['person', 'garment-0', 'total'],
    locked: false,
  });
});

test('isOpaqueGarmentFilename detects hash/default upload names and preserves real titles', () => {
  assert.equal(isOpaqueGarmentFilename('75de9a661292241a'), true);
  assert.equal(isOpaqueGarmentFilename('download'), true);
  assert.equal(isOpaqueGarmentFilename('IMG_20261230_1234'), true);
  assert.equal(isOpaqueGarmentFilename('12345678'), true);
  assert.equal(isOpaqueGarmentFilename('羊绒大衣'), false);
  assert.equal(isOpaqueGarmentFilename('白色衬衫'), false);
  assert.equal(isOpaqueGarmentFilename('黑色连帽外套'), false);
});

test('getDefaultPosterElementText surfaces price automatically when present and hides hash filenames when absent', () => {
  const sampleItems = [
    { slotLabel: '上装', name: '75de9a661292241a', priceYuan: 199, imageUrl: null },
    { slotLabel: '下装', name: '75de9a6612922499', priceYuan: null, imageUrl: null },
    { slotLabel: '外套', name: '米白羊羔毛外套', priceYuan: null, imageUrl: null },
  ];

  // kraft-lookbook garment labels
  assert.equal(getDefaultPosterElementText('garment-0', 'kraft-lookbook', sampleItems), '1. ¥199');
  assert.equal(getDefaultPosterElementText('garment-1', 'kraft-lookbook', sampleItems), '2. 下装');
  assert.equal(getDefaultPosterElementText('garment-2', 'kraft-lookbook', sampleItems), '3. 米白羊羔毛外套');

  // sky-scrapbook callouts
  assert.equal(getDefaultPosterElementText('callout-0', 'sky-scrapbook', sampleItems), '上装\n¥199');
  assert.equal(getDefaultPosterElementText('callout-1', 'sky-scrapbook', sampleItems), '下装');
  assert.equal(getDefaultPosterElementText('callout-2', 'sky-scrapbook', sampleItems), '米白羊羔毛外套');
  assert.equal(getDefaultPosterElementText('total', 'sky-scrapbook', sampleItems), 'TOTAL ¥199');

  // editorial-pink optional price tag
  assert.equal(getDefaultPosterElementText('garment-0', 'editorial-pink', sampleItems), '¥199');
  assert.equal(getDefaultPosterElementText('garment-1', 'editorial-pink', sampleItems), '');
});

test('normalizePosterLayoutState persists and clamps textOverrides while remaining backward compatible', () => {
  const longStr = 'A'.repeat(120);
  const parsed = normalizePosterLayoutState({
    offsets: { 'garment-0': { dx: 12, dy: -8 } },
    zOrder: ['person', 'garment-0'],
    locked: true,
    textOverrides: {
      'garment-0': '¥299 限量版',
      'garment-1': '',
      'garment-2': longStr,
      badNumber: 42,
    },
  });

  assert.deepEqual(parsed, {
    offsets: { 'garment-0': { dx: 12, dy: -8 } },
    zOrder: ['person', 'garment-0'],
    locked: true,
    textOverrides: {
      'garment-0': '¥299 限量版',
      'garment-1': '',
      'garment-2': 'A'.repeat(60),
    },
  });
});

test('kraft-lookbook person box spans the enlarged tall left editorial frame and stays bottom-locked', () => {
  const boxes = getDefaultPosterBoxes(2, ['外套', '浅蓝色公主裙'], 'kraft-lookbook');
  const person = boxes[0];
  assert.ok(person);
  assert.equal(person.id, 'person');
  assert.ok(person.x >= 50 && person.x + person.w <= 560, `x range invalid: ${person.x}..${person.x + person.w}`);
  assert.ok(person.y <= 20, `person.y should reach near top border: ${person.y}`);
  assert.ok(person.w >= 460, `person.w should be enlarged: ${person.w}`);
  assert.ok(person.h >= 960, `person.h should be tall: ${person.h}`);
  assert.ok(person.y + person.h <= 1010, `person bottom should align near scalloped lace: ${person.y + person.h}`);
});

test('computePaddingCompensatedStickerRect scales visible cutout without shrinking from shadow padding', () => {
  // Inner cutout is 400x800, padded sticker has 70px transparent shadow margin on each side (540x940)
  const rect = computePaddingCompensatedStickerRect(
    { w: 400, h: 800 },
    { w: 540, h: 940 },
    484,
    980,
    true,
  );
  assert.ok(rect);
  // scale = min(484/400, 980/800) = 1.21 -> visible cutout fills full 484px width (not shrunk to 484 * 400/540 = 358px)
  assert.ok(Math.abs(rect.visW - 484) < 0.01);
  assert.ok(Math.abs(rect.visH - 968) < 0.01);
  assert.ok(rect.w > rect.visW && rect.h > rect.visH);
  // Bottom-aligned visible edge lands at +boxH/2 = 490
  const padY = (940 - 800) / 2;
  const scale = rect.visW / 400;
  assert.ok(Math.abs(rect.y + padY * scale + rect.visH - 490) < 0.01);

  assert.equal(computePaddingCompensatedStickerRect({ w: 0, h: 800 }, { w: 540, h: 940 }, 484, 980), null);
  assert.equal(computePaddingCompensatedStickerRect({ w: 400, h: 800 }, { w: -1, h: 940 }, 484, 980), null);
});

test('public/images/fitcheck-lace-title.png exists and is a valid non-empty PNG', () => {
  const filePath = path.join(process.cwd(), 'public', 'images', 'fitcheck-lace-title.png');
  assert.ok(fs.existsSync(filePath), 'lace title image asset must exist');
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.byteLength > 1024, 'lace title image must be non-empty');
  assert.equal(buf[0], 0x89);
  assert.equal(buf[1], 0x50);
  assert.equal(buf[2], 0x4e);
  assert.equal(buf[3], 0x47);
});
