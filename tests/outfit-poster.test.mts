import assert from 'node:assert/strict';
import test from 'node:test';
import {
  POSTER_HEIGHT,
  POSTER_THEMES,
  POSTER_THEME_LIST,
  POSTER_WIDTH,
  calculatePosterTotalCents,
  formatPosterPrice,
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
