import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  POSTER_HEIGHT,
  POSTER_ITEM_NAME_MAX_LEN,
  POSTER_ITEM_PRICE_MAX_LEN,
  POSTER_LEFT_WIDTH,
  POSTER_MAX_ITEMS,
  POSTER_MODE,
  POSTER_RIGHT_WIDTH,
  POSTER_RIGHT_X,
  POSTER_TITLE_MAX_LEN,
  POSTER_WIDTH,
  buildPosterEditStorageKey,
  calculatePosterTotalCents,
  drawOutfitPoster,
  formatPosterPrice,
  formatPosterPriceOptional,
  getDefaultPosterItemName,
  getDefaultPosterItemPrice,
  getSplitLookbookSlots,
  isOpaqueGarmentFilename,
  normalizePosterEditState,
  resolvePosterItemCaption,
  sliceCodePoints,
  truncateText,
} from '../src/lib/outfit-poster.ts';

function createMockCanvasContext() {
  const fillRectCalls: Array<{ x: number; y: number; w: number; h: number; fillStyle: string }> = [];
  const fillTextCalls: Array<{ text: string; x: number; y: number; fillStyle: string }> = [];
  const drawImageCalls: Array<{ dx: number; dy: number; dw: number; dh: number }> = [];

  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    clearRect() {},
    fillRect(x: number, y: number, w: number, h: number) {
      fillRectCalls.push({ x, y, w, h, fillStyle: String(this.fillStyle) });
    },
    fillText(text: string, x: number, y: number) {
      fillTextCalls.push({ text, x, y, fillStyle: String(this.fillStyle) });
    },
    measureText(text: string) {
      return { width: Array.from(text).length * 10 };
    },
    drawImage(...args: number[]) {
      // Supports both 5-arg and 9-arg overloads
      if (args.length === 9) {
        drawImageCalls.push({ dx: args[5], dy: args[6], dw: args[7], dh: args[8] });
      } else if (args.length === 5) {
        drawImageCalls.push({ dx: args[1], dy: args[2], dw: args[3], dh: args[4] });
      }
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    fillRectCalls,
    fillTextCalls,
    drawImageCalls,
  };
}

// 1. Single mode & canvas dimensions
test('poster uses single split-lookbook mode on 1080x1350 with non-overlapping left/right columns', () => {
  assert.equal(POSTER_MODE, 'split-lookbook');
  assert.equal(POSTER_WIDTH, 1080);
  assert.equal(POSTER_HEIGHT, 1350);
  assert.equal(POSTER_LEFT_WIDTH, 675);
  assert.equal(POSTER_RIGHT_X, 675);
  assert.equal(POSTER_RIGHT_WIDTH, 405);
  assert.equal(POSTER_LEFT_WIDTH + POSTER_RIGHT_WIDTH, POSTER_WIDTH);
  assert.equal(POSTER_MAX_ITEMS, 5);
});

// 2. Adaptive 1..5 item layout inside right column bounds with zero overlap
test('getSplitLookbookSlots lays out 1..5 items inside right column with positive dims and no overlap', () => {
  assert.deepEqual(getSplitLookbookSlots(0), []);
  assert.deepEqual(getSplitLookbookSlots(-2), []);
  assert.equal(getSplitLookbookSlots(9).length, 5);

  for (let count = 1; count <= 5; count += 1) {
    const slots = getSplitLookbookSlots(count);
    assert.equal(slots.length, count);

    for (let i = 0; i < slots.length; i += 1) {
      const s = slots[i];
      assert.equal(s.index, i);
      assert.ok(s.imgW > 0 && s.imgH > 0, `count=${count} i=${i} image dims must be positive`);
      assert.ok(s.captionW > 0 && s.captionHeight > 0, `count=${count} i=${i} caption dims must be positive`);
      assert.ok(s.imgX >= POSTER_RIGHT_X, `count=${count} i=${i} imgX must stay in right panel`);
      assert.ok(s.imgX + s.imgW <= POSTER_WIDTH, `count=${count} i=${i} img right edge overflow`);
      assert.ok(s.captionX >= POSTER_RIGHT_X && s.captionX + s.captionW <= POSTER_WIDTH);
      assert.ok(s.imgY >= 148 && s.captionTop + s.captionHeight <= 1314);
      // Image box strictly above caption box
      assert.ok(s.imgY + s.imgH < s.captionTop);
      // Caption stays inside slot height
      assert.ok(s.captionTop + s.captionHeight <= s.slotTop + s.slotHeight + 0.01);

      if (i > 0) {
        const prev = slots[i - 1];
        assert.ok(
          prev.slotTop + prev.slotHeight < s.slotTop,
          `count=${count} slot ${i - 1} overlaps slot ${i}`,
        );
      }
    }
  }
});

// 3. Default name & price formatting + opaque filename fallback
test('default garment name preserves real names and replaces opaque filenames with slotLabel', () => {
  assert.equal(isOpaqueGarmentFilename('75de9a661292241a'), true);
  assert.equal(isOpaqueGarmentFilename('download'), true);
  assert.equal(isOpaqueGarmentFilename('IMG_20261230_1234'), true);
  assert.equal(isOpaqueGarmentFilename('12345678'), true);
  assert.equal(isOpaqueGarmentFilename('抽绳马夹无袖背心'), false);

  assert.equal(
    getDefaultPosterItemName({ slotLabel: '上装', name: '75de9a661292241a', priceYuan: 199, imageUrl: null }),
    '上装',
  );
  assert.equal(
    getDefaultPosterItemName({ slotLabel: '外套', name: '米白羊羔毛外套', priceYuan: null, imageUrl: null }),
    '米白羊羔毛外套',
  );
  assert.equal(
    getDefaultPosterItemPrice({ slotLabel: '上装', name: '针织衫', priceYuan: 199, imageUrl: null }),
    '¥ 199',
  );
});

// 4. Editable title, item name, and price + blank hiding + drawOutfitPoster integration
test('resolvePosterItemCaption and drawOutfitPoster render split panels, edited captions, and hide blank lines', () => {
  const personImg = { width: 800, height: 1200 } as unknown as HTMLImageElement;
  const garmentImg = { width: 500, height: 500 } as unknown as HTMLImageElement;

  const items = [
    { slotLabel: '上装', name: '原名上衣', priceYuan: 199, imageUrl: null, image: garmentImg },
    { slotLabel: '下装', name: '原名长裙', priceYuan: 259.5, imageUrl: null, image: garmentImg },
  ];

  // Override item 0 name+price; hide item 1 price by setting empty string
  const edits = {
    title: 'muhan',
    items: {
      '0': { name: '抽绳马夹背心', price: '¥ 168' },
      '1': { name: '碎花长裙', price: '' },
    },
  };

  assert.deepEqual(resolvePosterItemCaption(items[0], 0, edits), {
    name: '抽绳马夹背心',
    price: '¥ 168',
  });
  assert.deepEqual(resolvePosterItemCaption(items[1], 1, edits), {
    name: '碎花长裙',
    price: '',
  });

  const { ctx, fillRectCalls, fillTextCalls, drawImageCalls } = createMockCanvasContext();
  drawOutfitPoster({
    ctx,
    width: POSTER_WIDTH,
    height: POSTER_HEIGHT,
    title: 'LOOK 01',
    personImage: personImg,
    items,
    edits,
  });

  // Right column filled pure white starting at x=675
  assert.ok(
    fillRectCalls.some(
      (r) => r.x === POSTER_RIGHT_X && r.y === 0 && r.w === POSTER_RIGHT_WIDTH && r.h === POSTER_HEIGHT && r.fillStyle === '#ffffff',
    ),
    'right panel must fill pure #ffffff',
  );

  // Person photo drawn full-bleed into left column
  assert.ok(
    drawImageCalls.some((d) => d.dx === 0 && d.dy === 0 && d.dw === POSTER_LEFT_WIDTH && d.dh === POSTER_HEIGHT),
    'person image must fill left column',
  );

  // All garment images drawn strictly in right column
  const rightDrawCalls = drawImageCalls.filter((d) => d.dx >= POSTER_RIGHT_X);
  assert.equal(rightDrawCalls.length, 2);

  const renderedTexts = fillTextCalls.map((t) => t.text);
  assert.ok(renderedTexts.includes('muhan'));
  assert.ok(renderedTexts.includes('抽绳马夹背心'));
  assert.ok(renderedTexts.includes('¥ 168'));
  assert.ok(renderedTexts.includes('碎花长裙'));
  // Empty price override hides the default price line
  assert.ok(!renderedTexts.includes('¥ 259.5'));
  assert.ok(!renderedTexts.includes('LOOK 01'));
});

// 5. Zero cutout dependency in poster module and modal
test('poster module and modal do not import or invoke cutout helpers', () => {
  const libSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'lib', 'outfit-poster.ts'), 'utf8');
  const modalSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'OutfitPosterModal.tsx'), 'utf8');

  for (const forbidden of ['poster-cutout', 'cutoutPersonLocally', 'createDieCutStickerCanvas', 'editorial-pink', 'sky-scrapbook', 'kraft-lookbook']) {
    assert.equal(libSrc.includes(forbidden), false, `outfit-poster.ts must not reference ${forbidden}`);
    assert.equal(modalSrc.includes(forbidden), false, `OutfitPosterModal.tsx must not reference ${forbidden}`);
  }
});

// 6. Boundary cases: 0 items, null person image, >5 items truncated cleanly
test('drawOutfitPoster handles 0 items, null person image, and >5 items without throwing', () => {
  const emptyMock = createMockCanvasContext();
  assert.doesNotThrow(() =>
    drawOutfitPoster({
      ctx: emptyMock.ctx,
      width: POSTER_WIDTH,
      height: POSTER_HEIGHT,
      title: 'LOOK 01',
      personImage: null,
      items: [],
    }),
  );
  const emptyTexts = emptyMock.fillTextCalls.map((t) => t.text);
  assert.ok(emptyTexts.includes('暂无试穿人物图'));
  assert.ok(emptyTexts.includes('请先添加穿搭单品'));

  const manyItems = Array.from({ length: 7 }, (_, i) => ({
    slotLabel: `槽位${i + 1}`,
    name: `单品${i + 1}`,
    priceYuan: 100 + i,
    imageUrl: null,
    image: null,
  }));
  const manyMock = createMockCanvasContext();
  assert.doesNotThrow(() =>
    drawOutfitPoster({
      ctx: manyMock.ctx,
      width: POSTER_WIDTH,
      height: POSTER_HEIGHT,
      title: '',
      personImage: null,
      items: manyItems,
    }),
  );
  const manyTexts = manyMock.fillTextCalls.map((t) => t.text);
  assert.ok(manyTexts.includes('单品5'));
  assert.ok(!manyTexts.includes('单品6'));
  assert.ok(!manyTexts.includes('单品7'));
});

// 7. Code-point safe truncation for long text & Emoji
test('sliceCodePoints, truncateText, and normalizePosterEditState clamp without splitting Emoji surrogates', () => {
  const fakeCtx = {
    measureText(str: string) {
      return { width: Array.from(str).length * 10 };
    },
  } as unknown as CanvasRenderingContext2D;

  const truncated = truncateText(fakeCtx, '法式连衣裙👗✨🎀', 70);
  assert.equal(truncated, '法式连衣裙👗…');
  assert.ok(!/[\uD800-\uDBFF]$/.test(truncated.slice(0, -1)));

  const longEmojiTitle = '👗'.repeat(POSTER_TITLE_MAX_LEN + 10);
  const longEmojiName = '✨'.repeat(POSTER_ITEM_NAME_MAX_LEN + 10);
  const longEmojiPrice = '¥'.repeat(POSTER_ITEM_PRICE_MAX_LEN + 10);

  assert.equal(Array.from(sliceCodePoints(longEmojiTitle, POSTER_TITLE_MAX_LEN)).length, POSTER_TITLE_MAX_LEN);
  const normalized = normalizePosterEditState({
    title: longEmojiTitle,
    items: {
      '0': { name: longEmojiName, price: longEmojiPrice },
    },
  });
  assert.ok(normalized);
  assert.equal(Array.from(normalized.title ?? '').length, POSTER_TITLE_MAX_LEN);
  assert.equal(Array.from(normalized.items['0']?.name ?? '').length, POSTER_ITEM_NAME_MAX_LEN);
  assert.equal(Array.from(normalized.items['0']?.price ?? '').length, POSTER_ITEM_PRICE_MAX_LEN);
});

// 8. Price formatting & edge values
test('formatPosterPriceOptional and calculatePosterTotalCents handle cent precision and invalid prices', () => {
  assert.equal(formatPosterPrice(19.99), '¥ 19.99');
  assert.equal(formatPosterPrice(99.95), '¥ 99.95');
  assert.equal(formatPosterPrice(120), '¥ 120');
  assert.equal(formatPosterPrice(45.5), '¥ 45.5');
  assert.equal(formatPosterPrice(0), '待填价格');
  assert.equal(formatPosterPrice(-10), '待填价格');
  assert.equal(formatPosterPrice(null), '待填价格');

  assert.equal(formatPosterPriceOptional(19.99), '¥ 19.99');
  assert.equal(formatPosterPriceOptional(99.95), '¥ 99.95');
  assert.equal(formatPosterPriceOptional(120), '¥ 120');
  assert.equal(formatPosterPriceOptional(45.5), '¥ 45.5');
  assert.equal(formatPosterPriceOptional(0), '');
  assert.equal(formatPosterPriceOptional(-10), '');
  assert.equal(formatPosterPriceOptional(null), '');
  assert.equal(formatPosterPriceOptional(undefined), '');
  assert.equal(formatPosterPriceOptional(Number.NaN), '');

  const totalCents = calculatePosterTotalCents([
    { slotLabel: '上装', name: '白衬衫', priceYuan: 19.99, imageUrl: null },
    { slotLabel: '下装', name: '阔腿裤', priceYuan: 99.95, imageUrl: null },
    { slotLabel: '配饰', name: '耳钉', priceYuan: null, imageUrl: null },
    { slotLabel: '鞋子', name: '乐福鞋', priceYuan: 0, imageUrl: null },
  ]);
  assert.equal(totalCents, 11994);
  assert.equal(calculatePosterTotalCents([]), 0);
});

// 9. Corrupted JSON / invalid fields normalization
test('normalizePosterEditState rejects invalid structures, out-of-range keys, and prototype pollution', () => {
  assert.equal(normalizePosterEditState(null), null);
  assert.equal(normalizePosterEditState('bad'), null);
  assert.equal(normalizePosterEditState([]), null);

  const dirty = JSON.parse(
    '{"title":123,"items":{"0":{"name":"毛衣","price":99},"4":{"price":"¥ 88"},"99":{"name":"越界"},"__proto__":{"name":"hack"},"1":"bad"}}',
  );
  const parsed = normalizePosterEditState(dirty);
  assert.deepEqual(parsed, {
    items: {
      '0': { name: '毛衣' },
      '4': { price: '¥ 88' },
    },
  });
  assert.equal(Object.prototype.hasOwnProperty.call(parsed?.items ?? {}, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed?.items ?? {}, '99'), false);
});

// 10. Multi-user & outfit storage key isolation
test('buildPosterEditStorageKey isolates edits by userId and outfitKey', () => {
  const k1 = buildPosterEditStorageKey('user-a', 'top:1|bottom:2');
  const k2 = buildPosterEditStorageKey('user-a', 'top:1|bottom:3');
  const k3 = buildPosterEditStorageKey('user-b', 'top:1|bottom:2');

  assert.ok(k1.startsWith('fitcheck:user-a:poster-edits:split-lookbook:'));
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);
  assert.notEqual(k2, k3);
  assert.equal(buildPosterEditStorageKey('', ''), 'fitcheck:anon:poster-edits:split-lookbook:empty');
});

// 11. Retain navbar brand PNG check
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
