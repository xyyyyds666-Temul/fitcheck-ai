/**
 * FitCheck AI - Local Zero-Upload Cutout & Die-Cut Sticker Engine
 *
 * All inference runs strictly inside the user's browser using locally hosted
 * MediaPipe assets (`/mediapipe/wasm`, `/mediapipe/models/selfie_segmenter.tflite`).
 * ZERO external CDN URLs and ZERO server uploads.
 */

export type CutoutMethod = 'mediapipe' | 'canvas-fallback' | 'original';

export interface CutoutResult {
  canvas: HTMLCanvasElement;
  method: CutoutMethod;
  width: number;
  height: number;
}

export interface OpaqueBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FloodFillAlphaResult {
  alpha: Uint8ClampedArray;
  removedRatio: number;
  applied: boolean;
}

export interface DieCutStickerOptions {
  outlineColor: string;
  outlineWidth: number;
  shadowColor?: string;
  shadowBlur?: number;
  shadowOffsetY?: number;
}

const CUTOUT_CACHE_MAX = 12;
const PERSON_MAX_SIDE = 1400;
const CROP_PADDING_RATIO = 0.04;
const UNIFORM_BORDER_MIN_RATIO = 0.52;
const MAX_REMOVED_RATIO = 0.95;

const personCutoutCache = new Map<string, CutoutResult>();

type MediaPipeSegmenter = {
  segment(image: HTMLImageElement | HTMLCanvasElement): {
    confidenceMasks?: Array<{
      getAsFloat32Array(): Float32Array;
      width: number;
      height: number;
      close(): void;
    }>;
    categoryMask?: { close(): void };
    close(): void;
  };
  close?(): void;
};

let segmenterPromise: Promise<MediaPipeSegmenter> | null = null;
let cutoutEpoch = 0;

function isValidDims(width: number, height: number): boolean {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0
  );
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (denom <= 0) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / denom);
  return t * t * (3 - 2 * t);
}

function getCache(cache: Map<string, CutoutResult>, key: string): CutoutResult | null {
  if (!key) return null;
  const hit = cache.get(key);
  if (!hit) return null;
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function setCache(cache: Map<string, CutoutResult>, key: string, value: CutoutResult): void {
  if (!key) return;
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= CUTOUT_CACHE_MAX) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, value);
}

function regionMean(
  probs: Float32Array,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    const rowOffset = y * width;
    for (let x = x0; x < x1; x++) {
      sum += clamp01(probs[rowOffset + x]);
      count++;
    }
  }
  return count > 0 ? sum / count : 0;
}

/**
 * Converts a MediaPipe foreground confidence mask into a feathered alpha mask.
 * Automatically detects and corrects inverted foreground/background orientation,
 * applies smoothstep feathering (0.32 -> 0.68), and removes isolated 1px specks
 * without erasing thin hair strands or garment straps.
 */
export function computeAlphaMaskFromConfidence(
  probs: Float32Array,
  width: number,
  height: number,
): Uint8ClampedArray {
  if (!isValidDims(width, height) || !probs || probs.length !== width * height) {
    return new Uint8ClampedArray(0);
  }

  const total = width * height;

  // Compare center 40% box vs four 15% corners to guard against inverted masks
  const cx0 = Math.floor(width * 0.3);
  const cx1 = Math.max(cx0 + 1, Math.ceil(width * 0.7));
  const cy0 = Math.floor(height * 0.3);
  const cy1 = Math.max(cy0 + 1, Math.ceil(height * 0.7));
  const centerMean = regionMean(probs, width, cx0, cy0, cx1, cy1);

  const cornerW = Math.max(1, Math.floor(width * 0.15));
  const cornerH = Math.max(1, Math.floor(height * 0.15));
  const topLeft = regionMean(probs, width, 0, 0, cornerW, cornerH);
  const topRight = regionMean(probs, width, width - cornerW, 0, width, cornerH);
  const bottomLeft = regionMean(probs, width, 0, height - cornerH, cornerW, height);
  const bottomRight = regionMean(
    probs,
    width,
    width - cornerW,
    height - cornerH,
    width,
    height,
  );
  const cornersMean = (topLeft + topRight + bottomLeft + bottomRight) / 4;
  const shouldInvert = cornersMean > centerMean + 0.08;

  const rawAlpha = new Uint8ClampedArray(total);
  for (let i = 0; i < total; i++) {
    const p = clamp01(probs[i]);
    const oriented = shouldInvert ? 1 - p : p;
    rawAlpha[i] = Math.round(smoothstep(0.32, 0.68, oriented) * 255);
  }

  // Light isolated-speck cleanup: remove 0-1 neighbor specks while keeping thin hair/straps
  const cleaned = new Uint8ClampedArray(rawAlpha);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const val = rawAlpha[idx];

      let fgNeighbors = 0;
      let strongFgNeighbors = 0;
      let strongFgSum = 0;

      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        const nRow = ny * width;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const nVal = rawAlpha[nRow + nx];
          if (nVal >= 48) fgNeighbors++;
          if (nVal >= 200) {
            strongFgNeighbors++;
            strongFgSum += nVal;
          }
        }
      }

      if (val >= 48 && fgNeighbors <= 1) {
        cleaned[idx] = 0;
      } else if (val === 0 && strongFgNeighbors >= 7) {
        cleaned[idx] = Math.round(strongFgSum / strongFgNeighbors);
      }
    }
  }

  return cleaned;
}

/**
 * Returns the tight bounding box around pixels whose alpha meets `threshold`,
 * or `null` when nothing meets the threshold or dimensions/buffer are invalid.
 */
export function findOpaqueBounds(
  alpha: Uint8ClampedArray,
  width: number,
  height: number,
  threshold = 24,
): OpaqueBounds | null {
  if (!isValidDims(width, height) || !alpha || alpha.length !== width * height) {
    return null;
  }

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      if (alpha[rowOffset + x] >= threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return null;
  }

  return {
    x: minX,
    y: minY,
    w: maxX - minX + 1,
    h: maxY - minY + 1,
  };
}

function colorDistance(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number,
): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * Pure border-seeded BFS flood fill for uniform studio/white/solid backgrounds.
 * Refuses complex multi-color backgrounds (< 52% border pixels matching dominant RGB)
 * and over-removal (> 95% of image removed) so garments are never eaten.
 */
export function computeBorderFloodFillAlpha(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  tolerance = 34,
): FloodFillAlphaResult {
  if (!isValidDims(width, height) || !rgba || rgba.length !== width * height * 4) {
    return { alpha: new Uint8ClampedArray(0), removedRatio: 0, applied: false };
  }

  const total = width * height;
  const fullAlpha = new Uint8ClampedArray(total);
  for (let i = 0; i < total; i++) {
    fullAlpha[i] = rgba[i * 4 + 3];
  }

  const safeTolerance = Number.isFinite(tolerance) && tolerance >= 0 ? tolerance : 34;

  // Collect border pixel indices (deduplicated corners)
  const borderIndices: number[] = [];
  for (let x = 0; x < width; x++) {
    borderIndices.push(x);
    if (height > 1) {
      borderIndices.push((height - 1) * width + x);
    }
  }
  for (let y = 1; y < height - 1; y++) {
    borderIndices.push(y * width);
    if (width > 1) {
      borderIndices.push(y * width + (width - 1));
    }
  }

  // Bucket opaque border RGB values into 16-level bins to locate dominant background
  const buckets = new Map<number, { count: number; rSum: number; gSum: number; bSum: number }>();
  let opaqueBorderCount = 0;

  for (const idx of borderIndices) {
    const off = idx * 4;
    if (rgba[off + 3] < 16) continue;
    opaqueBorderCount++;
    const r = rgba[off];
    const g = rgba[off + 1];
    const b = rgba[off + 2];
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const entry = buckets.get(key);
    if (entry) {
      entry.count++;
      entry.rSum += r;
      entry.gSum += g;
      entry.bSum += b;
    } else {
      buckets.set(key, { count: 1, rSum: r, gSum: g, bSum: b });
    }
  }

  if (opaqueBorderCount === 0) {
    return { alpha: fullAlpha, removedRatio: 0, applied: false };
  }

  let bestBucket = { count: 0, rSum: 0, gSum: 0, bSum: 0 };
  for (const entry of buckets.values()) {
    if (entry.count > bestBucket.count) {
      bestBucket = entry;
    }
  }

  const bgR = bestBucket.rSum / bestBucket.count;
  const bgG = bestBucket.gSum / bestBucket.count;
  const bgB = bestBucket.bSum / bestBucket.count;

  let matchingBorderCount = 0;
  for (const idx of borderIndices) {
    const off = idx * 4;
    if (rgba[off + 3] < 16) continue;
    const dist = colorDistance(rgba[off], rgba[off + 1], rgba[off + 2], bgR, bgG, bgB);
    if (dist <= safeTolerance) {
      matchingBorderCount++;
    }
  }

  if (matchingBorderCount / opaqueBorderCount < UNIFORM_BORDER_MIN_RATIO) {
    return { alpha: fullAlpha, removedRatio: 0, applied: false };
  }

  // BFS flood fill from matching border pixels
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  let removedCount = 0;

  for (const idx of borderIndices) {
    if (visited[idx]) continue;
    const off = idx * 4;
    const isTransparent = rgba[off + 3] < 16;
    const dist = colorDistance(rgba[off], rgba[off + 1], rgba[off + 2], bgR, bgG, bgB);
    if (isTransparent || dist <= safeTolerance) {
      visited[idx] = 1;
      queue[tail++] = idx;
      removedCount++;
    }
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;

    const tryPush = (nx: number, ny: number) => {
      const nIdx = ny * width + nx;
      if (visited[nIdx]) return;
      const off = nIdx * 4;
      const isTransparent = rgba[off + 3] < 16;
      const dist = colorDistance(rgba[off], rgba[off + 1], rgba[off + 2], bgR, bgG, bgB);
      if (isTransparent || dist <= safeTolerance) {
        visited[nIdx] = 1;
        queue[tail++] = nIdx;
        removedCount++;
      }
    };

    if (x > 0) tryPush(x - 1, y);
    if (x + 1 < width) tryPush(x + 1, y);
    if (y > 0) tryPush(x, y - 1);
    if (y + 1 < height) tryPush(x, y + 1);
  }

  const removedRatio = removedCount / total;
  if (removedCount === 0 || removedRatio > MAX_REMOVED_RATIO) {
    return { alpha: fullAlpha, removedRatio: 0, applied: false };
  }

  // Write final alpha with subtle 1-2px feathering on boundary pixels
  const outAlpha = new Uint8ClampedArray(fullAlpha);
  const featherLow = safeTolerance * 0.7;
  const featherHigh = safeTolerance * 1.45;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      const idx = rowOffset + x;
      if (visited[idx]) {
        outAlpha[idx] = 0;
        continue;
      }

      const touchesRemoved =
        (x > 0 && visited[idx - 1]) ||
        (x + 1 < width && visited[idx + 1]) ||
        (y > 0 && visited[idx - width]) ||
        (y + 1 < height && visited[idx + width]);

      if (touchesRemoved) {
        const off = idx * 4;
        const dist = colorDistance(rgba[off], rgba[off + 1], rgba[off + 2], bgR, bgG, bgB);
        if (dist <= featherHigh) {
          const factor = smoothstep(featherLow, featherHigh, dist);
          outAlpha[idx] = Math.round(fullAlpha[idx] * factor);
        }
      }
    }
  }

  return {
    alpha: outAlpha,
    removedRatio,
    applied: true,
  };
}

function getImageDimensions(image: HTMLImageElement): { width: number; height: number } {
  const width = image.naturalWidth || image.width || 0;
  const height = image.naturalHeight || image.height || 0;
  return { width, height };
}

function computeScaledSize(width: number, height: number, maxSide: number): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 1, height: 1 };
  const largest = Math.max(width, height);
  if (largest <= maxSide) {
    return { width: Math.round(width), height: Math.round(height) };
  }
  const scale = maxSide / largest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Releases all in-memory cutout canvases and resets the MediaPipe segmenter instance
 * (privacy zero-residue guarantee on account destroy / tier downgrade).
 * Increments `cutoutEpoch` so any in-flight cutout started before cleanup cannot re-populate caches.
 */
export function clearPosterCutoutCaches(): void {
  cutoutEpoch += 1;
  personCutoutCache.clear();
  const pending = segmenterPromise;
  segmenterPromise = null;
  if (pending) {
    void pending
      .then((seg) => {
        try {
          seg.close?.();
        } catch {
          // ignore WASM teardown errors
        }
      })
      .catch(() => {
        // ignore failed initialization during teardown
      });
  }
}

function drawOriginalCanvas(image: HTMLImageElement, maxSide: number): HTMLCanvasElement {
  const srcDims = getImageDimensions(image);
  const { width, height } = computeScaledSize(srcDims.width, srcDims.height, maxSide);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx && srcDims.width > 0 && srcDims.height > 0) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, width, height);
  }
  return canvas;
}

function cropCanvasToAlpha(
  source: HTMLCanvasElement,
  alpha: Uint8ClampedArray,
  paddingRatio = CROP_PADDING_RATIO,
): HTMLCanvasElement {
  const bounds = findOpaqueBounds(alpha, source.width, source.height, 24);
  if (!bounds) {
    return source;
  }

  const padX = Math.round(bounds.w * paddingRatio);
  const padY = Math.round(bounds.h * paddingRatio);
  const sx = Math.max(0, bounds.x - padX);
  const sy = Math.max(0, bounds.y - padY);
  const ex = Math.min(source.width, bounds.x + bounds.w + padX);
  const ey = Math.min(source.height, bounds.y + bounds.h + padY);
  const sw = Math.max(1, ex - sx);
  const sh = Math.max(1, ey - sy);

  const cropped = document.createElement('canvas');
  cropped.width = sw;
  cropped.height = sh;
  const ctx = cropped.getContext('2d');
  if (ctx) {
    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh);
  }
  return cropped;
}

function applyFloodFillCutout(image: HTMLImageElement, maxSide: number): CutoutResult {
  const canvas = drawOriginalCanvas(image, maxSide);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { canvas, method: 'original', width: canvas.width, height: canvas.height };
  }

  let imageData: ImageData;
  try {
    imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  } catch {
    return { canvas, method: 'original', width: canvas.width, height: canvas.height };
  }

  const filled = computeBorderFloodFillAlpha(imageData.data, canvas.width, canvas.height);
  if (!filled.applied) {
    return { canvas, method: 'original', width: canvas.width, height: canvas.height };
  }

  const pixels = imageData.data;
  for (let i = 0; i < filled.alpha.length; i++) {
    pixels[i * 4 + 3] = filled.alpha[i];
  }
  ctx.putImageData(imageData, 0, 0);

  const cropped = cropCanvasToAlpha(canvas, filled.alpha);
  return {
    canvas: cropped,
    method: 'canvas-fallback',
    width: cropped.width,
    height: cropped.height,
  };
}

let tfliteSilenceDepth = 0;
let savedConsoleError: typeof console.error | null = null;

/**
 * Emscripten-compiled MediaPipe WASM prints normal startup INFO lines
 * (e.g. "INFO: Created TensorFlow Lite XNNPACK delegate for CPU.") to stderr,
 * which Next.js dev overlay intercepts as a red Console Error.
 * Only match that exact benign INFO message; real errors pass through untouched.
 */
export function isBenignTfliteInfoLog(args: unknown[]): boolean {
  if (args.length === 0) return false;
  const first = args[0];
  if (typeof first !== 'string') return false;
  return (
    first.startsWith('INFO:') &&
    (first.includes('TensorFlow Lite') || first.includes('XNNPACK delegate'))
  );
}

function withSilencedTfliteInfoLogs<T>(fn: () => T): T {
  if (typeof console === 'undefined' || typeof console.error !== 'function') {
    return fn();
  }
  if (tfliteSilenceDepth === 0) {
    savedConsoleError = console.error;
    const orig = savedConsoleError;
    console.error = (...args: unknown[]) => {
      if (isBenignTfliteInfoLog(args)) {
        if (typeof console.info === 'function') {
          console.info(...args);
        }
        return;
      }
      orig.apply(console, args);
    };
  }
  tfliteSilenceDepth += 1;
  try {
    return fn();
  } finally {
    tfliteSilenceDepth -= 1;
    if (tfliteSilenceDepth === 0 && savedConsoleError) {
      console.error = savedConsoleError;
      savedConsoleError = null;
    }
  }
}

async function withSilencedTfliteInfoLogsAsync<T>(fn: () => Promise<T>): Promise<T> {
  if (typeof console === 'undefined' || typeof console.error !== 'function') {
    return fn();
  }
  if (tfliteSilenceDepth === 0) {
    savedConsoleError = console.error;
    const orig = savedConsoleError;
    console.error = (...args: unknown[]) => {
      if (isBenignTfliteInfoLog(args)) {
        if (typeof console.info === 'function') {
          console.info(...args);
        }
        return;
      }
      orig.apply(console, args);
    };
  }
  tfliteSilenceDepth += 1;
  try {
    return await fn();
  } finally {
    tfliteSilenceDepth -= 1;
    if (tfliteSilenceDepth === 0 && savedConsoleError) {
      console.error = savedConsoleError;
      savedConsoleError = null;
    }
  }
}

async function getOrCreateSegmenter(): Promise<MediaPipeSegmenter> {
  if (!segmenterPromise) {
    segmenterPromise = withSilencedTfliteInfoLogsAsync(async () => {
      const visionModule = await import('@mediapipe/tasks-vision');
      const vision = await visionModule.FilesetResolver.forVisionTasks('/mediapipe/wasm');
      const segmenter = await visionModule.ImageSegmenter.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: '/mediapipe/models/selfie_segmenter.tflite',
        },
        runningMode: 'IMAGE',
        outputCategoryMask: false,
        outputConfidenceMasks: true,
      });
      return segmenter as unknown as MediaPipeSegmenter;
    }).catch((err) => {
      segmenterPromise = null;
      throw err;
    });
  }
  return segmenterPromise;
}

function buildMaskCanvas(
  alpha: Uint8ClampedArray,
  maskWidth: number,
  maskHeight: number,
): HTMLCanvasElement {
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = maskWidth;
  maskCanvas.height = maskHeight;
  const ctx = maskCanvas.getContext('2d');
  if (!ctx) return maskCanvas;

  const imgData = ctx.createImageData(maskWidth, maskHeight);
  const data = imgData.data;
  for (let i = 0; i < alpha.length; i++) {
    const off = i * 4;
    data[off] = 255;
    data[off + 1] = 255;
    data[off + 2] = 255;
    data[off + 3] = alpha[i];
  }
  ctx.putImageData(imgData, 0, 0);
  return maskCanvas;
}

/**
 * Cuts out a person locally using MediaPipe Selfie Segmenter served from `/mediapipe/`.
 * Never uploads images or loads external CDNs. Falls back gracefully to border flood fill
 * or the original image if MediaPipe/WASM/WebGL is unavailable.
 */
export async function cutoutPersonLocally(image: HTMLImageElement): Promise<CutoutResult> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('cutoutPersonLocally requires a browser environment');
  }

  const startEpoch = cutoutEpoch;
  const cacheKey = image.currentSrc || image.src || '';
  const cached = getCache(personCutoutCache, cacheKey);
  if (cached) {
    return cached;
  }

  try {
    const segmenter = await getOrCreateSegmenter();
    if (cutoutEpoch !== startEpoch) {
      const canvas = drawOriginalCanvas(image, PERSON_MAX_SIDE);
      return { canvas, method: 'original', width: canvas.width, height: canvas.height };
    }
    const rawResult = withSilencedTfliteInfoLogs(() => segmenter.segment(image));
    let maskAlpha: Uint8ClampedArray | null = null;
    let maskWidth = 0;
    let maskHeight = 0;

    try {
      const confidenceMasks = rawResult.confidenceMasks;
      if (confidenceMasks && confidenceMasks.length > 0) {
        const primaryMask = confidenceMasks[0];
        maskWidth = primaryMask.width;
        maskHeight = primaryMask.height;
        const probs = primaryMask.getAsFloat32Array();
        maskAlpha = computeAlphaMaskFromConfidence(probs, maskWidth, maskHeight);
      }
    } finally {
      if (rawResult.confidenceMasks) {
        for (const mask of rawResult.confidenceMasks) {
          try {
            mask.close();
          } catch {
            // ignore cleanup errors
          }
        }
      }
      try {
        rawResult.categoryMask?.close();
      } catch {
        // ignore cleanup errors
      }
      try {
        rawResult.close();
      } catch {
        // ignore cleanup errors
      }
    }

    if (maskAlpha && maskAlpha.length > 0 && maskWidth > 0 && maskHeight > 0) {
      const outCanvas = drawOriginalCanvas(image, PERSON_MAX_SIDE);
      const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
      if (outCtx) {
        const maskCanvas = buildMaskCanvas(maskAlpha, maskWidth, maskHeight);
        outCtx.globalCompositeOperation = 'destination-in';
        outCtx.drawImage(maskCanvas, 0, 0, outCanvas.width, outCanvas.height);
        outCtx.globalCompositeOperation = 'source-over';

        const compositedData = outCtx.getImageData(0, 0, outCanvas.width, outCanvas.height);
        const fullAlpha = new Uint8ClampedArray(outCanvas.width * outCanvas.height);
        for (let i = 0; i < fullAlpha.length; i++) {
          fullAlpha[i] = compositedData.data[i * 4 + 3];
        }

        const bounds = findOpaqueBounds(fullAlpha, outCanvas.width, outCanvas.height, 24);
        if (bounds) {
          const cropped = cropCanvasToAlpha(outCanvas, fullAlpha);
          const result: CutoutResult = {
            canvas: cropped,
            method: 'mediapipe',
            width: cropped.width,
            height: cropped.height,
          };
          if (cutoutEpoch === startEpoch) {
            setCache(personCutoutCache, cacheKey, result);
          }
          return result;
        }
      }
    }
  } catch {
    // Gracefully fall back below when MediaPipe/WASM/WebGL fails
  }

  const fallbackResult = applyFloodFillCutout(image, PERSON_MAX_SIDE);
  if (fallbackResult.method !== 'original' && cutoutEpoch === startEpoch) {
    setCache(personCutoutCache, cacheKey, fallbackResult);
  }
  return fallbackResult;
}

/**
 * Generates a silhouette-dilated die-cut sticker canvas matching editorial collage style.
 * Stamps a tinted silhouette copy across radial offsets for crisp, gap-free outlines,
 * optionally applies a uniform drop shadow behind the whole sticker, then draws the
 * original cutout cleanly on top.
 */
export function createDieCutStickerCanvas(
  source: HTMLCanvasElement,
  options: DieCutStickerOptions,
): HTMLCanvasElement {
  const outlineWidth = Math.max(0, options.outlineWidth || 0);
  const shadowBlur = Math.max(0, options.shadowBlur ?? 0);
  const shadowOffsetY = options.shadowOffsetY ?? 0;
  const padding = Math.ceil(outlineWidth + shadowBlur * 2 + Math.abs(shadowOffsetY) + 4);

  const outWidth = Math.max(1, source.width + padding * 2);
  const outHeight = Math.max(1, source.height + padding * 2);

  const output = document.createElement('canvas');
  output.width = outWidth;
  output.height = outHeight;
  const outCtx = output.getContext('2d');
  if (!outCtx) return output;

  if (outlineWidth > 0) {
    // Create tinted silhouette matching the exact cutout alpha
    const silhouette = document.createElement('canvas');
    silhouette.width = source.width;
    silhouette.height = source.height;
    const silCtx = silhouette.getContext('2d');

    const outlineLayer = document.createElement('canvas');
    outlineLayer.width = outWidth;
    outlineLayer.height = outHeight;
    const olCtx = outlineLayer.getContext('2d');

    if (silCtx && olCtx) {
      silCtx.drawImage(source, 0, 0);
      // Hard-threshold alpha before dilating outline so faint edge noise never blooms into white dots
      try {
        const silData = silCtx.getImageData(0, 0, silhouette.width, silhouette.height);
        const px = silData.data;
        for (let i = 3; i < px.length; i += 4) {
          px[i] = px[i] >= 110 ? 255 : 0;
        }
        silCtx.putImageData(silData, 0, 0);
      } catch {
        // Ignore readback errors in restricted contexts
      }
      silCtx.globalCompositeOperation = 'source-in';
      silCtx.fillStyle = options.outlineColor;
      silCtx.fillRect(0, 0, silhouette.width, silhouette.height);
      silCtx.globalCompositeOperation = 'source-over';

      // Inner pass at half-radius to prevent gaps on thick outlines
      const innerSteps = 12;
      const innerRadius = outlineWidth * 0.5;
      for (let i = 0; i < innerSteps; i++) {
        const angle = (i / innerSteps) * Math.PI * 2;
        olCtx.drawImage(
          silhouette,
          padding + Math.cos(angle) * innerRadius,
          padding + Math.sin(angle) * innerRadius,
        );
      }

      // Outer pass at 24 radial offsets for smooth curves
      const outerSteps = 24;
      for (let i = 0; i < outerSteps; i++) {
        const angle = (i / outerSteps) * Math.PI * 2;
        olCtx.drawImage(
          silhouette,
          padding + Math.cos(angle) * outlineWidth,
          padding + Math.sin(angle) * outlineWidth,
        );
      }

      // Center fill to ensure complete solid backing
      olCtx.drawImage(silhouette, padding, padding);

      if (options.shadowColor && (shadowBlur > 0 || shadowOffsetY !== 0)) {
        outCtx.save();
        outCtx.shadowColor = options.shadowColor;
        outCtx.shadowBlur = shadowBlur;
        outCtx.shadowOffsetX = 0;
        outCtx.shadowOffsetY = shadowOffsetY;
        outCtx.drawImage(outlineLayer, 0, 0);
        outCtx.restore();
      } else {
        outCtx.drawImage(outlineLayer, 0, 0);
      }
    }
  } else if (options.shadowColor && (shadowBlur > 0 || shadowOffsetY !== 0)) {
    outCtx.save();
    outCtx.shadowColor = options.shadowColor;
    outCtx.shadowBlur = shadowBlur;
    outCtx.shadowOffsetX = 0;
    outCtx.shadowOffsetY = shadowOffsetY;
    outCtx.drawImage(source, padding, padding);
    outCtx.restore();
  }

  outCtx.drawImage(source, padding, padding);
  return output;
}
