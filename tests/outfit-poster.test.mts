import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HERO_FACE_SAFE_ZONE,
  POSTER_HEIGHT,
  POSTER_THEMES,
  POSTER_THEME_LIST,
  POSTER_WIDTH,
  buildPosterLayoutStorageKey,
  calculatePosterTotalCents,
  clampPosterOffset,
  formatPosterPrice,
  getDefaultPosterBoxes,
  getRotatedBoundingBox,
  normalizePosterLayoutState,
  resolvePosterZOrder,
  truncateText,
} from '../src/lib/outfit-poster.ts';

test('poster canvas dimensions stay 1080x1350 (4:5) safe for iOS Safari', () => {
  assert.equal(POSTER_WIDTH, 1080);
  assert.equal(POSTER_HEIGHT, 1350);
  assert.equal(POSTER_THEME_LIST.length, 3);
  assert.deepEqual(
    POSTER_THEME_LIST.map((t) => t.id),
    ['burgundy', 'dusty-blue', 'soft-purple'],
  );
  for (const theme of Object.values(POSTER_THEMES)) {
    assert.equal(theme.labelBg, '#1f1d1d');
    assert.equal(theme.labelText, '#ffffff');
  }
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

test('default Polaroid placements keep hero upper-third face safe zone unobstructed for 1..5 items', () => {
  const safeZone = {
    minX: HERO_FACE_SAFE_ZONE.x,
    minY: HERO_FACE_SAFE_ZONE.y,
    maxX: HERO_FACE_SAFE_ZONE.x + HERO_FACE_SAFE_ZONE.w,
    maxY: HERO_FACE_SAFE_ZONE.y + HERO_FACE_SAFE_ZONE.h,
  };

  for (let count = 1; count <= 5; count += 1) {
    const boxes = getDefaultPosterBoxes(count);
    for (const box of boxes) {
      if (box.id === 'person') continue;
      const rotated = getRotatedBoundingBox(box);
      assert.equal(
        rectsOverlap(rotated, safeZone),
        false,
        `count=${count} element=${box.id} overlaps face safe zone: ${JSON.stringify(rotated)} vs ${JSON.stringify(safeZone)}`,
      );
    }
  }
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

test('poster layout storage keys isolate by userId and outfitKey and normalize corrupted JSON safely', () => {
  const k1 = buildPosterLayoutStorageKey('user-a', 'top:1|bottom:2');
  const k2 = buildPosterLayoutStorageKey('user-a', 'top:1|bottom:3');
  const k3 = buildPosterLayoutStorageKey('user-b', 'top:1|bottom:2');

  assert.ok(k1.startsWith('fitcheck:user-a:'));
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);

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

test('person stage stays at bottom default layer and supports bounded drag offsets with persistence normalization', () => {
  for (let count = 0; count <= 5; count += 1) {
    const boxes = getDefaultPosterBoxes(count);
    assert.equal(boxes[0]?.id, 'person');
    assert.equal(boxes[0]?.kind, 'person');
  }

  const personBox = getDefaultPosterBoxes(2)[0];
  assert.ok(personBox);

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
