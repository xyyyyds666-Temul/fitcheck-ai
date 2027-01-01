export const POSTER_WIDTH = 1080;
export const POSTER_HEIGHT = 1350;
export const POSTER_LEFT_WIDTH = 675;
export const POSTER_RIGHT_X = 675;
export const POSTER_RIGHT_WIDTH = 405;
export const POSTER_MAX_ITEMS = 5;
export const POSTER_MODE = 'split-lookbook' as const;

export const POSTER_TITLE_MAX_LEN = 24;
export const POSTER_ITEM_NAME_MAX_LEN = 40;
export const POSTER_ITEM_PRICE_MAX_LEN = 20;

export type PosterMode = typeof POSTER_MODE;

export interface PosterGarmentItem {
  slotLabel: string;
  name: string;
  priceYuan: number | null;
  imageUrl: string | null;
}

export interface PosterItemTextOverride {
  name?: string;
  price?: string;
}

export interface PosterEditState {
  title?: string;
  items: Record<string, PosterItemTextOverride>;
}

export interface PosterSplitSlotBox {
  index: number;
  slotTop: number;
  slotHeight: number;
  imgX: number;
  imgY: number;
  imgW: number;
  imgH: number;
  captionX: number;
  captionTop: number;
  captionW: number;
  captionHeight: number;
}

export interface PosterDrawInput {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  title: string;
  personImage: HTMLImageElement | null;
  items: Array<PosterGarmentItem & { image: HTMLImageElement | null }>;
  edits?: PosterEditState;
}

const SERIF_STACK =
  '"Cormorant Garamond", "Playfair Display", "Noto Serif SC", "Songti SC", "STSong", Georgia, serif';

const DISPLAY_STACK =
  '"Playfair Display", "Cormorant Garamond", "Noto Serif SC", "Songti SC", "STSong", Georgia, serif';

const SANS_STACK =
  '"Inter", "DM Sans", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

const ALLOWED_ITEM_KEYS = new Set(['0', '1', '2', '3', '4']);

const RIGHT_PADDING_X = 32;
const RIGHT_CONTENT_X = POSTER_RIGHT_X + RIGHT_PADDING_X; // 707
const RIGHT_CONTENT_W = POSTER_RIGHT_WIDTH - RIGHT_PADDING_X * 2; // 341
const RIGHT_AREA_TOP = 148;
const RIGHT_AREA_BOTTOM = 1314;

interface SlotPreset {
  slotHeight: number;
  gap: number;
  captionHeight: number;
  captionGap: number;
}

const SPLIT_SLOT_PRESETS: Record<number, SlotPreset> = {
  1: { slotHeight: 520, gap: 0, captionHeight: 64, captionGap: 12 },
  2: { slotHeight: 448, gap: 40, captionHeight: 60, captionGap: 12 },
  3: { slotHeight: 342, gap: 28, captionHeight: 58, captionGap: 12 },
  4: { slotHeight: 266, gap: 20, captionHeight: 54, captionGap: 10 },
  5: { slotHeight: 214, gap: 16, captionHeight: 50, captionGap: 8 },
};

/**
 * Slices a string by Unicode code points so Emoji surrogate pairs are never split.
 */
export function sliceCodePoints(text: string, maxLen: number): string {
  if (!text || maxLen <= 0) return '';
  const codePoints = Array.from(text);
  if (codePoints.length <= maxLen) return text;
  return codePoints.slice(0, maxLen).join('');
}

/**
 * Computes non-overlapping right-column image + caption slot boxes for 0..5 garments.
 * All returned rectangles lie strictly within x ∈ [707, 1048] and y ∈ [148, 1314].
 */
export function getSplitLookbookSlots(itemsCount: number): PosterSplitSlotBox[] {
  const safeCount = Math.max(0, Math.min(POSTER_MAX_ITEMS, Math.floor(itemsCount)));
  if (safeCount === 0) return [];

  const preset = SPLIT_SLOT_PRESETS[safeCount] ?? SPLIT_SLOT_PRESETS[POSTER_MAX_ITEMS];
  const areaHeight = RIGHT_AREA_BOTTOM - RIGHT_AREA_TOP;
  const totalHeight = preset.slotHeight * safeCount + preset.gap * (safeCount - 1);
  const startTop = RIGHT_AREA_TOP + Math.max(0, Math.floor((areaHeight - totalHeight) / 2));

  const boxes: PosterSplitSlotBox[] = [];
  for (let i = 0; i < safeCount; i += 1) {
    const slotTop = startTop + i * (preset.slotHeight + preset.gap);
    const imgH = Math.max(1, preset.slotHeight - preset.captionHeight - preset.captionGap);
    const captionTop = slotTop + imgH + preset.captionGap;
    boxes.push({
      index: i,
      slotTop,
      slotHeight: preset.slotHeight,
      imgX: RIGHT_CONTENT_X,
      imgY: slotTop,
      imgW: RIGHT_CONTENT_W,
      imgH,
      captionX: RIGHT_CONTENT_X,
      captionTop,
      captionW: RIGHT_CONTENT_W,
      captionHeight: preset.captionHeight,
    });
  }
  return boxes;
}

/**
 * Detects auto-generated hash / camera / clipboard garment filenames like
 * `75de9a66129224...`, `IMG_2025`, `download`, `screenshot_...`, `wx_camera_...`.
 */
export function isOpaqueGarmentFilename(name: string): boolean {
  const clean = name.trim();
  if (!clean) return true;
  if (/^(download|image|photo|pic|untitled|temp|paste|clipboard)(\s*\(\d+\)|\d*)?$/i.test(clean)) {
    return true;
  }
  if (/^(img|dsc|screenshot|wx_camera|mmexport|cache)[-_0-9a-z]+$/i.test(clean)) {
    return true;
  }
  if (/^[0-9a-f]{8,}$/i.test(clean)) {
    return true;
  }
  if (/^\d{6,}$/.test(clean)) {
    return true;
  }
  return false;
}

export function formatPosterPrice(priceYuan: number | null | undefined): string {
  if (priceYuan === null || priceYuan === undefined || !Number.isFinite(priceYuan) || priceYuan <= 0) {
    return '待填价格';
  }
  const cents = Math.round(priceYuan * 100);
  if (cents <= 0) return '待填价格';
  if (cents % 100 === 0) return `¥ ${cents / 100}`;
  const formatted = (cents / 100).toFixed(2).replace(/0$/, '');
  return `¥ ${formatted}`;
}

export function formatPosterPriceOptional(priceYuan: number | null | undefined): string {
  if (priceYuan === null || priceYuan === undefined || !Number.isFinite(priceYuan) || priceYuan <= 0) {
    return '';
  }
  const cents = Math.round(priceYuan * 100);
  if (cents <= 0) return '';
  if (cents % 100 === 0) return `¥ ${cents / 100}`;
  const formatted = (cents / 100).toFixed(2).replace(/0$/, '');
  return `¥ ${formatted}`;
}

export function calculatePosterTotalCents(items: PosterGarmentItem[]): number {
  return items.reduce((sum, item) => {
    if (item.priceYuan === null || !Number.isFinite(item.priceYuan) || item.priceYuan <= 0) {
      return sum;
    }
    return sum + Math.round(item.priceYuan * 100);
  }, 0);
}

export function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  const clean = text.trim();
  if (!clean) return '';
  if (ctx.measureText(clean).width <= maxWidth) return clean;
  const codePoints = Array.from(clean);
  while (codePoints.length > 1 && ctx.measureText(`${codePoints.join('')}…`).width > maxWidth) {
    codePoints.pop();
  }
  return `${codePoints.join('')}…`;
}

export function getDefaultPosterItemName(item: PosterGarmentItem): string {
  const clean = (item.name || '').trim();
  if (clean && !isOpaqueGarmentFilename(clean)) {
    return sliceCodePoints(clean, POSTER_ITEM_NAME_MAX_LEN);
  }
  const fallback = (item.slotLabel || '').trim() || '单品';
  return sliceCodePoints(fallback, POSTER_ITEM_NAME_MAX_LEN);
}

export function getDefaultPosterItemPrice(item: PosterGarmentItem): string {
  return formatPosterPriceOptional(item.priceYuan);
}

export function resolvePosterItemCaption(
  item: PosterGarmentItem,
  index: number,
  edits?: PosterEditState,
): { name: string; price: string } {
  const key = String(index);
  const override =
    edits?.items && Object.prototype.hasOwnProperty.call(edits.items, key)
      ? edits.items[key]
      : undefined;

  const name =
    typeof override?.name === 'string'
      ? sliceCodePoints(override.name, POSTER_ITEM_NAME_MAX_LEN).trim()
      : getDefaultPosterItemName(item);

  const price =
    typeof override?.price === 'string'
      ? sliceCodePoints(override.price, POSTER_ITEM_PRICE_MAX_LEN).trim()
      : getDefaultPosterItemPrice(item);

  return { name, price };
}

export function buildPosterEditStorageKey(userId: string, outfitKey: string): string {
  const safeUserId = (userId || 'anon').trim() || 'anon';
  const safeOutfitKey = (outfitKey || 'empty').trim() || 'empty';
  return `fitcheck:${safeUserId}:poster-edits:${POSTER_MODE}:${safeOutfitKey}`;
}

export function normalizePosterEditState(raw: unknown): PosterEditState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  let title: string | undefined;
  if (Object.prototype.hasOwnProperty.call(obj, 'title') && typeof obj.title === 'string') {
    title = sliceCodePoints(obj.title, POSTER_TITLE_MAX_LEN);
  }

  const items: Record<string, PosterItemTextOverride> = {};
  if (
    Object.prototype.hasOwnProperty.call(obj, 'items') &&
    obj.items &&
    typeof obj.items === 'object' &&
    !Array.isArray(obj.items)
  ) {
    const rawItems = obj.items as Record<string, unknown>;
    for (const key of Object.keys(rawItems)) {
      if (!ALLOWED_ITEM_KEYS.has(key)) continue;
      const entry = rawItems[key];
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const entryObj = entry as Record<string, unknown>;
      const cleaned: PosterItemTextOverride = {};
      if (Object.prototype.hasOwnProperty.call(entryObj, 'name') && typeof entryObj.name === 'string') {
        cleaned.name = sliceCodePoints(entryObj.name, POSTER_ITEM_NAME_MAX_LEN);
      }
      if (Object.prototype.hasOwnProperty.call(entryObj, 'price') && typeof entryObj.price === 'string') {
        cleaned.price = sliceCodePoints(entryObj.price, POSTER_ITEM_PRICE_MAX_LEN);
      }
      if (cleaned.name !== undefined || cleaned.price !== undefined) {
        items[key] = cleaned;
      }
    }
  }

  if (title !== undefined) {
    return { title, items };
  }
  return { items };
}

// =============================================================================
// High-Quality Image Drawing Helpers (NO cutout, NO stickers)
// =============================================================================

function getSourceDims(source: HTMLImageElement | HTMLCanvasElement): { w: number; h: number } {
  if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement) {
    return { w: source.naturalWidth || source.width || 0, h: source.naturalHeight || source.height || 0 };
  }
  return { w: source.width || 0, h: source.height || 0 };
}

function drawSourceCover(
  ctx: CanvasRenderingContext2D,
  source: HTMLImageElement | HTMLCanvasElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  verticalBias = 0.2,
) {
  const { w: iw, h: ih } = getSourceDims(source);
  if (!iw || !ih) return;
  const scale = Math.max(dw / iw, dh / ih);
  const sw = dw / scale;
  const sh = dh / scale;
  const sx = (iw - sw) / 2;
  const sy = Math.max(0, Math.min(ih - sh, (ih - sh) * verticalBias));
  ctx.drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh);
}

const crispDownsampleCache = new WeakMap<
  HTMLImageElement | HTMLCanvasElement,
  Map<string, HTMLCanvasElement>
>();

/**
 * Progressive halving downsampler for crisp garment rendering on Canvas.
 * Avoids blurry/aliased single-pass drawImage when scaling large photos down by > 2x.
 */
function drawCrispSourceContain(
  ctx: CanvasRenderingContext2D,
  source: HTMLImageElement | HTMLCanvasElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  alignBottom = false,
): { rx: number; ry: number; rw: number; rh: number } | null {
  const { w: iw, h: ih } = getSourceDims(source);
  if (!iw || !ih || dw <= 0 || dh <= 0) return null;
  const scale = Math.min(dw / iw, dh / ih);
  const rw = iw * scale;
  const rh = ih * scale;
  const rx = dx + (dw - rw) / 2;
  const ry = alignBottom ? dy + (dh - rh) : dy + (dh - rh) / 2;

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const targetW = Math.max(1, Math.round(rw));
  const targetH = Math.max(1, Math.round(rh));
  const needsProgressive =
    typeof document !== 'undefined' && (iw > targetW * 2 || ih > targetH * 2);

  if (!needsProgressive) {
    ctx.drawImage(source, rx, ry, rw, rh);
    ctx.restore();
    return { rx, ry, rw, rh };
  }

  const cacheKey = `${targetW}x${targetH}`;
  let bucket = crispDownsampleCache.get(source);
  if (!bucket) {
    bucket = new Map();
    crispDownsampleCache.set(source, bucket);
  }
  let resampled = bucket.get(cacheKey);
  if (!resampled) {
    let curSource: HTMLImageElement | HTMLCanvasElement = source;
    let cw = iw;
    let ch = ih;
    while (cw / 2 > targetW * 1.15 && ch / 2 > targetH * 1.15) {
      const nw = Math.max(targetW, Math.round(cw / 2));
      const nh = Math.max(targetH, Math.round(ch / 2));
      const stepCanvas = document.createElement('canvas');
      stepCanvas.width = nw;
      stepCanvas.height = nh;
      const stepCtx = stepCanvas.getContext('2d');
      if (!stepCtx) break;
      stepCtx.imageSmoothingEnabled = true;
      stepCtx.imageSmoothingQuality = 'high';
      stepCtx.drawImage(curSource, 0, 0, nw, nh);
      curSource = stepCanvas;
      cw = nw;
      ch = nh;
    }

    const finalCanvas = document.createElement('canvas');
    finalCanvas.width = targetW;
    finalCanvas.height = targetH;
    const finalCtx = finalCanvas.getContext('2d');
    if (finalCtx) {
      finalCtx.imageSmoothingEnabled = true;
      finalCtx.imageSmoothingQuality = 'high';
      finalCtx.drawImage(curSource, 0, 0, targetW, targetH);
      resampled = finalCanvas;
      bucket.set(cacheKey, resampled);
    }
  }

  ctx.drawImage(resampled ?? source, rx, ry, rw, rh);
  ctx.restore();
  return { rx, ry, rw, rh };
}

// =============================================================================
// Single-Mode Split Lookbook Renderer
// =============================================================================

export function drawOutfitPoster(input: PosterDrawInput): void {
  const { ctx, width, height, title, personImage, items, edits } = input;
  const leftW = Math.round((width * POSTER_LEFT_WIDTH) / POSTER_WIDTH);
  const rightX = leftW;
  const rightW = width - leftW;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, width, height);

  // Left panel: full-bleed original portrait / try-on image (no cutout)
  ctx.save();
  ctx.fillStyle = '#f3f1ed';
  ctx.fillRect(0, 0, leftW, height);
  if (personImage) {
    ctx.beginPath();
    ctx.rect(0, 0, leftW, height);
    ctx.clip();
    drawSourceCover(ctx, personImage, 0, 0, leftW, height, 0.2);
  } else {
    ctx.fillStyle = '#a8a29e';
    ctx.font = `500 26px ${SANS_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('暂无试穿人物图', leftW / 2, height / 2);
  }
  ctx.restore();

  // Right panel: pure white editorial garment column (no cutout)
  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(rightX, 0, rightW, height);

  // Editable top display title
  const rawTitle = edits?.title !== undefined ? edits.title : title;
  const effectiveTitle = sliceCodePoints(rawTitle, POSTER_TITLE_MAX_LEN).trim();
  if (effectiveTitle) {
    ctx.save();
    ctx.fillStyle = '#141210';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const maxTitleW = rightW - RIGHT_PADDING_X * 2;
    let fontSize = 46;
    ctx.font = `700 ${fontSize}px ${DISPLAY_STACK}`;
    while (fontSize > 28 && ctx.measureText(effectiveTitle).width > maxTitleW) {
      fontSize -= 2;
      ctx.font = `700 ${fontSize}px ${DISPLAY_STACK}`;
    }
    const fittedTitle = truncateText(ctx, effectiveTitle, maxTitleW);
    ctx.fillText(fittedTitle, rightX + rightW / 2, 86);
    ctx.restore();
  }

  // Right column garments (up to 5 items)
  const visibleItems = items.slice(0, POSTER_MAX_ITEMS);
  if (visibleItems.length === 0) {
    ctx.fillStyle = '#a8a29e';
    ctx.font = `500 20px ${SANS_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('请先添加穿搭单品', rightX + rightW / 2, height / 2 - 14);
    ctx.font = `400 16px ${SANS_STACK}`;
    ctx.fillStyle = '#b6b0a8';
    ctx.fillText('支持 1～5 件单品原图直出', rightX + rightW / 2, height / 2 + 20);
  } else {
    const slots = getSplitLookbookSlots(visibleItems.length);
    const isCompact = visibleItems.length >= 5;
    const nameFontSize = isCompact ? 16 : 18;
    const priceFontSize = isCompact ? 14 : 16;
    const lineGap = isCompact ? 20 : 24;

    slots.forEach((slot) => {
      const item = visibleItems[slot.index];
      if (!item) return;

      let renderedBottom = slot.imgY + slot.imgH;
      if (item.image) {
        const drawn = drawCrispSourceContain(
          ctx,
          item.image,
          slot.imgX,
          slot.imgY,
          slot.imgW,
          slot.imgH,
          false,
        );
        if (drawn) {
          renderedBottom = drawn.ry + drawn.rh;
        }
      } else {
        ctx.save();
        ctx.fillStyle = '#f7f6f4';
        ctx.fillRect(slot.imgX + 18, slot.imgY + 6, slot.imgW - 36, Math.max(1, slot.imgH - 12));
        ctx.fillStyle = '#a8a29e';
        ctx.font = `500 18px ${SANS_STACK}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(item.slotLabel, slot.imgX + slot.imgW / 2, slot.imgY + slot.imgH / 2);
        ctx.restore();
      }

      // Centered two-line caption: 衣服名字 + 价格
      const { name, price } = resolvePosterItemCaption(item, slot.index, edits);
      const maxCaptionY = slot.slotTop + slot.slotHeight - (isCompact ? 16 : 20);
      const captionStartY = Math.min(maxCaptionY, Math.min(slot.captionTop, renderedBottom + 10));
      const centerX = slot.captionX + slot.captionW / 2;

      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';

      let nextY = captionStartY;
      if (name) {
        ctx.fillStyle = '#1c1917';
        ctx.font = `600 ${nameFontSize}px ${SERIF_STACK}`;
        ctx.fillText(truncateText(ctx, name, slot.captionW), centerX, nextY);
        nextY += lineGap;
      }

      if (price) {
        const clampedPriceY = Math.min(nextY, slot.slotTop + slot.slotHeight - priceFontSize);
        ctx.fillStyle = '#57534e';
        ctx.font = `500 ${priceFontSize}px ${SERIF_STACK}`;
        ctx.fillText(truncateText(ctx, price, slot.captionW), centerX, clampedPriceY);
      }

      ctx.restore();
    });
  }

  ctx.restore();
}

export function loadImageElement(src: string | null): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export interface SavePosterResult {
  method: 'share' | 'download' | 'longpress' | 'cancelled';
  message: string;
}

export function isLikelyMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

export async function savePosterBlob(blob: Blob, filename: string): Promise<SavePosterResult> {
  const isMobile = isLikelyMobileDevice();

  if (
    isMobile &&
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof File !== 'undefined'
  ) {
    try {
      const file = new File([blob], filename, { type: 'image/png' });
      const canShare =
        typeof navigator.canShare !== 'function' || navigator.canShare({ files: [file] });
      if (canShare) {
        await navigator.share({ files: [file], title: 'FitCheck 穿搭海报' });
        return { method: 'share', message: '已唤起系统分享，点击「存储图像」即可保存到相册。' };
      }
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'AbortError') {
        return { method: 'cancelled', message: '已取消分享；你也可以长按上方海报图片保存到相册。' };
      }
    }
  }

  const isWeChat =
    typeof navigator !== 'undefined' && /MicroMessenger/i.test(navigator.userAgent);
  const isMobileWeChat = isMobile && isWeChat;
  if (!isMobileWeChat && typeof document !== 'undefined' && typeof URL !== 'undefined') {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    return {
      method: 'download',
      message: isMobile
        ? '已触发海报下载；如未进入相册，可长按上方图片直接保存。'
        : '海报已保存到本机下载文件夹。',
    };
  }

  return {
    method: 'longpress',
    message: '请长按上方海报图片，在菜单中选择「保存到相册」。',
  };
}
