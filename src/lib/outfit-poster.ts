import { createDieCutStickerCanvas } from './poster-cutout.ts';

export type PosterThemeId = 'editorial-pink' | 'sky-scrapbook' | 'kraft-lookbook';

export type PosterPortraitMode = 'cutout' | 'original';

export interface PosterTheme {
  id: PosterThemeId;
  label: string;
  subtitle: string;
  swatch: string;
  swatchSecondary: string;
  canvasBg: string;
  titleColor: string;
  accentColor: string;
  inkColor: string;
  outlineColor: string;
}

export const POSTER_THEMES: Record<PosterThemeId, PosterTheme> = {
  'editorial-pink': {
    id: 'editorial-pink',
    label: '粉樱杂志',
    subtitle: '棉纸粉边拼贴',
    swatch: '#f2b6c6',
    swatchSecondary: '#faf7f2',
    canvasBg: '#faf7f2',
    titleColor: '#1e1b1b',
    accentColor: '#9e5a6c',
    inkColor: '#1f1c1c',
    outlineColor: '#f5bfd0',
  },
  'sky-scrapbook': {
    id: 'sky-scrapbook',
    label: '天空手账',
    subtitle: '活页胶带拍立得',
    swatch: '#b9d2f4',
    swatchSecondary: '#fcfcfc',
    canvasBg: '#b9d2f4',
    titleColor: '#1e1c1a',
    accentColor: '#5c7da8',
    inkColor: '#1e1c1a',
    outlineColor: '#ffffff',
  },
  'kraft-lookbook': {
    id: 'kraft-lookbook',
    label: '牛皮纸图鉴',
    subtitle: '蕾丝票夹画册',
    swatch: '#c6ae95',
    swatchSecondary: '#fcf9f3',
    canvasBg: '#fcf9f3',
    titleColor: '#1e1b18',
    accentColor: '#7b6248',
    inkColor: '#24201c',
    outlineColor: '#ffffff',
  },
};

export const POSTER_THEME_LIST: PosterTheme[] = [
  POSTER_THEMES['editorial-pink'],
  POSTER_THEMES['sky-scrapbook'],
  POSTER_THEMES['kraft-lookbook'],
];

export interface PosterGarmentItem {
  slotLabel: string;
  name: string;
  priceYuan: number | null;
  imageUrl: string | null;
}

export interface PosterDrawInput {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  theme: PosterTheme;
  lookLabel: string;
  personImage: HTMLImageElement | null;
  personCutoutCanvas?: HTMLCanvasElement | null;
  portraitMode: PosterPortraitMode;
  items: Array<PosterGarmentItem & { image: HTMLImageElement | null }>;
  layout?: PosterLayoutState;
}

export const POSTER_WIDTH = 1080;
export const POSTER_HEIGHT = 1350;

export const HERO_FACE_SAFE_ZONE = {
  x: 382,
  y: 300,
  w: 292,
  h: 242,
} as const;

export type PosterElementKind =
  | 'hero-frame'
  | 'person'
  | 'garment'
  | 'callout'
  | 'caption'
  | 'header-tape'
  | 'footer-signature'
  | 'total';

export interface PosterElementBox {
  id: string;
  kind: PosterElementKind;
  label: string;
  itemIndex?: number;
  x: number;
  y: number;
  w: number;
  h: number;
  angle: number; // radians
}

export interface PosterElementOffset {
  dx: number;
  dy: number;
}

export interface PosterLayoutState {
  offsets: Record<string, PosterElementOffset>;
  zOrder: string[];
  locked: boolean;
  textOverrides?: Record<string, string>;
}

const SERIF_STACK =
  '"Cormorant Garamond", "Playfair Display", "Noto Serif SC", "Songti SC", "STSong", Georgia, serif';

const SCRIPT_STACK =
  '"Caveat", "Snell Roundhand", "Bradley Hand", "Kaiti SC", "STKaiti", cursive';

const MARKER_STACK =
  '"Shantell Sans", "Marker Felt", "Comic Neue", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

const SANS_STACK =
  '"Inter", "DM Sans", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

const DEG = Math.PI / 180;

interface RawRectSpec {
  x: number;
  y: number;
  w: number;
  h: number;
  deg: number;
}

const EDITORIAL_PINK_GARMENTS: Record<number, RawRectSpec[]> = {
  0: [],
  1: [{ x: 704, y: 58, w: 324, h: 304, deg: 2 }],
  2: [
    { x: 704, y: 58, w: 324, h: 304, deg: 2 },
    { x: 64, y: 904, w: 438, h: 296, deg: -3 },
  ],
  3: [
    { x: 704, y: 58, w: 316, h: 296, deg: 2 },
    { x: 64, y: 926, w: 408, h: 276, deg: -3 },
    { x: 68, y: 240, w: 224, h: 214, deg: -4 },
  ],
  4: [
    { x: 722, y: 56, w: 298, h: 280, deg: 2 },
    { x: 62, y: 956, w: 360, h: 250, deg: -3 },
    { x: 62, y: 232, w: 206, h: 200, deg: -4 },
    { x: 66, y: 672, w: 212, h: 204, deg: 3 },
  ],
  5: [
    { x: 732, y: 52, w: 286, h: 268, deg: 2 },
    { x: 58, y: 976, w: 318, h: 230, deg: -3 },
    { x: 58, y: 224, w: 198, h: 192, deg: -4 },
    { x: 60, y: 676, w: 198, h: 192, deg: 3 },
    { x: 338, y: 1084, w: 168, h: 168, deg: -2 },
  ],
};

const SKY_SCRAPBOOK_GARMENTS: Record<number, RawRectSpec[]> = {
  0: [],
  1: [{ x: 136, y: 176, w: 260, h: 298, deg: -6 }],
  2: [
    { x: 136, y: 176, w: 260, h: 298, deg: -6 },
    { x: 704, y: 316, w: 246, h: 282, deg: 5 },
  ],
  3: [
    { x: 136, y: 176, w: 260, h: 298, deg: -6 },
    { x: 704, y: 316, w: 246, h: 282, deg: 5 },
    { x: 722, y: 668, w: 232, h: 268, deg: 3 },
  ],
  4: [
    { x: 136, y: 168, w: 248, h: 284, deg: -6 },
    { x: 714, y: 296, w: 236, h: 270, deg: 5 },
    { x: 726, y: 650, w: 224, h: 258, deg: 3 },
    { x: 132, y: 578, w: 212, h: 244, deg: -4 },
  ],
  5: [
    { x: 134, y: 158, w: 234, h: 268, deg: -6 },
    { x: 720, y: 268, w: 222, h: 254, deg: 5 },
    { x: 728, y: 622, w: 214, h: 246, deg: 3 },
    { x: 130, y: 536, w: 200, h: 230, deg: -4 },
    { x: 148, y: 864, w: 194, h: 224, deg: 4 },
  ],
};

const SKY_SCRAPBOOK_CALLOUTS: Record<number, RawRectSpec[]> = {
  0: [],
  1: [{ x: 186, y: 526, w: 168, h: 64, deg: -3 }],
  2: [
    { x: 186, y: 526, w: 168, h: 64, deg: -3 },
    { x: 732, y: 628, w: 172, h: 64, deg: 2 },
  ],
  3: [
    { x: 194, y: 512, w: 166, h: 64, deg: -3 },
    { x: 742, y: 610, w: 168, h: 60, deg: 2 },
    { x: 748, y: 958, w: 174, h: 62, deg: 1 },
  ],
  4: [
    { x: 194, y: 476, w: 164, h: 58, deg: -3 },
    { x: 744, y: 580, w: 166, h: 58, deg: 2 },
    { x: 752, y: 930, w: 172, h: 60, deg: 1 },
    { x: 156, y: 856, w: 164, h: 58, deg: -2 },
  ],
  5: [
    { x: 192, y: 444, w: 162, h: 56, deg: -3 },
    { x: 746, y: 538, w: 164, h: 56, deg: 2 },
    { x: 752, y: 886, w: 168, h: 56, deg: 1 },
    { x: 152, y: 782, w: 158, h: 56, deg: -2 },
    { x: 366, y: 1126, w: 168, h: 56, deg: 0 },
  ],
};

const KRAFT_LOOKBOOK_GARMENTS: Record<number, RawRectSpec[]> = {
  0: [],
  1: [{ x: 562, y: 344, w: 304, h: 360, deg: 0 }],
  2: [
    { x: 562, y: 302, w: 300, h: 310, deg: 0 },
    { x: 562, y: 656, w: 300, h: 310, deg: 0 },
  ],
  3: [
    { x: 564, y: 286, w: 294, h: 232, deg: 0 },
    { x: 564, y: 540, w: 294, h: 232, deg: 0 },
    { x: 564, y: 794, w: 294, h: 214, deg: 0 },
  ],
  4: [
    { x: 564, y: 282, w: 294, h: 214, deg: 0 },
    { x: 564, y: 514, w: 294, h: 208, deg: 0 },
    { x: 548, y: 742, w: 316, h: 134, deg: 0 },
    { x: 560, y: 892, w: 302, h: 168, deg: 0 },
  ],
  5: [
    { x: 548, y: 294, w: 174, h: 224, deg: 0 },
    { x: 736, y: 294, w: 174, h: 224, deg: 0 },
    { x: 548, y: 544, w: 174, h: 224, deg: 0 },
    { x: 736, y: 544, w: 174, h: 224, deg: 0 },
    { x: 642, y: 794, w: 174, h: 214, deg: 0 },
  ],
};

/**
 * Returns the bottom-locked draggable element ID for each template so dragging
 * the base photo/person never buries foreground garment stickers or labels.
 */
export function getLockedBottomElementId(templateId: PosterThemeId): string {
  return templateId === 'editorial-pink' ? 'hero-frame' : 'person';
}

export function getDefaultPosterBoxes(
  itemsCount: number,
  itemLabels?: string[],
  templateId: PosterThemeId = 'editorial-pink',
): PosterElementBox[] {
  const safeCount = Math.max(0, Math.min(5, Math.floor(itemsCount)));

  if (templateId === 'sky-scrapbook') {
    const garments = SKY_SCRAPBOOK_GARMENTS[safeCount] ?? [];
    const callouts = SKY_SCRAPBOOK_CALLOUTS[safeCount] ?? [];
    const boxes: PosterElementBox[] = [
      {
        id: 'person',
        kind: 'person',
        label: '人物立绘',
        x: 315,
        y: 158,
        w: 450,
        h: 984,
        angle: 0,
      },
    ];

    garments.forEach((g, idx) => {
      const label = itemLabels?.[idx]?.trim() || `单品 ${idx + 1}`;
      boxes.push({
        id: `garment-${idx}`,
        kind: 'garment',
        label: `${label}拍立得`,
        itemIndex: idx,
        x: g.x,
        y: g.y,
        w: g.w,
        h: g.h,
        angle: g.deg * DEG,
      });
    });

    callouts.forEach((c, idx) => {
      const label = itemLabels?.[idx]?.trim() || `单品 ${idx + 1}`;
      boxes.push({
        id: `callout-${idx}`,
        kind: 'callout',
        label: `${label}标注`,
        itemIndex: idx,
        x: c.x,
        y: c.y,
        w: c.w,
        h: c.h,
        angle: c.deg * DEG,
      });
    });

    boxes.push({
      id: 'total',
      kind: 'total',
      label: '总价便签',
      x: 762,
      y: 1092,
      w: 176,
      h: 72,
      angle: -2 * DEG,
    });

    return boxes;
  }

  if (templateId === 'kraft-lookbook') {
    const garments = KRAFT_LOOKBOOK_GARMENTS[safeCount] ?? [];
    const boxes: PosterElementBox[] = [
      {
        id: 'person',
        kind: 'person',
        label: '人物立绘',
        x: 68,
        y: 12,
        w: 484,
        h: 980,
        angle: 0,
      },
    ];

    garments.forEach((g, idx) => {
      const label = itemLabels?.[idx]?.trim() || `单品 ${idx + 1}`;
      boxes.push({
        id: `garment-${idx}`,
        kind: 'garment',
        label: `${idx + 1}. ${label}`,
        itemIndex: idx,
        x: g.x,
        y: g.y,
        w: g.w,
        h: g.h,
        angle: g.deg * DEG,
      });
    });

    boxes.push({
      id: 'header-tape',
      kind: 'header-tape',
      label: '标题便签',
      x: 536,
      y: 172,
      w: 486,
      h: 86,
      angle: -0.8 * DEG,
    });

    boxes.push({
      id: 'footer-signature',
      kind: 'footer-signature',
      label: '底部签名',
      x: 216,
      y: 1152,
      w: 648,
      h: 148,
      angle: 0,
    });

    return boxes;
  }

  // Default: editorial-pink
  const garments = EDITORIAL_PINK_GARMENTS[safeCount] ?? [];
  const boxes: PosterElementBox[] = [
    {
      id: 'hero-frame',
      kind: 'hero-frame',
      label: '主图原照框',
      x: 162,
      y: 214,
      w: 732,
      h: 864,
      angle: 0,
    },
  ];

  garments.forEach((g, idx) => {
    const label = itemLabels?.[idx]?.trim() || `单品 ${idx + 1}`;
    boxes.push({
      id: `garment-${idx}`,
      kind: 'garment',
      label: `${label}贴纸`,
      itemIndex: idx,
      x: g.x,
      y: g.y,
      w: g.w,
      h: g.h,
      angle: g.deg * DEG,
    });
  });

  boxes.push({
    id: 'person',
    kind: 'person',
    label: '前景人物贴纸',
    x: 726,
    y: 472,
    w: 308,
    h: 832,
    angle: 0,
  });

  boxes.push({
    id: 'caption-top',
    kind: 'caption',
    label: '顶部主标题',
    x: 278,
    y: 124,
    w: 460,
    h: 64,
    angle: 0,
  });

  boxes.push({
    id: 'caption-bottom',
    kind: 'caption',
    label: '底部副标题',
    x: 512,
    y: 1108,
    w: 220,
    h: 124,
    angle: 0,
  });

  return boxes;
}

export function getRotatedBoundingBox(box: {
  x: number;
  y: number;
  w: number;
  h: number;
  angle: number;
}): { minX: number; minY: number; maxX: number; maxY: number } {
  const cos = Math.abs(Math.cos(box.angle));
  const sin = Math.abs(Math.sin(box.angle));
  const halfW = (box.w * cos + box.h * sin) / 2;
  const halfH = (box.w * sin + box.h * cos) / 2;
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  return {
    minX: cx - halfW,
    minY: cy - halfH,
    maxX: cx + halfW,
    maxY: cy + halfH,
  };
}

export function clampPosterOffset(
  box: Pick<PosterElementBox, 'x' | 'y' | 'w' | 'h'>,
  offset: PosterElementOffset,
  width = POSTER_WIDTH,
  height = POSTER_HEIGHT,
): PosterElementOffset {
  const minVisible = 64;
  const rawDx = Number.isFinite(offset.dx) ? offset.dx : 0;
  const rawDy = Number.isFinite(offset.dy) ? offset.dy : 0;
  const minX = -box.w + minVisible;
  const maxX = width - minVisible;
  const minY = 80 - box.h + minVisible;
  const maxY = height - minVisible;
  const clampedX = Math.max(minX, Math.min(maxX, box.x + rawDx));
  const clampedY = Math.max(minY, Math.min(maxY, box.y + rawDy));
  return {
    dx: Math.round((clampedX - box.x) * 10) / 10,
    dy: Math.round((clampedY - box.y) * 10) / 10,
  };
}

export function resolvePosterZOrder(defaultIds: string[], customZOrder?: string[]): string[] {
  const allowed = new Set(defaultIds);
  const seen = new Set<string>();
  const ordered: string[] = [];
  if (Array.isArray(customZOrder)) {
    for (const id of customZOrder) {
      if (allowed.has(id) && !seen.has(id)) {
        seen.add(id);
        ordered.push(id);
      }
    }
  }
  for (const id of defaultIds) {
    if (!seen.has(id)) {
      seen.add(id);
      ordered.push(id);
    }
  }
  return ordered;
}

export function enforceBottomLayer(order: string[], lockedBottomId: string): string[] {
  if (!order.includes(lockedBottomId)) return order;
  return [lockedBottomId, ...order.filter((id) => id !== lockedBottomId)];
}

export function normalizePosterLayoutState(raw: unknown): PosterLayoutState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const offsets: Record<string, PosterElementOffset> = {};
  if (obj.offsets && typeof obj.offsets === 'object' && !Array.isArray(obj.offsets)) {
    for (const [key, val] of Object.entries(obj.offsets as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue;
      const dx = (val as Record<string, unknown>).dx;
      const dy = (val as Record<string, unknown>).dy;
      if (typeof dx === 'number' && Number.isFinite(dx) && typeof dy === 'number' && Number.isFinite(dy)) {
        offsets[key] = { dx, dy };
      }
    }
  }
  const zOrder = Array.isArray(obj.zOrder)
    ? obj.zOrder.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];
  const locked = Boolean(obj.locked);

  let textOverrides: Record<string, string> | undefined;
  if (obj.textOverrides && typeof obj.textOverrides === 'object' && !Array.isArray(obj.textOverrides)) {
    const cleaned: Record<string, string> = {};
    for (const [key, val] of Object.entries(obj.textOverrides as Record<string, unknown>)) {
      if (key.length > 0 && typeof val === 'string') {
        cleaned[key] = val.slice(0, 60);
      }
    }
    if (Object.keys(cleaned).length > 0) {
      textOverrides = cleaned;
    }
  }

  return textOverrides ? { offsets, zOrder, locked, textOverrides } : { offsets, zOrder, locked };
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

/**
 * Resolves the smart default caption/price text for any editable poster element:
 * - When an item has a valid price, automatically surfaces the price (e.g. `1. ¥199`).
 * - When an item has no price and its name is an opaque hash filename, falls back to slotLabel.
 */
export function getDefaultPosterElementText(
  elementId: string,
  templateId: PosterThemeId,
  items: PosterGarmentItem[],
  lookLabel = 'LOOK 01',
): string {
  const visibleItems = items.slice(0, 5);
  const totalCents = calculatePosterTotalCents(items);

  if (elementId.startsWith('garment-')) {
    const idx = Number(elementId.slice('garment-'.length));
    const item = Number.isInteger(idx) ? visibleItems[idx] : undefined;
    if (!item) return '';
    const priceStr = formatCompactPrice(item.priceYuan);
    if (templateId === 'editorial-pink') {
      return priceStr ?? '';
    }
    if (priceStr) {
      return `${idx + 1}. ${priceStr}`;
    }
    const cleanName = item.name.trim();
    if (!cleanName || isOpaqueGarmentFilename(cleanName)) {
      return `${idx + 1}. ${item.slotLabel}`;
    }
    const shortName = truncateShortLabel(cleanName, visibleItems.length >= 5 ? 5 : 8);
    return `${idx + 1}. ${shortName}`;
  }

  if (elementId.startsWith('callout-')) {
    const idx = Number(elementId.slice('callout-'.length));
    const item = Number.isInteger(idx) ? visibleItems[idx] : undefined;
    if (!item) return '';
    const priceStr = formatCompactPrice(item.priceYuan);
    const cleanName = item.name.trim();
    const labelBase =
      !cleanName || isOpaqueGarmentFilename(cleanName)
        ? item.slotLabel
        : truncateShortLabel(cleanName, 7);
    if (priceStr) {
      return `${labelBase}\n${priceStr}`;
    }
    return labelBase;
  }

  if (elementId === 'total') {
    return totalCents > 0
      ? `TOTAL ${formatCompactPrice(totalCents / 100)}`
      : `${visibleItems.length} ITEMS`;
  }

  if (elementId === 'caption-top') {
    return lookLabel.trim() || 'Woke Up, Styled Up.';
  }

  if (elementId === 'caption-bottom') {
    return totalCents > 0
      ? `Outfit made me do it.\nTotal ${formatCompactPrice(totalCents / 100)}`
      : 'Outfit made\nme do it.';
  }

  if (elementId === 'header-tape') {
    return lookLabel.trim() ? `Outfit · ${lookLabel.trim()}` : 'Outfit · LOOK 01';
  }

  if (elementId === 'footer-signature') {
    return 'Everyday Uniform';
  }

  return '';
}

export function buildPosterLayoutStorageKey(
  userId: string,
  outfitKey: string,
  templateId = 'default',
): string {
  const safeUserId = (userId || 'anon').trim() || 'anon';
  const safeTemplateId = (templateId || 'default').trim() || 'default';
  const safeOutfitKey = (outfitKey || 'empty').trim() || 'empty';
  return `fitcheck:${safeUserId}:poster-layout:${safeTemplateId}:${safeOutfitKey}`;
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

function truncateShortLabel(text: string, maxCjk = 8): string {
  const clean = text.trim();
  if (!clean) return '';
  let units = 0;
  let out = '';
  for (const ch of Array.from(clean)) {
    const step = ch.charCodeAt(0) > 127 ? 1 : 0.45;
    if (units + step > maxCjk) return `${out}…`;
    out += ch;
    units += step;
  }
  return out;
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

function formatCompactPrice(priceYuan: number | null | undefined): string | null {
  if (priceYuan === null || priceYuan === undefined || !Number.isFinite(priceYuan) || priceYuan <= 0) {
    return null;
  }
  const cents = Math.round(priceYuan * 100);
  if (cents <= 0) return null;
  if (cents % 100 === 0) return `¥${cents / 100}`;
  return `¥${(cents / 100).toFixed(2).replace(/0$/, '')}`;
}

export function calculatePosterTotalCents(items: PosterGarmentItem[]): number {
  return items.reduce((sum, item) => {
    if (item.priceYuan === null || !Number.isFinite(item.priceYuan) || item.priceYuan <= 0) {
      return sum;
    }
    return sum + Math.round(item.priceYuan * 100);
  }, 0);
}

// =============================================================================
// Deterministic PRNG & Die-Cut Sticker Cache
// =============================================================================

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const stickerCache = new WeakMap<HTMLCanvasElement, Map<string, HTMLCanvasElement>>();

function getCachedDieCutSticker(
  source: HTMLCanvasElement,
  outlineColor: string,
  outlineWidth: number,
  shadowColor: string,
  shadowBlur: number,
  shadowOffsetY: number,
): HTMLCanvasElement {
  let bucket = stickerCache.get(source);
  if (!bucket) {
    bucket = new Map();
    stickerCache.set(source, bucket);
  }
  const key = `${outlineColor}|${outlineWidth}|${shadowColor}|${shadowBlur}|${shadowOffsetY}`;
  const hit = bucket.get(key);
  if (hit) return hit;

  const sticker = createDieCutStickerCanvas(source, {
    outlineColor,
    outlineWidth,
    shadowColor,
    shadowBlur,
    shadowOffsetY,
  });
  bucket.set(key, sticker);
  return sticker;
}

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
  verticalBias = 0.5,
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
 * Progressive halving downsampler for crisp garment & portrait rendering on Canvas.
 * Avoids blurry/aliased single-pass drawImage when scaling large photos down by > 2x.
 * When scaling up or near 1:1, draws straight from the original source without extra resampling.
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
      bucket.set(cacheKey, finalCanvas);
    }
  }

  ctx.drawImage(resampled ?? source, rx, ry, rw, rh);
  ctx.restore();
  return { rx, ry, rw, rh };
}

function drawSourceContain(
  ctx: CanvasRenderingContext2D,
  source: HTMLImageElement | HTMLCanvasElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  alignBottom = false,
) {
  drawCrispSourceContain(ctx, source, dx, dy, dw, dh, alignBottom);
}

function imageToTempCanvas(img: HTMLImageElement): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const iw = img.naturalWidth || img.width || 0;
  const ih = img.naturalHeight || img.height || 0;
  if (!iw || !ih) return null;
  const maxSide = 700;
  const scale = Math.min(1, maxSide / Math.max(iw, ih));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(iw * scale));
  c.height = Math.max(1, Math.round(ih * scale));
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

// =============================================================================
// Shared Decorative Drawing Helpers
// =============================================================================

function drawWashiTapeStrip(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  w: number,
  h: number,
  angleRad: number,
  options?: { alpha?: number; baseColor?: string; gridColor?: string },
) {
  const alpha = options?.alpha ?? 0.82;
  const baseColor = options?.baseColor ?? '#eae5d4';
  const gridColor = options?.gridColor ?? 'rgba(110, 115, 100, 0.28)';

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angleRad);
  ctx.globalAlpha = alpha;

  // Torn jagged left/right edges
  const teeth = 5;
  ctx.beginPath();
  ctx.moveTo(-w / 2, -h / 2);
  ctx.lineTo(w / 2, -h / 2);
  for (let i = 1; i <= teeth; i++) {
    const ty = -h / 2 + (h / teeth) * i;
    const tx = i % 2 === 1 ? w / 2 - 4 : w / 2 + 2;
    ctx.lineTo(tx, ty);
  }
  ctx.lineTo(-w / 2, h / 2);
  for (let i = teeth - 1; i >= 0; i--) {
    const ty = -h / 2 + (h / teeth) * i;
    const tx = i % 2 === 1 ? -w / 2 + 4 : -w / 2 - 2;
    ctx.lineTo(tx, ty);
  }
  ctx.closePath();

  ctx.save();
  ctx.shadowColor = 'rgba(35, 45, 60, 0.12)';
  ctx.shadowBlur = 5;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = baseColor;
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.clip();
  ctx.strokeStyle = gridColor;
  ctx.lineWidth = 1.4;
  const step = 10;
  for (let x = -w / 2; x <= w / 2; x += step) {
    ctx.beginPath();
    ctx.moveTo(x, -h / 2);
    ctx.lineTo(x, h / 2);
    ctx.stroke();
  }
  for (let y = -h / 2; y <= h / 2; y += step) {
    ctx.beginPath();
    ctx.moveTo(-w / 2, y);
    ctx.lineTo(w / 2, y);
    ctx.stroke();
  }
  ctx.restore();

  ctx.restore();
}

function drawRoundedStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  fill: string,
  rotationRad = 0,
) {
  const innerR = outerR * 0.48;
  const points = 5;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotationRad);
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = (i * Math.PI) / points - Math.PI / 2;
    const px = Math.cos(a) * r;
    const py = Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = '#2b2726';
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();
}

function drawTornPaperScrap(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  angleRad: number,
) {
  ctx.save();
  ctx.translate(x + w / 2, y + h / 2);
  ctx.rotate(angleRad);
  ctx.shadowColor = 'rgba(42, 68, 108, 0.12)';
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 3;
  ctx.fillStyle = '#f8f5ec';
  ctx.beginPath();
  ctx.moveTo(-w / 2, -h * 0.42);
  ctx.lineTo(-w * 0.1, -h / 2);
  ctx.lineTo(w * 0.45, -h * 0.38);
  ctx.lineTo(w / 2, h * 0.12);
  ctx.lineTo(w * 0.25, h / 2);
  ctx.lineTo(-w * 0.42, h * 0.45);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawMetallicPaperClip(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  angleRad: number,
  horizontal: boolean,
) {
  ctx.save();
  ctx.translate(x + w / 2, y + h / 2);
  ctx.rotate(angleRad);

  const length = horizontal ? w : h;
  const thick = horizontal ? h : w;
  if (horizontal) {
    ctx.rotate(-Math.PI / 2);
  }

  const drawWirePath = () => {
    const hw = thick / 2;
    const hh = length / 2;
    ctx.beginPath();
    ctx.moveTo(-hw * 0.45, hh * 0.55);
    ctx.lineTo(-hw * 0.45, -hh + hw * 0.85);
    ctx.arc(0, -hh + hw * 0.85, hw * 0.45, Math.PI, 0, false);
    ctx.lineTo(hw * 0.45, hh - hw * 0.7);
    ctx.arc(0, hh - hw * 0.7, hw * 0.45, 0, Math.PI, false);
    ctx.lineTo(-hw * 0.45, -hh * 0.2);
    ctx.lineTo(-hw * 0.85, -hh * 0.2);
    ctx.lineTo(-hw * 0.85, hh - hw * 0.9);
    ctx.arc(0, hh - hw * 0.9, hw * 0.85, Math.PI, 0, true);
    ctx.lineTo(hw * 0.85, -hh + hw * 0.85);
  };

  // Drop shadow
  ctx.save();
  ctx.shadowColor = 'rgba(35, 50, 75, 0.28)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetX = 4;
  ctx.shadowOffsetY = 8;
  ctx.strokeStyle = '#6e7580';
  ctx.lineWidth = 5.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  drawWirePath();
  ctx.stroke();
  ctx.restore();

  // Metallic gradient
  const grad = ctx.createLinearGradient(-thick / 2, -length / 2, thick / 2, length / 2);
  grad.addColorStop(0, '#eef1f5');
  grad.addColorStop(0.35, '#c9cfd8');
  grad.addColorStop(0.68, '#6e7580');
  grad.addColorStop(1, '#e8edf2');
  ctx.strokeStyle = grad;
  ctx.lineWidth = 5.2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  drawWirePath();
  ctx.stroke();

  // Specular inner glint
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
  ctx.lineWidth = 1.6;
  drawWirePath();
  ctx.stroke();

  ctx.restore();
}

function drawCurvedCalloutArrow(
  ctx: CanvasRenderingContext2D,
  calloutBox: PosterElementBox,
  targetX: number,
  targetY: number,
  useLoopStyle: boolean,
) {
  const cCx = calloutBox.x + calloutBox.w / 2;
  const cCy = calloutBox.y + calloutBox.h / 2;
  const isLeft = cCx < targetX;

  const p0x = isLeft ? calloutBox.x + calloutBox.w + 10 : calloutBox.x - 10;
  const p0y = cCy;

  const dirX = targetX - p0x;
  const dirY = targetY - p0y;
  const dist = Math.hypot(dirX, dirY) || 1;
  const pullback = Math.min(26, dist * 0.22);
  const p2x = targetX - (dirX / dist) * pullback;
  const p2y = targetY - (dirY / dist) * pullback;

  const midX = (p0x + p2x) / 2;
  const midY = (p0y + p2y) / 2;
  const nx = -dirY / dist;
  const ny = dirX / dist;
  const bend = (isLeft ? -1 : 1) * Math.min(54, Math.max(36, dist * 0.25));
  const ctrlX = midX + nx * bend;
  const ctrlY = midY + ny * bend;

  ctx.save();
  ctx.strokeStyle = '#1e1c1a';
  ctx.lineWidth = 3.2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  ctx.beginPath();
  ctx.moveTo(p0x, p0y);
  if (useLoopStyle && dist > 110) {
    // Classic small playful loop near midpoint
    const lx = midX + nx * (bend * 0.85);
    const ly = midY + ny * (bend * 0.85);
    ctx.bezierCurveTo(
      p0x + dirX * 0.25 + nx * 28,
      p0y + dirY * 0.25 - 32,
      lx - 24,
      ly + 24,
      lx + 8,
      ly - 10,
    );
    ctx.quadraticCurveTo(ctrlX, ctrlY, p2x, p2y);
  } else {
    ctx.quadraticCurveTo(ctrlX, ctrlY, p2x, p2y);
  }
  ctx.stroke();

  // Open V arrowhead (±32 deg, length 16px)
  const endAngle = Math.atan2(p2y - ctrlY, p2x - ctrlX);
  const headLen = 16;
  const spread = 32 * DEG;
  ctx.beginPath();
  ctx.moveTo(p2x, p2y);
  ctx.lineTo(p2x - headLen * Math.cos(endAngle - spread), p2y - headLen * Math.sin(endAngle - spread));
  ctx.moveTo(p2x, p2y);
  ctx.lineTo(p2x - headLen * Math.cos(endAngle + spread), p2y - headLen * Math.sin(endAngle + spread));
  ctx.stroke();
  ctx.restore();
}

// =============================================================================
// Template 1: editorial-pink「粉樱杂志」
// =============================================================================

function drawEditorialPinkBackdrop(ctx: CanvasRenderingContext2D, width: number, height: number) {
  ctx.save();
  ctx.fillStyle = '#faf7f2';
  ctx.fillRect(0, 0, width, height);

  // Seeded organic paper fiber flecks (300 flecks, ~20% along outer 120px margin)
  const rand = createSeededRandom(202604);
  const palette = [
    { color: '#ecc6cf', weight: 0.25, aMin: 0.55, aMax: 0.85 },
    { color: '#d6c4ae', weight: 0.35, aMin: 0.45, aMax: 0.78 },
    { color: '#b8b0a4', weight: 0.25, aMin: 0.35, aMax: 0.65 },
    { color: '#cbb393', weight: 0.15, aMin: 0.40, aMax: 0.70 },
  ];

  const pickColor = () => {
    const r = rand();
    let acc = 0;
    for (const p of palette) {
      acc += p.weight;
      if (r <= acc) return p;
    }
    return palette[0];
  };

  ctx.lineCap = 'round';
  for (let i = 0; i < 300; i++) {
    const inEdgeBand = i < 60;
    let fx: number;
    let fy: number;
    if (inEdgeBand) {
      const side = Math.floor(rand() * 4);
      if (side === 0) {
        fx = rand() * width;
        fy = rand() * 120;
      } else if (side === 1) {
        fx = rand() * width;
        fy = height - rand() * 120;
      } else if (side === 2) {
        fx = rand() * 120;
        fy = rand() * height;
      } else {
        fx = width - rand() * 120;
        fy = rand() * height;
      }
    } else {
      fx = rand() * width;
      fy = rand() * height;
    }

    const p = pickColor();
    const len = 4 + rand() * 14;
    const lw = 1.0 + rand() * 1.0;
    const angle = rand() * Math.PI * 2;
    const alpha = p.aMin + rand() * (p.aMax - p.aMin);

    ctx.save();
    ctx.translate(fx, fy);
    ctx.rotate(angle);
    ctx.strokeStyle = p.color;
    ctx.globalAlpha = alpha;
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(-len / 2, 0);
    ctx.quadraticCurveTo(0, (rand() - 0.5) * 4, len / 2, 0);
    ctx.stroke();
    ctx.restore();
  }

  // 4 Pink corner crop marks ┌ ┐ └ ┘
  const inset = 36;
  const arm = 44;
  ctx.strokeStyle = '#f2b6c6';
  ctx.lineWidth = 3;
  ctx.lineCap = 'square';
  ctx.beginPath();
  // TL
  ctx.moveTo(inset + arm, inset);
  ctx.lineTo(inset, inset);
  ctx.lineTo(inset, inset + arm);
  // TR
  ctx.moveTo(width - inset - arm, inset);
  ctx.lineTo(width - inset, inset);
  ctx.lineTo(width - inset, inset + arm);
  // BL
  ctx.moveTo(inset + arm, height - inset);
  ctx.lineTo(inset, height - inset);
  ctx.lineTo(inset, height - inset - arm);
  // BR
  ctx.moveTo(width - inset - arm, height - inset);
  ctx.lineTo(width - inset, height - inset);
  ctx.lineTo(width - inset, height - inset - arm);
  ctx.stroke();

  // Top-left minimal black line goblet icon (76, 88, 44, 82)
  ctx.save();
  ctx.strokeStyle = '#1d1a1a';
  ctx.lineWidth = 2.6;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  // Rim ellipse
  ctx.ellipse(98, 98, 17, 6, 0, 0, Math.PI * 2);
  ctx.stroke();
  // Bowl curve
  ctx.beginPath();
  ctx.moveTo(81, 98);
  ctx.quadraticCurveTo(80, 134, 98, 136);
  ctx.quadraticCurveTo(116, 134, 115, 98);
  ctx.stroke();
  // Stem & base
  ctx.beginPath();
  ctx.moveTo(98, 136);
  ctx.lineTo(98, 166);
  ctx.moveTo(84, 166);
  ctx.lineTo(112, 166);
  ctx.stroke();
  ctx.restore();

  // Left vertical -90° serif caption
  ctx.save();
  ctx.translate(108, 636);
  ctx.rotate(-Math.PI / 2);
  ctx.fillStyle = '#1f1c1c';
  ctx.font = `400 26px ${SERIF_STACK}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('Current status: obsessed with this look.', 0, 0);
  ctx.restore();

  ctx.restore();
}

function drawEditorialPinkEllipses(ctx: CanvasRenderingContext2D) {
  ctx.save();
  ctx.strokeStyle = '#f2b6c6';
  ctx.lineWidth = 2.2;
  ctx.fillStyle = 'transparent';

  // Outer ellipse
  ctx.save();
  ctx.globalAlpha = 0.88;
  ctx.translate(525, 655);
  ctx.rotate(-14 * DEG);
  ctx.beginPath();
  ctx.ellipse(0, 0, 315, 425, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Inner ellipse
  ctx.save();
  ctx.globalAlpha = 0.72;
  ctx.translate(537, 663);
  ctx.rotate(-22 * DEG);
  ctx.beginPath();
  ctx.ellipse(0, 0, 290, 405, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  ctx.restore();
}

function drawEditorialPinkPoster(input: PosterDrawInput) {
  const {
    ctx,
    width,
    height,
    lookLabel,
    personImage,
    personCutoutCanvas,
    portraitMode,
    items,
    layout,
  } = input;

  drawEditorialPinkBackdrop(ctx, width, height);

  const visibleItems = items.slice(0, 5);
  const defaultBoxes = getDefaultPosterBoxes(
    visibleItems.length,
    visibleItems.map((i) => i.name || i.slotLabel),
    'editorial-pink',
  );
  const boxMap = new Map<string, PosterElementBox>();
  for (const base of defaultBoxes) {
    const rawOffset = layout?.offsets?.[base.id];
    const clamped = rawOffset ? clampPosterOffset(base, rawOffset, width, height) : { dx: 0, dy: 0 };
    boxMap.set(base.id, { ...base, x: base.x + clamped.dx, y: base.y + clamped.dy });
  }

  const orderedIds = enforceBottomLayer(
    resolvePosterZOrder(
      defaultBoxes.map((b) => b.id),
      layout?.zOrder,
    ),
    'hero-frame',
  );

  // Layer 3: hero-frame (always bottom draggable layer)
  const heroBox = boxMap.get('hero-frame');
  if (heroBox) {
    ctx.save();
    ctx.translate(heroBox.x + heroBox.w / 2, heroBox.y + heroBox.h / 2);
    ctx.rotate(heroBox.angle);

    ctx.save();
    ctx.shadowColor = 'rgba(60, 44, 48, 0.08)';
    ctx.shadowBlur = 20;
    ctx.shadowOffsetY = 6;
    ctx.fillStyle = '#efeae2';
    ctx.fillRect(-heroBox.w / 2, -heroBox.h / 2, heroBox.w, heroBox.h);
    ctx.restore();

    if (personImage) {
      drawSourceCover(ctx, personImage, -heroBox.w / 2, -heroBox.h / 2, heroBox.w, heroBox.h, 0.18);
    } else {
      ctx.fillStyle = '#9e5a6c';
      ctx.globalAlpha = 0.65;
      ctx.font = `500 28px ${SERIF_STACK}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('暂无试穿人物图', 0, 0);
    }
    ctx.restore();
  }

  // Layer 4: Decorative pink hand-drawn double ellipses above hero-frame
  drawEditorialPinkEllipses(ctx);

  // Layer 5-7: Foreground draggable elements
  const totalCents = calculatePosterTotalCents(items);
  for (const id of orderedIds) {
    if (id === 'hero-frame') continue;
    const box = boxMap.get(id);
    if (!box) continue;

    if (box.kind === 'garment' && box.itemIndex !== undefined) {
      const item = visibleItems[box.itemIndex];
      if (!item) continue;
      const rawImg = item.image;

      ctx.save();
      ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
      ctx.rotate(box.angle);

      if (rawImg) {
        const framePad = 7;
        const innerW = Math.max(1, box.w - framePad * 2);
        const innerH = Math.max(1, box.h - framePad * 2);
        const { w: iw, h: ih } = getSourceDims(rawImg);
        if (iw > 0 && ih > 0) {
          const s = Math.min(innerW / iw, innerH / ih);
          const rw = iw * s;
          const rh = ih * s;
          const rx = -rw / 2;
          const ry = -rh / 2;
          ctx.save();
          ctx.shadowColor = 'rgba(120, 70, 80, 0.16)';
          ctx.shadowBlur = 16;
          ctx.shadowOffsetY = 6;
          ctx.fillStyle = '#f5bfd0';
          ctx.fillRect(rx - framePad, ry - framePad, rw + framePad * 2, rh + framePad * 2);
          ctx.restore();
          drawCrispSourceContain(ctx, rawImg, rx, ry, rw, rh);
        }
      } else {
        ctx.fillStyle = '#f5bfd0';
        ctx.globalAlpha = 0.35;
        ctx.fillRect(-box.w / 2, -box.h / 2, box.w, box.h);
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = '#9e5a6c';
        ctx.font = `500 22px ${SERIF_STACK}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(item.slotLabel, 0, 0);
      }

      const customLabel =
        layout?.textOverrides && box.id in layout.textOverrides
          ? layout.textOverrides[box.id]
          : getDefaultPosterElementText(box.id, 'editorial-pink', items, lookLabel);
      if (customLabel.trim()) {
        ctx.fillStyle = '#6f424e';
        ctx.globalAlpha = 0.92;
        ctx.font = `600 18px ${SERIF_STACK}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(truncateText(ctx, customLabel.trim(), box.w + 20), 0, box.h / 2 + 4);
      }
      ctx.restore();
    } else if (box.kind === 'person') {
      // Only draw foreground cutout sticker when a real cutout canvas exists (never duplicate full original on top of hero-frame)
      const sourceCanvas = portraitMode === 'cutout' && personCutoutCanvas ? personCutoutCanvas : null;
      if (!sourceCanvas) continue;

      ctx.save();
      ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
      ctx.rotate(box.angle);

      const sticker = getCachedDieCutSticker(
        sourceCanvas,
        '#f5bfd0',
        10,
        'rgba(120, 70, 80, 0.16)',
        20,
        10,
      );
      drawSourceContain(ctx, sticker, -box.w / 2, -box.h / 2, box.w, box.h, true);
      ctx.restore();
    } else if (box.id === 'caption-top') {
      const headline =
        layout?.textOverrides && 'caption-top' in layout.textOverrides
          ? layout.textOverrides['caption-top']
          : getDefaultPosterElementText('caption-top', 'editorial-pink', items, lookLabel);
      if (headline.trim()) {
        ctx.save();
        ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
        ctx.rotate(box.angle);
        ctx.fillStyle = '#1e1b1b';
        ctx.font = `600 38px ${SERIF_STACK}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(truncateText(ctx, headline.trim(), box.w), 0, 0);
        ctx.restore();
      }
    } else if (box.id === 'caption-bottom') {
      const hasOverride = Boolean(layout?.textOverrides && 'caption-bottom' in layout.textOverrides);
      const rawText = hasOverride
        ? (layout?.textOverrides?.['caption-bottom'] ?? '')
        : getDefaultPosterElementText('caption-bottom', 'editorial-pink', items, lookLabel);
      if (rawText.trim()) {
        const lines = rawText
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(0, 3);
        ctx.save();
        ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
        ctx.rotate(box.angle);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const startY = -((lines.length - 1) * 34) / 2;
        lines.forEach((line, lineIdx) => {
          const isPriceLine = !hasOverride && totalCents > 0 && lineIdx === lines.length - 1;
          ctx.fillStyle = isPriceLine ? '#9e5a6c' : '#1e1b1b';
          ctx.font = isPriceLine ? `500 22px ${SERIF_STACK}` : `400 32px ${SERIF_STACK}`;
          ctx.fillText(truncateText(ctx, line, box.w + 20), 0, startY + lineIdx * 34);
        });
        ctx.restore();
      }
    }
  }
}

// =============================================================================
// Template 2: sky-scrapbook「天空手账」
// =============================================================================

function drawSkyScrapbookBackdrop(ctx: CanvasRenderingContext2D, width: number, height: number) {
  ctx.save();
  ctx.fillStyle = '#b9d2f4';
  ctx.fillRect(0, 0, width, height);

  // Outer blue-edge torn paper scraps
  drawTornPaperScrap(ctx, 18, 826, 68, 92, -0.18);
  drawTornPaperScrap(ctx, 1008, 456, 64, 88, 0.22);
  drawTornPaperScrap(ctx, 84, 1226, 86, 56, 0.14);
  drawTornPaperScrap(ctx, 962, 1184, 72, 66, -0.12);

  // Bottom-left wide diagonal gingham washi tape
  drawWashiTapeStrip(ctx, 188, 1168, 290, 50, 34 * DEG, {
    alpha: 0.86,
    baseColor: '#e8e3d2',
    gridColor: 'rgba(110, 115, 100, 0.32)',
  });

  // 3 stacked slightly rotated white notebook papers
  const sheets = [
    { x: 104, y: 114, w: 876, h: 1138, deg: 2.2, color: '#f2f4f8', shadowBlur: 24, shadowAlpha: 0.14 },
    { x: 96, y: 108, w: 868, h: 1132, deg: -2.5, color: '#f7f8fb', shadowBlur: 22, shadowAlpha: 0.13 },
    { x: 118, y: 104, w: 848, h: 1124, deg: 0.3, color: '#fcfcfc', shadowBlur: 26, shadowAlpha: 0.15 },
  ];

  sheets.forEach((s, idx) => {
    ctx.save();
    ctx.translate(s.x + s.w / 2, s.y + s.h / 2);
    ctx.rotate(s.deg * DEG);
    ctx.save();
    ctx.shadowColor = `rgba(42, 68, 108, ${s.shadowAlpha})`;
    ctx.shadowBlur = s.shadowBlur;
    ctx.shadowOffsetY = 10;
    ctx.fillStyle = s.color;
    ctx.fillRect(-s.w / 2, -s.h / 2, s.w, s.h);
    ctx.restore();

    // Left spiral/torn binding holes on top sheet
    if (idx === 2) {
      for (let py = 148; py <= 1180; py += 48) {
        const localY = py - (s.y + s.h / 2);
        const localX = -s.w / 2 + 18;
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(localX, localY, 11, 7, 0, 0, Math.PI * 2);
        ctx.fillStyle = '#c8d9f0';
        ctx.fill();
        ctx.strokeStyle = 'rgba(42, 68, 108, 0.18)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.restore();
      }
    }

    ctx.restore();
  });

  ctx.restore();
}

function drawSkyScrapbookStars(ctx: CanvasRenderingContext2D) {
  drawRoundedStar(ctx, 710, 146, 20, '#f7b7d2', -0.2);
  drawRoundedStar(ctx, 762, 184, 16, '#cfc0ee', 0.25);
  drawRoundedStar(ctx, 700, 198, 18, '#b2e8dc', 0.1);
  drawRoundedStar(ctx, 1012, 594, 15, '#f7eab0', 0.3);
  drawRoundedStar(ctx, 152, 922, 22, '#f7b7d2', -0.15);
  drawRoundedStar(ctx, 226, 1020, 13, '#b2e8dc', 0.2);
  drawRoundedStar(ctx, 34, 1166, 17, '#f7b7d2', 0.12);
}

function drawSkyScrapbookPolaroid(
  ctx: CanvasRenderingContext2D,
  box: PosterElementBox,
  image: HTMLImageElement | null,
  fallbackText: string,
  tapeTiltDeg: number,
) {
  const pad = 10;
  const chin = 34;

  ctx.save();
  ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
  ctx.rotate(box.angle);

  ctx.save();
  ctx.shadowColor = 'rgba(35, 45, 65, 0.14)';
  ctx.shadowBlur = 20;
  ctx.shadowOffsetY = 8;
  ctx.fillStyle = '#fbfbfa';
  ctx.fillRect(-box.w / 2, -box.h / 2, box.w, box.h);
  ctx.restore();

  // Photo window (crisp full-bleed garment original, no cutout blur)
  const imgX = -box.w / 2 + pad;
  const imgY = -box.h / 2 + pad;
  const imgW = box.w - pad * 2;
  const imgH = box.h - pad - chin;
  ctx.fillStyle = '#f2f3f5';
  ctx.fillRect(imgX, imgY, imgW, imgH);

  if (image) {
    drawCrispSourceContain(ctx, image, imgX, imgY, imgW, imgH);
  } else {
    ctx.fillStyle = '#738299';
    ctx.font = `600 20px ${MARKER_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(fallbackText, 0, imgY + imgH / 2);
  }

  // Translucent gingham washi tape across top edge
  drawWashiTapeStrip(ctx, 0, -box.h / 2 + 2, box.w * 0.52, 36, tapeTiltDeg * DEG, {
    alpha: 0.8,
    baseColor: 'rgba(235, 232, 214, 0.92)',
    gridColor: 'rgba(110, 115, 100, 0.28)',
  });

  ctx.restore();
}

function getCalloutTargetAnchor(
  itemIndex: number,
  personBox: PosterElementBox | undefined,
  garmentBox: PosterElementBox | undefined,
): { x: number; y: number } {
  if (garmentBox) {
    return {
      x: garmentBox.x + garmentBox.w / 2,
      y: garmentBox.y + garmentBox.h / 2,
    };
  }
  const anchors: Array<[number, number]> = [
    [0.5, 0.36],
    [0.36, 0.4],
    [0.42, 0.62],
    [0.56, 0.9],
    [0.6, 0.48],
  ];
  const [u, v] = anchors[itemIndex % anchors.length];
  if (personBox) {
    return {
      x: personBox.x + personBox.w * u,
      y: personBox.y + personBox.h * v,
    };
  }
  return { x: 540, y: 540 };
}

function drawSkyScrapbookPoster(input: PosterDrawInput) {
  const {
    ctx,
    width,
    height,
    lookLabel,
    personImage,
    personCutoutCanvas,
    portraitMode,
    items,
    layout,
  } = input;

  drawSkyScrapbookBackdrop(ctx, width, height);

  const visibleItems = items.slice(0, 5);
  const defaultBoxes = getDefaultPosterBoxes(
    visibleItems.length,
    visibleItems.map((i) => i.name || i.slotLabel),
    'sky-scrapbook',
  );
  const boxMap = new Map<string, PosterElementBox>();
  for (const base of defaultBoxes) {
    const rawOffset = layout?.offsets?.[base.id];
    const clamped = rawOffset ? clampPosterOffset(base, rawOffset, width, height) : { dx: 0, dy: 0 };
    boxMap.set(base.id, { ...base, x: base.x + clamped.dx, y: base.y + clamped.dy });
  }

  const orderedIds = enforceBottomLayer(
    resolvePosterZOrder(
      defaultBoxes.map((b) => b.id),
      layout?.zOrder,
    ),
    'person',
  );

  // Subtle scrapbook title stamp at top-left of notebook paper
  if (lookLabel.trim()) {
    ctx.save();
    ctx.fillStyle = '#3b4a62';
    ctx.globalAlpha = 0.72;
    ctx.font = `700 22px ${MARKER_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(truncateText(ctx, lookLabel.trim(), 280), 540, 134);
    ctx.restore();
  }

  // Layer 4 & 5: Person grounded shadow + standing cutout (bottom draggable layer)
  const personBox = boxMap.get('person');
  if (personBox) {
    // Contact shadow under feet
    ctx.save();
    const shadowCx = personBox.x + personBox.w / 2;
    const shadowCy = personBox.y + personBox.h - 14;
    const grad = ctx.createRadialGradient(shadowCx, shadowCy, 12, shadowCx, shadowCy, 165);
    grad.addColorStop(0, 'rgba(45, 50, 60, 0.24)');
    grad.addColorStop(1, 'rgba(45, 50, 60, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(shadowCx, shadowCy, 165, 18, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const visual = portraitMode === 'cutout' && personCutoutCanvas ? personCutoutCanvas : personImage;
    ctx.save();
    ctx.translate(personBox.x + personBox.w / 2, personBox.y + personBox.h / 2);
    ctx.rotate(personBox.angle);
    if (visual) {
      drawSourceContain(ctx, visual, -personBox.w / 2, -personBox.h / 2, personBox.w, personBox.h, true);
    } else {
      ctx.fillStyle = '#5c7da8';
      ctx.globalAlpha = 0.55;
      ctx.font = `600 26px ${MARKER_STACK}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('暂无试穿人物图', 0, 0);
    }
    ctx.restore();
  }

  // Layer 6: Pastel doodle stars
  drawSkyScrapbookStars(ctx);

  // Layer 7: Dynamic curved hand-drawn black Bézier arrows connecting callouts -> target
  for (let i = 0; i < visibleItems.length; i++) {
    const calloutBox = boxMap.get(`callout-${i}`);
    if (!calloutBox) continue;
    const garmentBox = boxMap.get(`garment-${i}`);
    const anchor = getCalloutTargetAnchor(i, personBox, garmentBox);
    drawCurvedCalloutArrow(ctx, calloutBox, anchor.x, anchor.y, i === 0);
  }

  // Layer 8-10: Foreground Polaroids, callouts, total sticky badge
  const totalCents = calculatePosterTotalCents(items);
  for (const id of orderedIds) {
    if (id === 'person') continue;
    const box = boxMap.get(id);
    if (!box) continue;

    if (box.kind === 'garment' && box.itemIndex !== undefined) {
      const item = visibleItems[box.itemIndex];
      if (!item) continue;
      const tapeTilts = [-2, 1.5, -1.2, 2, -1.5];
      drawSkyScrapbookPolaroid(
        ctx,
        box,
        item.image,
        item.slotLabel,
        tapeTilts[box.itemIndex % tapeTilts.length],
      );
    } else if (box.kind === 'callout' && box.itemIndex !== undefined) {
      const item = visibleItems[box.itemIndex];
      if (!item) continue;
      const rawText =
        layout?.textOverrides && box.id in layout.textOverrides
          ? layout.textOverrides[box.id]
          : getDefaultPosterElementText(box.id, 'sky-scrapbook', items, lookLabel);
      if (rawText.trim()) {
        const lines = rawText
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(0, 2);

        ctx.save();
        ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
        ctx.rotate(box.angle);
        ctx.fillStyle = '#1e1c1a';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (lines.length === 1) {
          ctx.font = `700 23px ${MARKER_STACK}`;
          ctx.fillText(truncateText(ctx, lines[0], box.w + 24), 0, 0);
        } else {
          ctx.font = `700 22px ${MARKER_STACK}`;
          ctx.fillText(truncateText(ctx, lines[0], box.w + 24), 0, -13);
          ctx.font = `700 24px ${MARKER_STACK}`;
          ctx.fillText(truncateText(ctx, lines[1], box.w + 24), 0, 15);
        }
        ctx.restore();
      }
    } else if (box.kind === 'total') {
      const totalLabel =
        layout?.textOverrides && 'total' in layout.textOverrides
          ? layout.textOverrides.total
          : getDefaultPosterElementText('total', 'sky-scrapbook', items, lookLabel);

      ctx.save();
      ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
      ctx.rotate(box.angle);
      ctx.save();
      ctx.shadowColor = 'rgba(45, 55, 75, 0.14)';
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 4;
      ctx.fillStyle = '#faf0be';
      ctx.fillRect(-box.w / 2, -box.h / 2, box.w, box.h);
      ctx.restore();

      ctx.strokeStyle = '#2b2726';
      ctx.lineWidth = 2;
      ctx.strokeRect(-box.w / 2, -box.h / 2, box.w, box.h);

      ctx.fillStyle = '#1e1c1a';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `700 24px ${MARKER_STACK}`;
      ctx.fillText(truncateText(ctx, totalLabel.trim(), box.w - 16), 0, -6);
      ctx.font = `600 13px ${SANS_STACK}`;
      ctx.globalAlpha = 0.72;
      ctx.fillText(visibleItems.length > 0 ? `${visibleItems.length} 件单品合计` : 'FITCHECK', 0, 18);
      ctx.restore();
    }
  }

  // Layer 11: Realistic metallic paper clips overlapping sheet edges
  drawMetallicPaperClip(ctx, 848, 68, 44, 116, 0, false);
  drawMetallicPaperClip(ctx, 78, 560, 126, 40, -2 * DEG, true);
}

// =============================================================================
// Template 3: kraft-lookbook「牛皮纸图鉴」
// =============================================================================

function drawKraftPaperTexture(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  seed: number,
) {
  const rand = createSeededRandom(seed);
  // Fine grain speckles
  for (let i = 0; i < 650; i++) {
    const px = -w / 2 + rand() * w;
    const py = -h / 2 + rand() * h;
    const r = 0.7 + rand() * 1.4;
    ctx.fillStyle = i % 2 === 0 ? '#5c4530' : '#f2e7d8';
    ctx.globalAlpha = 0.06 + rand() * 0.04;
    ctx.fillRect(px, py, r, r);
  }
  // Subtle horizontal fibers
  ctx.lineWidth = 0.8;
  for (let i = 0; i < 45; i++) {
    const px = -w / 2 + rand() * w;
    const py = -h / 2 + rand() * h;
    const len = 16 + rand() * 48;
    ctx.strokeStyle = i % 2 === 0 ? '#5c4530' : '#f2e7d8';
    ctx.globalAlpha = 0.05;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px + len, py + (rand() - 0.5) * 3);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function drawScallopedEyeletLace(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  angleRad: number,
) {
  ctx.save();
  ctx.translate(x + w / 2, y + h / 2);
  ctx.rotate(angleRad);
  ctx.globalAlpha = 0.88;

  const scallopCount = 16;
  const stepW = w / scallopCount;
  const topY = -h / 2;

  // Main scalloped ivory lace body
  ctx.fillStyle = '#f8f4ed';
  ctx.beginPath();
  ctx.moveTo(-w / 2, topY);
  ctx.lineTo(w / 2, topY);
  ctx.lineTo(w / 2, topY + h * 0.55);
  for (let i = scallopCount - 1; i >= 0; i--) {
    const cx = -w / 2 + stepW * i + stepW / 2;
    ctx.arc(cx, topY + h * 0.55, stepW / 2, 0, Math.PI, false);
  }
  ctx.closePath();
  ctx.fill();

  // Eyelet punch-out holes showing kraft color underneath
  ctx.fillStyle = '#c4ac92';
  for (let i = 0; i < scallopCount; i++) {
    const cx = -w / 2 + stepW * i + stepW / 2;
    ctx.beginPath();
    ctx.arc(cx, topY + h * 0.55, 6.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, topY + h * 0.25, 3.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Delicate stitched trim line near top edge
  ctx.strokeStyle = '#d4c3b0';
  ctx.lineWidth = 1.4;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(-w / 2 + 8, topY + 10);
  ctx.lineTo(w / 2 - 8, topY + 10);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.restore();
}

function drawBlackBinderClip(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  angleRad: number,
) {
  ctx.save();
  ctx.translate(x + w / 2, y + h / 2);
  ctx.rotate(angleRad);

  // Double wire silver handles at top
  ctx.save();
  ctx.strokeStyle = '#4a4a4e';
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-w * 0.22, -h * 0.05);
  ctx.bezierCurveTo(-w * 0.42, -h * 0.48, -w * 0.04, -h * 0.52, -w * 0.04, -h * 0.06);
  ctx.moveTo(w * 0.22, -h * 0.05);
  ctx.bezierCurveTo(w * 0.42, -h * 0.48, w * 0.04, -h * 0.52, w * 0.04, -h * 0.06);
  ctx.stroke();

  ctx.strokeStyle = '#b5b6ba';
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.restore();

  // Matte charcoal trapezoid clamp body
  ctx.save();
  ctx.shadowColor = 'rgba(28, 22, 16, 0.34)';
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = 8;
  ctx.fillStyle = '#222224';
  ctx.beginPath();
  ctx.moveTo(-w * 0.34, -h * 0.06);
  ctx.lineTo(w * 0.34, -h * 0.06);
  ctx.lineTo(w * 0.46, h * 0.44);
  ctx.lineTo(-w * 0.46, h * 0.44);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Crisp metallic edge highlight
  ctx.strokeStyle = '#8c8d90';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-w * 0.44, h * 0.41);
  ctx.lineTo(w * 0.44, h * 0.41);
  ctx.lineTo(w * 0.32, -h * 0.04);
  ctx.stroke();

  ctx.restore();
}

function drawKraftLookbookBackdrop(ctx: CanvasRenderingContext2D, width: number, height: number) {
  ctx.save();
  ctx.fillStyle = '#fcf9f3';
  ctx.fillRect(0, 0, width, height);

  // Layer 3 (bottommost kraft)
  ctx.save();
  ctx.translate(82 + 792 / 2, 134 + 1002 / 2);
  ctx.rotate(-3.8 * DEG);
  ctx.save();
  ctx.shadowColor = 'rgba(68, 52, 36, 0.20)';
  ctx.shadowBlur = 26;
  ctx.shadowOffsetY = 12;
  ctx.fillStyle = '#b8a086';
  ctx.fillRect(-792 / 2, -1002 / 2, 792, 1002);
  ctx.restore();
  drawKraftPaperTexture(ctx, 792, 1002, 101);
  ctx.restore();

  // Layer 2 (middle kraft)
  ctx.save();
  ctx.translate(106 + 804 / 2, 112 + 1020 / 2);
  ctx.rotate(1.9 * DEG);
  ctx.save();
  ctx.shadowColor = 'rgba(68, 52, 36, 0.18)';
  ctx.shadowBlur = 28;
  ctx.shadowOffsetY = 12;
  ctx.fillStyle = '#c6ae95';
  ctx.fillRect(-804 / 2, -1020 / 2, 804, 1020);
  ctx.restore();
  drawKraftPaperTexture(ctx, 804, 1020, 202);
  ctx.restore();

  // Layer 1 (top kraft with subtle warm gradient)
  ctx.save();
  ctx.translate(116 + 804 / 2, 104 + 1032 / 2);
  ctx.rotate(0.6 * DEG);
  ctx.save();
  ctx.shadowColor = 'rgba(68, 52, 36, 0.22)';
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 14;
  const topGrad = ctx.createLinearGradient(-402, -516, 402, 516);
  topGrad.addColorStop(0, '#d6c1aa');
  topGrad.addColorStop(1, '#c4ac92');
  ctx.fillStyle = topGrad;
  ctx.fillRect(-804 / 2, -1032 / 2, 804, 1032);
  ctx.restore();
  drawKraftPaperTexture(ctx, 804, 1032, 303);
  ctx.restore();

  // Bottom white scalloped eyelet lace trim
  drawScallopedEyeletLace(ctx, 116, 982, 804, 96, 0.6 * DEG);

  ctx.restore();
}

export interface StickerDrawRect {
  x: number;
  y: number;
  w: number;
  h: number;
  visW: number;
  visH: number;
}

/**
 * Scales a padded die-cut sticker canvas according to its inner cropped source
 * dimensions so transparent outline/shadow margins do not shrink the visible person.
 * Coordinates are centered on (0, 0) within a box of size `boxW x boxH`.
 */
export function computePaddingCompensatedStickerRect(
  sourceDims: { w: number; h: number },
  stickerDims: { w: number; h: number },
  boxW: number,
  boxH: number,
  alignBottom = true,
): StickerDrawRect | null {
  if (
    !Number.isFinite(sourceDims.w) ||
    !Number.isFinite(sourceDims.h) ||
    !Number.isFinite(stickerDims.w) ||
    !Number.isFinite(stickerDims.h) ||
    !Number.isFinite(boxW) ||
    !Number.isFinite(boxH) ||
    sourceDims.w <= 0 ||
    sourceDims.h <= 0 ||
    stickerDims.w <= 0 ||
    stickerDims.h <= 0 ||
    boxW <= 0 ||
    boxH <= 0
  ) {
    return null;
  }

  const scale = Math.min(boxW / sourceDims.w, boxH / sourceDims.h);
  const visW = sourceDims.w * scale;
  const visH = sourceDims.h * scale;
  const padX = Math.max(0, (stickerDims.w - sourceDims.w) / 2);
  const padY = Math.max(0, (stickerDims.h - sourceDims.h) / 2);
  const visX = -visW / 2;
  const visY = alignBottom ? boxH / 2 - visH : -visH / 2;

  return {
    x: visX - padX * scale,
    y: visY - padY * scale,
    w: stickerDims.w * scale,
    h: stickerDims.h * scale,
    visW,
    visH,
  };
}

function drawKraftLookbookPoster(input: PosterDrawInput) {
  const {
    ctx,
    width,
    height,
    lookLabel,
    personImage,
    personCutoutCanvas,
    portraitMode,
    items,
    layout,
  } = input;

  drawKraftLookbookBackdrop(ctx, width, height);

  const visibleItems = items.slice(0, 5);
  const defaultBoxes = getDefaultPosterBoxes(
    visibleItems.length,
    visibleItems.map((i) => i.name || i.slotLabel),
    'kraft-lookbook',
  );
  const boxMap = new Map<string, PosterElementBox>();
  for (const base of defaultBoxes) {
    const rawOffset = layout?.offsets?.[base.id];
    const clamped = rawOffset ? clampPosterOffset(base, rawOffset, width, height) : { dx: 0, dy: 0 };
    boxMap.set(base.id, { ...base, x: base.x + clamped.dx, y: base.y + clamped.dy });
  }

  const orderedIds = enforceBottomLayer(
    resolvePosterZOrder(
      defaultBoxes.map((b) => b.id),
      layout?.zOrder,
    ),
    'person',
  );

  // Person (locked at bottom draggable layer above kraft stack)
  const personBox = boxMap.get('person');
  if (personBox) {
    const sourceCanvas =
      portraitMode === 'cutout' && personCutoutCanvas
        ? personCutoutCanvas
        : portraitMode === 'cutout' && personImage
          ? imageToTempCanvas(personImage)
          : null;

    ctx.save();
    ctx.translate(personBox.x + personBox.w / 2, personBox.y + personBox.h / 2);
    ctx.rotate(personBox.angle);

    if (sourceCanvas) {
      const sticker = getCachedDieCutSticker(
        sourceCanvas,
        '#ffffff',
        10,
        'rgba(42, 32, 22, 0.20)',
        22,
        12,
      );
      const rect = computePaddingCompensatedStickerRect(
        { w: sourceCanvas.width, h: sourceCanvas.height },
        { w: sticker.width, h: sticker.height },
        personBox.w,
        personBox.h,
        true,
      );
      if (rect) {
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(sticker, rect.x, rect.y, rect.w, rect.h);
        ctx.restore();
      } else {
        drawSourceContain(ctx, sticker, -personBox.w / 2, -personBox.h / 2, personBox.w, personBox.h, true);
      }
    } else if (personImage) {
      ctx.save();
      ctx.shadowColor = 'rgba(42, 32, 22, 0.20)';
      ctx.shadowBlur = 22;
      ctx.shadowOffsetY = 10;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-personBox.w / 2 - 8, -personBox.h / 2 - 8, personBox.w + 16, personBox.h + 16);
      ctx.restore();
      drawSourceCover(ctx, personImage, -personBox.w / 2, -personBox.h / 2, personBox.w, personBox.h, 0.14);
    } else {
      ctx.fillStyle = '#5c4530';
      ctx.globalAlpha = 0.55;
      ctx.font = `600 26px ${SANS_STACK}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('暂无试穿人物图', 0, 0);
    }
    ctx.restore();
  }

  // Remaining foreground draggable elements
  const totalCents = calculatePosterTotalCents(items);
  for (const id of orderedIds) {
    if (id === 'person') continue;
    const box = boxMap.get(id);
    if (!box) continue;

    if (box.kind === 'garment' && box.itemIndex !== undefined) {
      const item = visibleItems[box.itemIndex];
      if (!item) continue;
      const isCompact = visibleItems.length >= 5;
      const caption =
        layout?.textOverrides && box.id in layout.textOverrides
          ? layout.textOverrides[box.id]
          : getDefaultPosterElementText(box.id, 'kraft-lookbook', items, lookLabel);

      ctx.save();
      ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
      ctx.rotate(box.angle);

      // Numbered catalog heading / editable price label
      if (caption.trim()) {
        ctx.fillStyle = '#24201c';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.font = `600 ${isCompact ? 17 : 19}px ${SANS_STACK}`;
        ctx.fillText(truncateText(ctx, caption.trim(), box.w + 16), 0, -box.h / 2);
      }

      const imgTop = -box.h / 2 + (isCompact ? 26 : 30);
      const imgH = box.h - (isCompact ? 28 : 32);
      const rawImg = item.image;

      if (rawImg) {
        const framePad = 5;
        const innerW = Math.max(1, box.w - framePad * 2);
        const innerH = Math.max(1, imgH - framePad * 2);
        const { w: iw, h: ih } = getSourceDims(rawImg);
        if (iw > 0 && ih > 0) {
          const s = Math.min(innerW / iw, innerH / ih);
          const rw = iw * s;
          const rh = ih * s;
          const rx = -rw / 2;
          const ry = imgTop + (imgH - rh) / 2;
          ctx.save();
          ctx.shadowColor = 'rgba(42, 32, 22, 0.18)';
          ctx.shadowBlur = 14;
          ctx.shadowOffsetY = 5;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(rx - framePad, ry - framePad, rw + framePad * 2, rh + framePad * 2);
          ctx.restore();
          drawCrispSourceContain(ctx, rawImg, rx, ry, rw, rh);
        }
      } else {
        ctx.fillStyle = 'rgba(255,255,255,0.65)';
        ctx.fillRect(-box.w / 2 + 12, imgTop, box.w - 24, imgH);
        ctx.fillStyle = '#5c4530';
        ctx.font = `500 18px ${SANS_STACK}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(item.slotLabel, 0, imgTop + imgH / 2);
      }

      ctx.restore();
    } else if (box.id === 'header-tape') {
      const titleText =
        layout?.textOverrides && 'header-tape' in layout.textOverrides
          ? layout.textOverrides['header-tape']
          : getDefaultPosterElementText('header-tape', 'kraft-lookbook', items, lookLabel);
      ctx.save();
      ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
      ctx.rotate(box.angle);

      ctx.save();
      ctx.shadowColor = 'rgba(48, 36, 24, 0.16)';
      ctx.shadowBlur = 12;
      ctx.shadowOffsetY = 4;
      ctx.fillStyle = '#f4efd4';
      ctx.fillRect(-box.w / 2, -box.h / 2, box.w, box.h);
      ctx.restore();

      ctx.fillStyle = '#1e1c1a';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `600 38px ${SCRIPT_STACK}`;
      ctx.fillText(truncateText(ctx, titleText.trim(), box.w - 135), -box.w / 2 + 24, 2);

      ctx.textAlign = 'right';
      ctx.font = `500 16px ${SANS_STACK}`;
      ctx.fillStyle = '#5c4f41';
      ctx.fillText('CATALOG', box.w / 2 - 22, 4);
      ctx.restore();
    } else if (box.id === 'footer-signature') {
      const footerHeadline =
        layout?.textOverrides && 'footer-signature' in layout.textOverrides
          ? layout.textOverrides['footer-signature']
          : getDefaultPosterElementText('footer-signature', 'kraft-lookbook', items, lookLabel);
      const totalSegment =
        totalCents > 0
          ? `TOTAL ${formatCompactPrice(totalCents / 100)}`
          : `${visibleItems.length} ITEMS`;

      ctx.save();
      ctx.translate(box.x + box.w / 2, box.y + box.h / 2);
      ctx.rotate(box.angle);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      if (footerHeadline.trim()) {
        ctx.fillStyle = '#1e1b18';
        ctx.font = `600 54px ${SCRIPT_STACK}`;
        ctx.fillText(truncateText(ctx, footerHeadline.trim(), box.w + 40), 0, -28);
      }

      ctx.fillStyle = '#332d28';
      ctx.font = `500 17px ${SANS_STACK}`;
      ctx.fillText(`EFFORTLESS. SIMPLE. LOOK.  ·  ${totalSegment}`, 0, 26);

      ctx.fillStyle = '#24201c';
      ctx.font = `600 20px ${SANS_STACK}`;
      ctx.fillText('F I T C H E C K', 0, 58);
      ctx.restore();
    }
  }

  // Black metallic binder clip clamping top-right of kraft stack & header-tape
  drawBlackBinderClip(ctx, 676, 48, 148, 152, 4 * DEG);
}

// =============================================================================
// Public Entry Point
// =============================================================================

export function drawOutfitPoster(input: PosterDrawInput): void {
  const { ctx, width, height, theme } = input;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, width, height);

  if (theme.id === 'sky-scrapbook') {
    drawSkyScrapbookPoster(input);
  } else if (theme.id === 'kraft-lookbook') {
    drawKraftLookbookPoster(input);
  } else {
    drawEditorialPinkPoster(input);
  }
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
