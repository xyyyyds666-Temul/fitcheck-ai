export interface MaskRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DetectedFaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type FaceMaskStrategy =
  | 'face-detector'
  | 'face-detector+top-band'
  | 'top-band-fallback'
  | 'none';

export interface ComputeHeadMaskOptions {
  /**
   * Whether to overlay the manual full-width top safety band (`headMaskRatio`) on top of
   * detected face boxes. Defaults to `true` so raising the manual ratio slider always expands
   * coverage even when FaceDetector only partially detects faces or misses a second subject.
   */
  overlayTopBand?: boolean;
}

export interface ProcessedLocalImageResult {
  blob: Blob;
  width: number;
  height: number;
  maskedRects: MaskRect[];
  maskStrategy: FaceMaskStrategy;
  detectedFaceCount: number;
}

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB
export const MAX_SOURCE_IMAGE_DIMENSION = 12000;
export const MAX_SOURCE_IMAGE_PIXELS = 64_000_000; // 64 MP (accommodates 48MP/50MP smartphone photos while blocking bombs)
export const TRYON_INPUT_MAX_DIMENSION = 896;
export const TRYON_INPUT_MIN_DIMENSION = 256;
export const TRYON_INPUT_MAX_ASPECT_RATIO = 3;
export const TRYON_INPUT_JPEG_QUALITY = 0.82;

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function assertSafeSourceDimensions(srcWidth: number, srcHeight: number): void {
  if (
    !Number.isFinite(srcWidth) ||
    !Number.isFinite(srcHeight) ||
    srcWidth <= 0 ||
    srcHeight <= 0
  ) {
    throw new Error('图片宽高尺寸无效，无法在本地处理');
  }
  if (
    srcWidth > MAX_SOURCE_IMAGE_DIMENSION ||
    srcHeight > MAX_SOURCE_IMAGE_DIMENSION ||
    srcWidth * srcHeight > MAX_SOURCE_IMAGE_PIXELS
  ) {
    throw new Error('照片像素分辨率过大，请先裁剪或选择常规手机照片（上限 6400 万像素）');
  }
}

/**
 * Lightweight binary header sniffer for PNG, JPEG, and WebP so decompression bombs
 * (e.g. a 50KB file claiming 25000x25000 pixels) are rejected BEFORE full bitmap decoding allocates memory.
 */
export function sniffImageHeaderDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  // PNG: signature 89 50 4E 47 0D 0A 1A 0A + IHDR width/height at offsets 16..23 (big-endian uint32)
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    return { width, height };
  }

  // JPEG: SOI FF D8, scan markers for SOF0..SOF3 / SOF5..SOF7 / SOF9..SOF11 / SOF13..SOF15
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 8 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset++;
        continue;
      }
      while (offset < bytes.length && bytes[offset] === 0xff) {
        offset++;
      }
      if (offset >= bytes.length) break;
      const marker = bytes[offset];
      offset++;

      if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
      if (offset + 1 >= bytes.length) break;
      const segLen = (bytes[offset] << 8) | bytes[offset + 1];
      if (segLen < 2) break;

      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);

      if (isSof && offset + 6 < bytes.length) {
        const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
        const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
        return { width, height };
      }
      offset += segLen;
    }
  }

  // WebP: RIFF....WEBP + VP8 / VP8L / VP8X
  if (
    bytes.length >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const chunkType = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunkType === 'VP8X') {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width, height };
    }
    if (chunkType === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff;
      const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff;
      return { width, height };
    }
    if (chunkType === 'VP8L' && bytes[20] === 0x2f) {
      const bits =
        bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | ((bytes[24] << 24) >>> 0);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      return { width, height };
    }
  }

  return null;
}

export function scaleDimensionsToMax(
  srcWidth: number,
  srcHeight: number,
  maxDimension = 1280,
): { width: number; height: number } {
  assertSafeSourceDimensions(srcWidth, srcHeight);
  const safeMax = Number.isFinite(maxDimension) ? maxDimension : 1280;
  const safeW = Math.max(1, Math.round(srcWidth));
  const safeH = Math.max(1, Math.round(srcHeight));
  const limit = Math.max(128, Math.round(safeMax));
  const longest = Math.max(safeW, safeH);
  if (longest <= limit) {
    return { width: safeW, height: safeH };
  }
  const ratio = limit / longest;
  return {
    width: Math.max(1, Math.round(safeW * ratio)),
    height: Math.max(1, Math.round(safeH * ratio)),
  };
}

/**
 * Pure helper computing try-on input target dimensions capped at `maxDimension`
 * (defaults to `TRYON_INPUT_MAX_DIMENSION = 896`), keeping aspect ratio intact.
 */
export function computeTryOnCompressedDimensions(
  srcWidth: number,
  srcHeight: number,
  maxDimension = TRYON_INPUT_MAX_DIMENSION,
): { width: number; height: number } {
  const safeMax = clamp(
    Number.isFinite(maxDimension) ? maxDimension : TRYON_INPUT_MAX_DIMENSION,
    128,
    MAX_SOURCE_IMAGE_DIMENSION,
  );
  return scaleDimensionsToMax(srcWidth, srcHeight, safeMax);
}

export interface TryOnNormalizedCanvasLayout {
  canvasWidth: number;
  canvasHeight: number;
  drawX: number;
  drawY: number;
  drawWidth: number;
  drawHeight: number;
  wasPadded: boolean;
  wasScaled: boolean;
}

/**
 * Computes a non-destructive canvas layout for try-on input images:
 * - Normal aspect ratios (within 1:3 .. 3:1) and normal sizes (>= 256px) get zero padding.
 * - Extreme aspect ratios are centered on a clean white canvas within [1/maxAspect, maxAspect] (no crop/stretch).
 * - Tiny images are proportionally upscaled so shortest side reaches at least `minDimension` while staying <= `maxDimension`.
 */
export function computeTryOnNormalizedCanvasLayout(
  srcWidth: number,
  srcHeight: number,
  options?: {
    minDimension?: number;
    maxDimension?: number;
    maxAspectRatio?: number;
  },
): TryOnNormalizedCanvasLayout {
  assertSafeSourceDimensions(srcWidth, srcHeight);
  const safeW = Math.max(1, Math.round(srcWidth));
  const safeH = Math.max(1, Math.round(srcHeight));
  const maxDim = clamp(
    Number.isFinite(options?.maxDimension) ? options!.maxDimension! : TRYON_INPUT_MAX_DIMENSION,
    128,
    MAX_SOURCE_IMAGE_DIMENSION,
  );
  const maxAspect = clamp(
    Number.isFinite(options?.maxAspectRatio)
      ? options!.maxAspectRatio!
      : TRYON_INPUT_MAX_ASPECT_RATIO,
    1.5,
    16,
  );
  const minDim = clamp(
    Number.isFinite(options?.minDimension) ? options!.minDimension! : TRYON_INPUT_MIN_DIMENSION,
    16,
    Math.floor(maxDim / maxAspect),
  );

  const ratio = safeW / safeH;
  let padW = safeW;
  let padH = safeH;
  let wasPadded = false;
  if (ratio > maxAspect) {
    padH = Math.ceil(safeW / maxAspect);
    wasPadded = true;
  } else if (ratio < 1 / maxAspect) {
    padW = Math.ceil(safeH / maxAspect);
    wasPadded = true;
  }

  const longest = Math.max(padW, padH);
  const shortest = Math.min(padW, padH);
  let scale = 1;
  if (longest > maxDim) {
    scale = maxDim / longest;
  } else if (shortest < minDim) {
    scale = Math.min(minDim / shortest, maxDim / longest);
  }

  const canvasWidth = Math.max(1, Math.round(padW * scale));
  const canvasHeight = Math.max(1, Math.round(padH * scale));
  const drawWidth = Math.min(canvasWidth, Math.max(1, Math.round(safeW * scale)));
  const drawHeight = Math.min(canvasHeight, Math.max(1, Math.round(safeH * scale)));
  const drawX = Math.floor((canvasWidth - drawWidth) / 2);
  const drawY = Math.floor((canvasHeight - drawHeight) / 2);
  const wasScaled = canvasWidth !== padW || canvasHeight !== padH;

  return {
    canvasWidth,
    canvasHeight,
    drawX,
    drawY,
    drawWidth,
    drawHeight,
    wasPadded,
    wasScaled,
  };
}

/**
 * Computes one or more head/face masking rectangles in canvas coordinates.
 * - Always computes the 100% FULL-WIDTH top safety band (`x = 0 .. canvasWidth`, `y = 0 .. canvasHeight * headMaskRatio`).
 * - When FaceDetector returns 1..N valid face boxes, expands generous head/neck safety margins around EVERY detected face,
 *   and by default (`overlayTopBand !== false`) overlays the manual full-width top band so manual slider adjustments
 *   reliably expand coverage when FaceDetector partially misses a face.
 * - When FaceDetector is unavailable or detects 0 faces, deterministically applies the 100% FULL-WIDTH top safety band.
 */
export function computeHeadMaskRects(
  canvasWidth: number,
  canvasHeight: number,
  headMaskRatio = 0.24,
  detectedFaces?: readonly DetectedFaceBox[] | null,
  options?: ComputeHeadMaskOptions,
): {
  rects: MaskRect[];
  strategy: 'face-detector' | 'face-detector+top-band' | 'top-band-fallback';
} {
  assertSafeSourceDimensions(canvasWidth, canvasHeight);
  const w = Math.max(1, Math.round(canvasWidth));
  const h = Math.max(1, Math.round(canvasHeight));

  const ratio = clamp(Number.isFinite(headMaskRatio) ? headMaskRatio : 0.24, 0.16, 0.55);
  const maskHeight = clamp(Math.round(h * ratio), 1, h);
  const topBandRect: MaskRect = {
    x: 0,
    y: 0,
    width: w,
    height: maskHeight,
  };

  const validFaces = (detectedFaces ?? []).filter(
    face =>
      face &&
      Number.isFinite(face.x) &&
      Number.isFinite(face.y) &&
      Number.isFinite(face.width) &&
      Number.isFinite(face.height) &&
      face.width > 6 &&
      face.height > 6,
  );

  if (validFaces.length > 0) {
    const faceRects: MaskRect[] = [];
    for (const face of validFaces) {
      const padX = face.width * 0.34;
      const padTop = face.height * 0.5;
      const padBottom = face.height * 0.25;

      const x0 = clamp(Math.floor(face.x - padX), 0, w - 1);
      const y0 = clamp(Math.floor(face.y - padTop), 0, h - 1);
      const x1 = clamp(Math.ceil(face.x + face.width + padX), x0 + 1, w);
      const y1 = clamp(Math.ceil(face.y + face.height + padBottom), y0 + 1, h);

      faceRects.push({
        x: x0,
        y: y0,
        width: x1 - x0,
        height: y1 - y0,
      });
    }

    if (options?.overlayTopBand !== false) {
      return {
        rects: [topBandRect, ...faceRects],
        strategy: 'face-detector+top-band',
      };
    }

    return { rects: faceRects, strategy: 'face-detector' };
  }

  return {
    rects: [topBandRect],
    strategy: 'top-band-fallback',
  };
}

export function computeHeadMaskRect(
  canvasWidth: number,
  canvasHeight: number,
  headMaskRatio = 0.24,
  detectedFace?: DetectedFaceBox | null,
): MaskRect {
  return computeHeadMaskRects(
    canvasWidth,
    canvasHeight,
    headMaskRatio,
    detectedFace ? [detectedFace] : null,
  ).rects[0];
}

/**
 * Irreversibly overwrites all RGBA pixels inside `rect` with neutral frosted-slate checkerboard tiles.
 * Does NOT blend original skin/facial pixels, guaranteeing zero recoverable biometric information.
 */
export function applyIrreversibleFaceMaskToRgba(
  rgba: Uint8ClampedArray,
  canvasWidth: number,
  canvasHeight: number,
  rect: MaskRect,
  tileSize?: number,
): MaskRect {
  assertSafeSourceDimensions(canvasWidth, canvasHeight);
  const w = Math.max(1, Math.round(canvasWidth));
  const h = Math.max(1, Math.round(canvasHeight));
  if (rgba.length < w * h * 4) {
    throw new Error('RGBA 像素缓冲区长度与画布尺寸不匹配');
  }

  const x0 = clamp(Math.floor(rect.x), 0, w);
  const y0 = clamp(Math.floor(rect.y), 0, h);
  const x1 = clamp(Math.ceil(rect.x + rect.width), x0, w);
  const y1 = clamp(Math.ceil(rect.y + rect.height), y0, h);

  const effectiveWidth = x1 - x0;
  const effectiveHeight = y1 - y0;
  if (effectiveWidth <= 0 || effectiveHeight <= 0) {
    return { x: x0, y: y0, width: 0, height: 0 };
  }

  const block = Math.max(
    8,
    Math.round(tileSize ?? Math.max(12, Math.min(effectiveWidth, effectiveHeight) / 6)),
  );

  const paletteLight: [number, number, number] = [228, 226, 221];
  const paletteDark: [number, number, number] = [196, 193, 187];

  for (let y = y0; y < y1; y++) {
    const tileRow = Math.floor((y - y0) / block);
    for (let x = x0; x < x1; x++) {
      const tileCol = Math.floor((x - x0) / block);
      const tone = (tileRow + tileCol) % 2 === 0 ? paletteLight : paletteDark;
      const idx = (y * w + x) * 4;
      rgba[idx] = tone[0];
      rgba[idx + 1] = tone[1];
      rgba[idx + 2] = tone[2];
      rgba[idx + 3] = 255;
    }
  }

  return { x: x0, y: y0, width: effectiveWidth, height: effectiveHeight };
}

export function extractDominantColorLabelFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): string {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return '百搭色';
  }
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  if (rgba.length < w * h * 4) return '百搭色';

  const startX = Math.floor(w * 0.25);
  const endX = Math.max(startX + 1, Math.ceil(w * 0.75));
  const startY = Math.floor(h * 0.25);
  const endY = Math.max(startY + 1, Math.ceil(h * 0.8));

  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;

  for (let y = startY; y < endY; y += 2) {
    for (let x = startX; x < endX; x += 2) {
      const idx = (y * w + x) * 4;
      if (rgba[idx + 3] < 128) continue;
      rSum += rgba[idx];
      gSum += rgba[idx + 1];
      bSum += rgba[idx + 2];
      count++;
    }
  }

  if (count === 0) return '百搭色';
  const r = rSum / count;
  const g = gSum / count;
  const b = bSum / count;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const lightness = (max + min) / 2 / 255;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1)) / 255;

  if (lightness < 0.2) return '黑色';
  if (lightness > 0.86 && saturation < 0.18) return '白色';
  if (saturation < 0.14) return lightness > 0.6 ? '浅灰色' : '深灰色';

  let hue = 0;
  if (delta > 0) {
    if (max === r) {
      hue = ((g - b) / delta) % 6;
    } else if (max === g) {
      hue = (b - r) / delta + 2;
    } else {
      hue = (r - g) / delta + 4;
    }
    hue *= 60;
    if (hue < 0) hue += 360;
  }

  if (hue >= 20 && hue < 50) {
    return lightness > 0.62 ? '米白/杏色' : '卡其/棕色';
  }
  if (hue >= 50 && hue < 75) return '鹅黄色';
  if (hue >= 75 && hue < 165) return '绿色系';
  if (hue >= 165 && hue < 250) return lightness > 0.58 ? '浅蓝色' : '藏青/深蓝';
  if (hue >= 250 && hue < 315) return '紫色系';
  return lightness > 0.65 ? '粉色系' : '酒红/红色';
}

interface BrowserFaceDetectorLike {
  detect(image: CanvasImageSource): Promise<Array<{ boundingBox?: DOMRectReadOnly }>>;
}

async function tryDetectAllFacesInBrowser(canvas: HTMLCanvasElement): Promise<DetectedFaceBox[]> {
  if (typeof window === 'undefined') return [];
  const FaceDetectorCtor = (
    window as unknown as { FaceDetector?: new () => BrowserFaceDetectorLike }
  ).FaceDetector;
  if (!FaceDetectorCtor) return [];

  try {
    const detector = new FaceDetectorCtor();
    const faces = await detector.detect(canvas);
    const out: DetectedFaceBox[] = [];
    for (const entry of faces) {
      const box = entry?.boundingBox;
      if (box && box.width > 6 && box.height > 6) {
        out.push({
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function precheckHeaderDimensions(blob: Blob): Promise<void> {
  const headerSlice = blob.slice(0, Math.min(blob.size, 256 * 1024));
  const buf = await headerSlice.arrayBuffer();
  const dims = sniffImageHeaderDimensions(new Uint8Array(buf));
  if (dims) {
    assertSafeSourceDimensions(dims.width, dims.height);
  }
}

async function decodeImageInBrowser(
  blob: Blob,
): Promise<{ source: CanvasImageSource; width: number; height: number; cleanup: () => void }> {
  await precheckHeaderDimensions(blob);

  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(blob);
    } catch {
      throw new Error('无法解码所选图片，请确认文件是有效的 JPG/PNG/WebP 照片');
    }
    try {
      assertSafeSourceDimensions(bitmap.width, bitmap.height);
    } catch (err) {
      bitmap.close();
      throw err;
    }
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      cleanup: () => bitmap.close(),
    };
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法解码所选图片，请更换清晰的 JPG/PNG/WebP 照片'));
      el.src = objectUrl;
    });
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    assertSafeSourceDimensions(width, height);
    return {
      source: img,
      width,
      height,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => {
        if (!blob) {
          reject(new Error('浏览器本地导出图片失败'));
          return;
        }
        resolve(blob);
      },
      type,
      quality,
    );
  });
}

function drawPillRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, width, height, radius);
  } else {
    ctx.rect(x, y, width, height);
  }
  ctx.fill();
}

export function validateLocalImageFile(file: Blob): void {
  if (!ALLOWED_IMAGE_MIMES.has(file.type)) {
    throw new Error('仅支持 JPG、PNG 或 WebP 格式的照片');
  }
  if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
    throw new Error('单张照片大小不能超过 15MB');
  }
}

export async function processLocalAvatarImage(
  file: Blob,
  options: {
    mode: 'L2_BLUR_FACE' | 'L3_FULL_LOCAL';
    maxDimension?: number;
    headMaskRatio?: number;
    overlayTopBand?: boolean;
  },
): Promise<ProcessedLocalImageResult> {
  if (typeof document === 'undefined') {
    throw new Error('本地隐私图片处理仅可在浏览器端执行');
  }

  validateLocalImageFile(file);
  const decoded = await decodeImageInBrowser(file);

  try {
    const target = scaleDimensionsToMax(
      decoded.width,
      decoded.height,
      options.maxDimension ?? 1280,
    );
    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;

    const ctx = canvas.getContext('2d', { willReadFrequently: options.mode === 'L2_BLUR_FACE' });
    if (!ctx) {
      throw new Error('当前浏览器不支持 Canvas 2D 隐私绘图');
    }

    ctx.drawImage(decoded.source, 0, 0, target.width, target.height);

    const appliedRects: MaskRect[] = [];
    let maskStrategy: FaceMaskStrategy = 'none';
    let detectedFaceCount = 0;

    if (options.mode === 'L2_BLUR_FACE') {
      const detectedFaces = await tryDetectAllFacesInBrowser(canvas);
      detectedFaceCount = detectedFaces.length;

      const effectiveRatio = options.headMaskRatio ?? 0.24;
      const plan = computeHeadMaskRects(
        target.width,
        target.height,
        effectiveRatio,
        detectedFaces,
        { overlayTopBand: options.overlayTopBand },
      );
      maskStrategy = plan.strategy;

      const imageData = ctx.getImageData(0, 0, target.width, target.height);
      for (const rawRect of plan.rects) {
        const applied = applyIrreversibleFaceMaskToRgba(
          imageData.data,
          target.width,
          target.height,
          rawRect,
        );
        if (applied.width > 0 && applied.height > 0) {
          appliedRects.push(applied);
        }
      }

      if (appliedRects.length === 0) {
        throw new Error('本地遮脸安全校验未通过：未能生成有效遮罩区域，已拒绝保存原图');
      }

      ctx.putImageData(imageData, 0, 0);

      const primaryRect = appliedRects[0];
      if (primaryRect && primaryRect.width >= 60 && primaryRect.height >= 28) {
        const pillWidth = Math.min(primaryRect.width - 12, 248);
        const pillHeight = 24;
        const pillX = primaryRect.x + (primaryRect.width - pillWidth) / 2;
        const pillY = primaryRect.y + (primaryRect.height - pillHeight) / 2;

        ctx.fillStyle = 'rgba(24, 24, 27, 0.88)';
        drawPillRect(ctx, pillX, pillY, pillWidth, pillHeight, 12);

        ctx.fillStyle = '#FAF8F5';
        ctx.font = 'bold 11px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const ratioPct = Math.round(clamp(effectiveRatio, 0.16, 0.55) * 100);
        let badgeLabel = `顶部 ${ratioPct}% 全宽已遮挡 · 请确认覆盖面部`;
        if (maskStrategy === 'face-detector+top-band') {
          badgeLabel = `已遮挡 ${detectedFaceCount} 处面部 + 顶部 ${ratioPct}% 全宽`;
        } else if (maskStrategy === 'face-detector') {
          badgeLabel = `已自动检测遮挡 ${detectedFaceCount} 处面部`;
        }
        ctx.fillText(badgeLabel, pillX + pillWidth / 2, pillY + pillHeight / 2);
      }
    }

    const blob = await canvasToBlob(canvas, 'image/jpeg', 0.86);
    return {
      blob,
      width: target.width,
      height: target.height,
      maskedRects: appliedRects,
      maskStrategy,
      detectedFaceCount,
    };
  } finally {
    decoded.cleanup();
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('浏览器本地读取图片编码失败'));
      }
    };
    reader.onerror = () => reject(new Error('浏览器本地读取图片编码失败'));
    reader.readAsDataURL(blob);
  });
}

export interface ProcessedGarmentScreenshot {
  dataUrl: string;
  previewBlob: Blob;
  thumbBlob: Blob;
  width: number;
  height: number;
  sizeKb: number;
  dominantColor: string;
}

/**
 * Normalizes a shopping/garment or size-chart screenshot locally in the browser:
 * - Validates MIME, file size (<= 15MB), and header dimensions against decompression bombs.
 * - Paints an opaque white backing (`#FFFFFF`) before drawing so transparent-background PNG product cutouts
 *   do not turn pitch-black when encoded as compact JPEGs.
 * - Produces an inference-ready JPEG Data URL (<= 1280px), a preview Blob, a compact 320px thumbnail Blob
 *   for local IndexedDB history, and a center-region dominant color hint.
 */
export async function processLocalGarmentScreenshot(
  file: Blob,
  options: { maxDimension?: number; extractThumb?: boolean; quality?: number } = {},
): Promise<ProcessedGarmentScreenshot> {
  if (typeof document === 'undefined') {
    throw new Error('本地商品截图压缩仅可在浏览器端执行');
  }
  validateLocalImageFile(file);
  const decoded = await decodeImageInBrowser(file);

  try {
    const target = scaleDimensionsToMax(decoded.width, decoded.height, options.maxDimension ?? 1280);
    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('当前浏览器不支持 Canvas 2D');
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, target.width, target.height);
    ctx.drawImage(decoded.source, 0, 0, target.width, target.height);

    const imageData = ctx.getImageData(0, 0, target.width, target.height);
    const dominantColor = extractDominantColorLabelFromRgba(
      imageData.data,
      target.width,
      target.height,
    );

    const quality = clamp(
      Number.isFinite(options.quality) ? (options.quality as number) : 0.92,
      0.5,
      0.95,
    );
    let previewBlob = await canvasToBlob(canvas, 'image/jpeg', quality);
    // Keep uploaded garment previews safely under the server-side 2 MB image hard limit.
    const MAX_UPLOAD_BLOB_BYTES = 1_900_000;
    for (const q of [0.82, 0.72, 0.62]) {
      if (previewBlob.size <= MAX_UPLOAD_BLOB_BYTES) break;
      previewBlob = await canvasToBlob(canvas, 'image/jpeg', Math.min(quality, q));
    }
    const dataUrl = await blobToDataUrl(previewBlob);

    let thumbBlob = previewBlob;
    if (options.extractThumb !== false) {
      const thumbTarget = scaleDimensionsToMax(decoded.width, decoded.height, 720);
      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = thumbTarget.width;
      thumbCanvas.height = thumbTarget.height;
      const thumbCtx = thumbCanvas.getContext('2d');
      if (thumbCtx) {
        thumbCtx.imageSmoothingEnabled = true;
        thumbCtx.imageSmoothingQuality = 'high';
        thumbCtx.fillStyle = '#FFFFFF';
        thumbCtx.fillRect(0, 0, thumbTarget.width, thumbTarget.height);
        thumbCtx.drawImage(decoded.source, 0, 0, thumbTarget.width, thumbTarget.height);
        thumbBlob = await canvasToBlob(thumbCanvas, 'image/jpeg', 0.9);
      }
    }

    return {
      dataUrl,
      previewBlob,
      thumbBlob,
      width: target.width,
      height: target.height,
      sizeKb: Math.max(1, Math.round(previewBlob.size / 1024)),
      dominantColor,
    };
  } finally {
    decoded.cleanup();
  }
}

export async function processLocalWardrobeThumbnail(
  file: Blob,
): Promise<{ blob: Blob; dominantColor: string }> {
  if (typeof document === 'undefined') {
    throw new Error('本地缩略图处理仅可在浏览器端执行');
  }
  validateLocalImageFile(file);
  const decoded = await decodeImageInBrowser(file);

  try {
    const target = scaleDimensionsToMax(decoded.width, decoded.height, 720);
    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('当前浏览器不支持 Canvas 2D');
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(decoded.source, 0, 0, target.width, target.height);
    const imageData = ctx.getImageData(0, 0, target.width, target.height);
    const dominantColor = extractDominantColorLabelFromRgba(
      imageData.data,
      target.width,
      target.height,
    );
    const blob = await canvasToBlob(canvas, 'image/jpeg', 0.9);

    return { blob, dominantColor };
  } finally {
    decoded.cleanup();
  }
}

const RASTER_IMAGE_DATA_URL_RE = /^data:image\/(?:jpeg|jpg|png|webp);base64,/i;

/**
 * Slims a raster image Data URL purely for try-on API requests in the browser.
 * Does NOT mutate or degrade stored IndexedDB originals or OCR/size-chart screenshots.
 * Safely falls back to returning `dataUrl` unchanged on non-browser environments,
 * non-raster inputs, decoding failures, or when re-encoding would inflate a small image.
 */
export async function compressImageDataUrlForTryOn(
  dataUrl: string,
  options?: { maxDimension?: number; quality?: number },
): Promise<string> {
  if (typeof document === 'undefined') {
    return dataUrl;
  }
  if (typeof dataUrl !== 'string' || !RASTER_IMAGE_DATA_URL_RE.test(dataUrl)) {
    return dataUrl;
  }

  let decoded: { source: CanvasImageSource; width: number; height: number; cleanup: () => void };
  try {
    const response = await fetch(dataUrl);
    if (!response.ok) return dataUrl;
    const blob = await response.blob();
    decoded = await decodeImageInBrowser(blob);
  } catch {
    return dataUrl;
  }

  try {
    const layout = computeTryOnNormalizedCanvasLayout(decoded.width, decoded.height, {
      maxDimension: options?.maxDimension,
    });
    const canvas = document.createElement('canvas');
    canvas.width = layout.canvasWidth;
    canvas.height = layout.canvasHeight;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return dataUrl;
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, layout.canvasWidth, layout.canvasHeight);
    ctx.drawImage(
      decoded.source,
      layout.drawX,
      layout.drawY,
      layout.drawWidth,
      layout.drawHeight,
    );

    const quality = clamp(
      Number.isFinite(options?.quality) ? (options?.quality as number) : TRYON_INPUT_JPEG_QUALITY,
      0.5,
      0.95,
    );
    const blob = await canvasToBlob(canvas, 'image/jpeg', quality);
    const compressedDataUrl = await blobToDataUrl(blob);

    const wasNormalized = layout.wasPadded || layout.wasScaled;
    if (wasNormalized || compressedDataUrl.length < dataUrl.length) {
      return compressedDataUrl;
    }
    return dataUrl;
  } catch {
    return dataUrl;
  } finally {
    decoded.cleanup();
  }
}
