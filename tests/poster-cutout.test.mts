import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cleanCutoutAlphaMask,
  computeAlphaMaskFromConfidence,
  computeBorderFloodFillAlpha,
  computeGarmentCutoutAlpha,
  findOpaqueBounds,
  isBenignTfliteInfoLog,
} from '../src/lib/poster-cutout.ts';

test('computeAlphaMaskFromConfidence keeps opaque center, clears background, and feathers transition', () => {
  const w = 20;
  const h = 20;
  const probs = new Float32Array(w * h);

  // Fill center block with high confidence (person), ring with mid confidence, outer with 0
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const inCore = x >= 6 && x <= 13 && y >= 6 && y <= 13;
      const inEdge = x >= 5 && x <= 14 && y >= 5 && y <= 14 && !inCore;
      probs[idx] = inCore ? 0.96 : inEdge ? 0.5 : 0.02;
    }
  }

  const alpha = computeAlphaMaskFromConfidence(probs, w, h);
  assert.equal(alpha.length, w * h);
  // Center is fully opaque
  assert.equal(alpha[10 * w + 10], 255);
  // Corner background is fully transparent
  assert.equal(alpha[0], 0);
  assert.equal(alpha[w - 1], 0);
  // Mid-probability transition pixel is smoothly feathered (between 0 and 255)
  const edgeAlpha = alpha[5 * w + 10];
  assert.ok(edgeAlpha > 0 && edgeAlpha < 255, `Expected feathered edge alpha, got ${edgeAlpha}`);
});

test('computeAlphaMaskFromConfidence auto-inverts when corners have higher confidence than center', () => {
  const w = 20;
  const h = 20;
  const probs = new Float32Array(w * h);

  // Inverted mask: background corners near 1.0, center person near 0.0
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inCenter = x >= 6 && x <= 13 && y >= 6 && y <= 13;
      probs[y * w + x] = inCenter ? 0.05 : 0.95;
    }
  }

  const alpha = computeAlphaMaskFromConfidence(probs, w, h);
  assert.equal(alpha[10 * w + 10], 255);
  assert.equal(alpha[0], 0);
  assert.equal(alpha[(h - 1) * w + (w - 1)], 0);
});

test('findOpaqueBounds returns exact tight bounding box and null when empty or invalid', () => {
  const w = 10;
  const h = 8;
  const alpha = new Uint8ClampedArray(w * h);

  // Below threshold should be ignored
  alpha[0] = 20;
  // Opaque region: x in [2..6], y in [1..5]
  for (let y = 1; y <= 5; y++) {
    for (let x = 2; x <= 6; x++) {
      alpha[y * w + x] = 200;
    }
  }

  assert.deepEqual(findOpaqueBounds(alpha, w, h, 24), { x: 2, y: 1, w: 5, h: 5 });

  // Fully transparent returns null
  assert.equal(findOpaqueBounds(new Uint8ClampedArray(w * h), w, h), null);
  // Invalid dimensions / length mismatch return null
  assert.equal(findOpaqueBounds(alpha, 0, h), null);
  assert.equal(findOpaqueBounds(alpha, w, -1), null);
  assert.equal(findOpaqueBounds(new Uint8ClampedArray(5), w, h), null);
});

test('computeBorderFloodFillAlpha removes solid studio background and protects enclosed matching garment interior', () => {
  const w = 20;
  const h = 20;
  const rgba = new Uint8ClampedArray(w * h * 4);

  // White studio background
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 248;
    rgba[i * 4 + 1] = 248;
    rgba[i * 4 + 2] = 248;
    rgba[i * 4 + 3] = 255;
  }

  // Dark garment outline enclosing a white interior logo/panel
  for (let y = 5; y <= 14; y++) {
    for (let x = 5; x <= 14; x++) {
      const isInteriorWhite = x >= 8 && x <= 11 && y >= 8 && y <= 11;
      const off = (y * w + x) * 4;
      if (!isInteriorWhite) {
        rgba[off] = 40;
        rgba[off + 1] = 45;
        rgba[off + 2] = 55;
      }
      rgba[off + 3] = 255;
    }
  }

  const res = computeBorderFloodFillAlpha(rgba, w, h, 34);
  assert.equal(res.applied, true);
  assert.ok(res.removedRatio > 0.5 && res.removedRatio < 0.9);
  // Outer background corner is removed
  assert.equal(res.alpha[0], 0);
  // Garment border pixel is preserved
  assert.equal(res.alpha[6 * w + 6], 255);
  // Enclosed white interior inside the garment is untouched
  assert.equal(res.alpha[10 * w + 10], 255);
});

test('computeBorderFloodFillAlpha refuses complex multi-color border backgrounds', () => {
  const w = 20;
  const h = 20;
  const rgba = new Uint8ClampedArray(w * h * 4);

  // Highly varied street-like border colors
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const off = (y * w + x) * 4;
      rgba[off] = (x * 37 + y * 91) % 256;
      rgba[off + 1] = (x * 83 + y * 47) % 256;
      rgba[off + 2] = (x * 131 + y * 29) % 256;
      rgba[off + 3] = 255;
    }
  }

  const res = computeBorderFloodFillAlpha(rgba, w, h, 34);
  assert.equal(res.applied, false);
  assert.equal(res.removedRatio, 0);
  assert.equal(res.alpha.length, w * h);
  for (let i = 0; i < res.alpha.length; i++) {
    assert.equal(res.alpha[i], 255);
  }
});

test('edge, empty, and mismatched buffer lengths return safely without throwing', () => {
  assert.equal(computeAlphaMaskFromConfidence(new Float32Array(0), 0, 0).length, 0);
  assert.equal(computeAlphaMaskFromConfidence(new Float32Array(3), 2, 2).length, 0);
  assert.equal(computeAlphaMaskFromConfidence(new Float32Array(4), -2, 2).length, 0);

  const emptyFill = computeBorderFloodFillAlpha(new Uint8ClampedArray(0), 0, 0);
  assert.equal(emptyFill.applied, false);
  assert.equal(emptyFill.removedRatio, 0);
  assert.equal(emptyFill.alpha.length, 0);

  const mismatchedFill = computeBorderFloodFillAlpha(new Uint8ClampedArray(10), 4, 4);
  assert.equal(mismatchedFill.applied, false);
  assert.equal(mismatchedFill.alpha.length, 0);
});

test('cleanCutoutAlphaMask strips isolated 1-2px noise specks while keeping multiple flat-lay garments', () => {
  const w = 40;
  const h = 40;
  const alpha = new Uint8ClampedArray(w * h);

  // Two genuine flat-lay pieces: coat (left) + shoes (right)
  for (let y = 8; y <= 28; y++) {
    for (let x = 5; x <= 18; x++) {
      alpha[y * w + x] = 255;
    }
  }
  for (let y = 14; y <= 26; y++) {
    for (let x = 24; x <= 34; x++) {
      alpha[y * w + x] = 255;
    }
  }

  // Scattered 1px-2px background texture specks
  alpha[2 * w + 2] = 255;
  alpha[2 * w + 3] = 255;
  alpha[35 * w + 10] = 255;
  alpha[37 * w + 30] = 255;
  alpha[37 * w + 31] = 255;

  const cleaned = cleanCutoutAlphaMask(alpha, w, h);
  assert.equal(cleaned[2 * w + 2], 0);
  assert.equal(cleaned[35 * w + 10], 0);
  assert.equal(cleaned[37 * w + 30], 0);
  assert.ok(cleaned[18 * w + 12] > 200, 'left garment core should be preserved');
  assert.ok(cleaned[20 * w + 29] > 200, 'right garment core should be preserved');
});

test('computeGarmentCutoutAlpha cleanly removes noisy brown rug background and preserves garment', () => {
  const w = 48;
  const h = 48;
  const rgba = new Uint8ClampedArray(w * h * 4);

  // Textured warm brown rug background with pseudo-noise variation (+/- 18)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const n = ((x * 17 + y * 31) % 37) - 18;
      const off = (y * w + x) * 4;
      rgba[off] = Math.max(0, Math.min(255, 88 + n));
      rgba[off + 1] = Math.max(0, Math.min(255, 62 + n));
      rgba[off + 2] = Math.max(0, Math.min(255, 44 + n));
      rgba[off + 3] = 255;
    }
  }

  // Cream/white fur coat centered inside
  for (let y = 10; y <= 37; y++) {
    for (let x = 12; x <= 35; x++) {
      const off = (y * w + x) * 4;
      rgba[off] = 238;
      rgba[off + 1] = 232;
      rgba[off + 2] = 220;
      rgba[off + 3] = 255;
    }
  }

  const res = computeGarmentCutoutAlpha(rgba, w, h);
  assert.equal(res.applied, true);
  assert.ok(res.removedRatio > 0.4 && res.removedRatio < 0.85, `unexpected removedRatio=${res.removedRatio}`);
  assert.equal(res.alpha[2 * w + 2], 0);
  assert.equal(res.alpha[45 * w + 45], 0);
  assert.ok(res.alpha[24 * w + 24] > 220, 'garment center should remain opaque');
});

test('computeGarmentCutoutAlpha refuses complex multi-color street backgrounds', () => {
  const w = 32;
  const h = 32;
  const rgba = new Uint8ClampedArray(w * h * 4);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const off = (y * w + x) * 4;
      rgba[off] = (x * 43 + y * 97) % 256;
      rgba[off + 1] = (x * 79 + y * 53) % 256;
      rgba[off + 2] = (x * 139 + y * 31) % 256;
      rgba[off + 3] = 255;
    }
  }

  const res = computeGarmentCutoutAlpha(rgba, w, h);
  assert.equal(res.applied, false);
  assert.equal(res.removedRatio, 0);
});

test('isBenignTfliteInfoLog only matches benign TensorFlow Lite XNNPACK INFO messages', () => {
  assert.equal(
    isBenignTfliteInfoLog(['INFO: Created TensorFlow Lite XNNPACK delegate for CPU.']),
    true,
  );
  assert.equal(isBenignTfliteInfoLog(['INFO: TensorFlow Lite delegate initialized.']), true);
  assert.equal(isBenignTfliteInfoLog(['ERROR: Failed to initialize XNNPACK delegate.']), false);
  assert.equal(isBenignTfliteInfoLog([new Error('INFO: TensorFlow Lite boom')]), false);
  assert.equal(isBenignTfliteInfoLog(['INFO: unrelated log']), false);
  assert.equal(isBenignTfliteInfoLog([]), false);
});
