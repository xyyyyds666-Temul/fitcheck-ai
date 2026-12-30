export type PosterThemeId = 'burgundy' | 'dusty-blue' | 'soft-purple';

export type PosterPortraitMode = 'full' | 'soft-cutout';

export interface PosterTheme {
  id: PosterThemeId;
  label: string;
  swatch: string;
  canvasBg: string;
  titleColor: string;
  dotColor: string;
  dotSecondary: string;
  tapeBg: string;
  tapeText: string;
  cardBg: string;
  cardBorder: string;
  stringColor: string;
  eyeletColor: string;
  labelBg: string;
  labelText: string;
  totalBg: string;
  totalText: string;
  stickyBg: string;
  stickyBorder: string;
  stickyInk: string;
  arrowColor: string;
}

export const POSTER_THEMES: Record<PosterThemeId, PosterTheme> = {
  burgundy: {
    id: 'burgundy',
    label: '复古酒红',
    swatch: '#73212c',
    canvasBg: '#faf7f2',
    titleColor: '#73212c',
    dotColor: 'rgba(115, 33, 44, 0.88)',
    dotSecondary: 'rgba(154, 70, 82, 0.45)',
    tapeBg: '#eadfc9',
    tapeText: '#2c181b',
    cardBg: '#ffffff',
    cardBorder: '#e5ddd0',
    stringColor: '#cbb79d',
    eyeletColor: '#3a2b2d',
    labelBg: '#1f1d1d',
    labelText: '#ffffff',
    totalBg: '#73212c',
    totalText: '#ffffff',
    stickyBg: '#f9ca28',
    stickyBorder: '#e7b512',
    stickyInk: '#261a14',
    arrowColor: '#73212c',
  },
  'dusty-blue': {
    id: 'dusty-blue',
    label: '雾霾柔蓝',
    swatch: '#5c7da8',
    canvasBg: '#faf9f5',
    titleColor: '#4c6d99',
    dotColor: 'rgba(92, 125, 168, 0.82)',
    dotSecondary: 'rgba(143, 169, 201, 0.45)',
    tapeBg: '#e4ecf6',
    tapeText: '#263a54',
    cardBg: '#ffffff',
    cardBorder: '#e2e6ec',
    stringColor: '#a8bbd3',
    eyeletColor: '#3d5678',
    labelBg: '#1f1d1d',
    labelText: '#ffffff',
    totalBg: '#5c7da8',
    totalText: '#ffffff',
    stickyBg: '#f9c823',
    stickyBorder: '#e6b410',
    stickyInk: '#1f1d1a',
    arrowColor: '#4c6d99',
  },
  'soft-purple': {
    id: 'soft-purple',
    label: '柔雾浅紫',
    swatch: '#7b689c',
    canvasBg: '#fbf9f8',
    titleColor: '#6b568e',
    dotColor: 'rgba(123, 104, 156, 0.82)',
    dotSecondary: 'rgba(173, 156, 204, 0.48)',
    tapeBg: '#ebe4f4',
    tapeText: '#35274a',
    cardBg: '#ffffff',
    cardBorder: '#e3dce9',
    stringColor: '#bbaed0',
    eyeletColor: '#4b3b66',
    labelBg: '#1f1d1d',
    labelText: '#ffffff',
    totalBg: '#7b689c',
    totalText: '#ffffff',
    stickyBg: '#f9d24c',
    stickyBorder: '#e5bb2a',
    stickyInk: '#251e2c',
    arrowColor: '#6b568e',
  },
};

export const POSTER_THEME_LIST: PosterTheme[] = [
  POSTER_THEMES.burgundy,
  POSTER_THEMES['dusty-blue'],
  POSTER_THEMES['soft-purple'],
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
  portraitMode: PosterPortraitMode;
  items: Array<PosterGarmentItem & { image: HTMLImageElement | null }>;
  layout?: PosterLayoutState;
}

export const POSTER_WIDTH = 1080;
export const POSTER_HEIGHT = 1350;

export const HERO_STAGE_DEFAULT = {
  x: 250,
  y: 216,
  w: 580,
  h: 760,
  angle: -0.012,
} as const;

export const HERO_FACE_SAFE_ZONE = {
  x: 250,
  y: 216,
  w: 580,
  h: 260,
} as const;

export const TOTAL_NOTE_DEFAULT = {
  x: 56,
  y: 1126,
  w: 396,
  h: 144,
  angle: -0.022,
} as const;

export type PosterElementKind = 'person' | 'garment' | 'note' | 'total';

export interface PosterElementBox {
  id: string;
  kind: PosterElementKind;
  label: string;
  itemIndex?: number;
  x: number;
  y: number;
  w: number;
  h: number;
  angle: number;
}

export interface PosterElementOffset {
  dx: number;
  dy: number;
}

export interface PosterLayoutState {
  offsets: Record<string, PosterElementOffset>;
  zOrder: string[];
  locked: boolean;
}

const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif';

const HANDWRITTEN_STACK =
  '"Kaiti SC", "STKaiti", "KaiTi", "DFKai-SB", "Bradley Hand", "Segoe Print", "PingFang SC", cursive, sans-serif';

interface PolaroidPlacement {
  x: number;
  y: number;
  w: number;
  h: number;
  angle: number;
  noteX: number;
  noteY: number;
  noteW: number;
  noteH: number;
  noteAngle: number;
}

function getPolaroidPlacements(count: number): PolaroidPlacement[] {
  if (count <= 0) return [];
  if (count === 1) {
    return [
      {
        x: 34,
        y: 500,
        w: 280,
        h: 320,
        angle: -0.055,
        noteX: 28,
        noteY: 836,
        noteW: 296,
        noteH: 124,
        noteAngle: -0.03,
      },
    ];
  }
  if (count === 2) {
    return [
      {
        x: 32,
        y: 502,
        w: 276,
        h: 316,
        angle: -0.055,
        noteX: 28,
        noteY: 836,
        noteW: 292,
        noteH: 124,
        noteAngle: -0.03,
      },
      {
        x: 764,
        y: 586,
        w: 280,
        h: 320,
        angle: 0.05,
        noteX: 724,
        noteY: 936,
        noteW: 324,
        noteH: 128,
        noteAngle: 0.025,
      },
    ];
  }
  if (count === 3) {
    return [
      {
        x: 28,
        y: 500,
        w: 262,
        h: 300,
        angle: -0.052,
        noteX: 24,
        noteY: 814,
        noteW: 276,
        noteH: 116,
        noteAngle: -0.028,
      },
      {
        x: 786,
        y: 502,
        w: 262,
        h: 300,
        angle: 0.048,
        noteX: 774,
        noteY: 816,
        noteW: 280,
        noteH: 116,
        noteAngle: 0.026,
      },
      {
        x: 760,
        y: 944,
        w: 232,
        h: 264,
        angle: -0.035,
        noteX: 488,
        noteY: 1138,
        noteW: 252,
        noteH: 112,
        noteAngle: 0.02,
      },
    ];
  }
  if (count === 4) {
    return [
      {
        x: 22,
        y: 500,
        w: 240,
        h: 272,
        angle: -0.048,
        noteX: 20,
        noteY: 782,
        noteW: 250,
        noteH: 102,
        noteAngle: -0.024,
      },
      {
        x: 34,
        y: 898,
        w: 214,
        h: 214,
        angle: 0.036,
        noteX: 256,
        noteY: 974,
        noteW: 236,
        noteH: 98,
        noteAngle: -0.02,
      },
      {
        x: 812,
        y: 500,
        w: 240,
        h: 272,
        angle: 0.046,
        noteX: 804,
        noteY: 782,
        noteW: 252,
        noteH: 102,
        noteAngle: 0.024,
      },
      {
        x: 816,
        y: 902,
        w: 234,
        h: 262,
        angle: -0.036,
        noteX: 540,
        noteY: 1140,
        noteW: 260,
        noteH: 106,
        noteAngle: 0.02,
      },
    ];
  }
  return [
    {
      x: 18,
      y: 184,
      w: 212,
      h: 236,
      angle: -0.04,
      noteX: 16,
      noteY: 428,
      noteW: 216,
      noteH: 94,
      noteAngle: -0.02,
    },
    {
      x: 22,
      y: 540,
      w: 232,
      h: 260,
      angle: 0.038,
      noteX: 20,
      noteY: 810,
      noteW: 242,
      noteH: 98,
      noteAngle: -0.022,
    },
    {
      x: 850,
      y: 184,
      w: 212,
      h: 236,
      angle: 0.04,
      noteX: 848,
      noteY: 428,
      noteW: 216,
      noteH: 94,
      noteAngle: 0.02,
    },
    {
      x: 822,
      y: 540,
      w: 232,
      h: 260,
      angle: -0.036,
      noteX: 814,
      noteY: 810,
      noteW: 244,
      noteH: 98,
      noteAngle: 0.022,
    },
    {
      x: 814,
      y: 928,
      w: 226,
      h: 250,
      angle: 0.03,
      noteX: 540,
      noteY: 1144,
      noteW: 256,
      noteH: 102,
      noteAngle: -0.02,
    },
  ];
}

export function getDefaultPosterBoxes(
  itemsCount: number,
  itemLabels?: string[],
): PosterElementBox[] {
  const safeCount = Math.max(0, Math.min(5, Math.floor(itemsCount)));
  const placements = getPolaroidPlacements(safeCount);
  const boxes: PosterElementBox[] = [
    {
      id: 'person',
      kind: 'person',
      label: '穿搭主图',
      x: HERO_STAGE_DEFAULT.x,
      y: HERO_STAGE_DEFAULT.y,
      w: HERO_STAGE_DEFAULT.w,
      h: HERO_STAGE_DEFAULT.h,
      angle: HERO_STAGE_DEFAULT.angle,
    },
  ];

  placements.forEach((p, idx) => {
    const label = itemLabels?.[idx]?.trim() || `单品 ${idx + 1}`;
    boxes.push({
      id: `garment-${idx}`,
      kind: 'garment',
      label: `${label}拍立得`,
      itemIndex: idx,
      x: p.x,
      y: p.y,
      w: p.w,
      h: p.h,
      angle: p.angle,
    });
  });

  placements.forEach((p, idx) => {
    const label = itemLabels?.[idx]?.trim() || `单品 ${idx + 1}`;
    boxes.push({
      id: `note-${idx}`,
      kind: 'note',
      label: `${label}便签`,
      itemIndex: idx,
      x: p.noteX,
      y: p.noteY,
      w: p.noteW,
      h: p.noteH,
      angle: p.noteAngle,
    });
  });

  boxes.push({
    id: 'total',
    kind: 'total',
    label: '总价便签',
    x: TOTAL_NOTE_DEFAULT.x,
    y: TOTAL_NOTE_DEFAULT.y,
    w: TOTAL_NOTE_DEFAULT.w,
    h: TOTAL_NOTE_DEFAULT.h,
    angle: TOTAL_NOTE_DEFAULT.angle,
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
  return { offsets, zOrder, locked };
}

export function buildPosterLayoutStorageKey(userId: string, outfitKey: string): string {
  const safeUserId = (userId || 'anon').trim() || 'anon';
  const safeOutfitKey = (outfitKey || 'empty').trim() || 'empty';
  return `fitcheck:${safeUserId}:poster-layout:${safeOutfitKey}`;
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

export function calculatePosterTotalCents(items: PosterGarmentItem[]): number {
  return items.reduce((sum, item) => {
    if (item.priceYuan === null || !Number.isFinite(item.priceYuan) || item.priceYuan <= 0) {
      return sum;
    }
    return sum + Math.round(item.priceYuan * 100);
  }, 0);
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawImageCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const scale = Math.max(dw / iw, dh / ih);
  const sw = dw / scale;
  const sh = dh / scale;
  const sx = (iw - sw) / 2;
  const sy = (ih - sh) / 2;
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
}

function drawImageContain(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const scale = Math.min(dw / iw, dh / ih);
  const rw = iw * scale;
  const rh = ih * scale;
  const rx = dx + (dw - rw) / 2;
  const ry = dy + (dh - rh) / 2;
  ctx.drawImage(img, rx, ry, rw, rh);
}

function drawPaperTexture(ctx: CanvasRenderingContext2D, width: number, height: number, theme: PosterTheme) {
  ctx.save();
  ctx.fillStyle = theme.canvasBg;
  ctx.fillRect(0, 0, width, height);

  // Subtle editorial paper sheen & hairline magazine frame
  const grad = ctx.createRadialGradient(width * 0.5, height * 0.42, 120, width * 0.5, height * 0.5, width * 0.85);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.45)');
  grad.addColorStop(1, 'rgba(180, 170, 155, 0.09)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}

function drawEditorialHeader(
  ctx: CanvasRenderingContext2D,
  width: number,
  lookLabel: string,
  theme: PosterTheme,
) {
  const label = (lookLabel.trim() || 'LOOK 01').slice(0, 12).toUpperCase();
  ctx.save();
  ctx.fillStyle = theme.titleColor;
  ctx.globalAlpha = 0.86;
  ctx.font = `600 24px ${FONT_STACK}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${label}  ·  FITCHECK  ·  OOTD`, 64, 72);

  // Tiny subtle hairline accent on the right
  ctx.globalAlpha = 0.28;
  ctx.strokeStyle = theme.titleColor;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(width - 170, 72);
  ctx.lineTo(width - 64, 72);
  ctx.stroke();
  ctx.restore();
}

function drawPolaroidFrame(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  angle: number,
  image: HTMLImageElement | null,
  fallbackText: string,
  theme: PosterTheme,
  options?: {
    chinRatio?: number;
    borderPad?: number;
    fitMode?: 'contain' | 'cover';
    innerRadius?: number;
    withTape?: boolean;
  },
) {
  const pad = options?.borderPad ?? 18;
  const chin = Math.round(h * (options?.chinRatio ?? 0.17));
  const fitMode = options?.fitMode ?? 'contain';
  const innerRadius = options?.innerRadius ?? 2;

  ctx.save();
  ctx.translate(x + w / 2, y + h / 2);
  ctx.rotate(angle);

  // Multi-layer soft paper drop shadow
  ctx.save();
  ctx.shadowColor = 'rgba(28, 25, 22, 0.14)';
  ctx.shadowBlur = 32;
  ctx.shadowOffsetX = 4;
  ctx.shadowOffsetY = 14;
  ctx.fillStyle = theme.cardBg;
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.restore();

  // Crisp Polaroid paper border
  ctx.strokeStyle = theme.cardBorder;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(-w / 2, -h / 2, w, h);

  // Optional masking tape strip stuck across top center edge
  if (options?.withTape) {
    ctx.save();
    ctx.translate(0, -h / 2 + 2);
    ctx.rotate(-0.04);
    ctx.fillStyle = theme.tapeBg;
    ctx.globalAlpha = 0.85;
    ctx.shadowColor = 'rgba(0,0,0,0.08)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 2;
    ctx.fillRect(-58, -16, 116, 30);
    ctx.restore();
  }

  // Photo window inside Polaroid
  const imgX = -w / 2 + pad;
  const imgY = -h / 2 + pad;
  const imgW = w - pad * 2;
  const imgH = h - pad - chin;

  ctx.save();
  if (innerRadius > 0) {
    drawRoundedRect(ctx, imgX, imgY, imgW, imgH, innerRadius);
    ctx.clip();
  } else {
    ctx.beginPath();
    ctx.rect(imgX, imgY, imgW, imgH);
    ctx.clip();
  }
  ctx.fillStyle = '#f3f1ed';
  ctx.fillRect(imgX, imgY, imgW, imgH);

  if (image) {
    if (fitMode === 'cover') {
      drawImageCover(ctx, image, imgX, imgY, imgW, imgH);
    } else {
      drawImageContain(ctx, image, imgX, imgY, imgW, imgH);
    }
  } else {
    ctx.fillStyle = theme.titleColor;
    ctx.globalAlpha = 0.72;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `600 22px ${HANDWRITTEN_STACK}`;
    ctx.fillText(fallbackText, 0, imgY + imgH / 2);
  }
  ctx.restore();

  // Subtle inner edge darkening for photo recess depth
  ctx.strokeStyle = 'rgba(0,0,0,0.06)';
  ctx.lineWidth = 1;
  ctx.strokeRect(imgX, imgY, imgW, imgH);

  ctx.restore();
}

function drawStickyNote(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  angle: number,
  topText: string,
  bottomText: string,
  theme: PosterTheme,
  options?: { isTotal?: boolean },
) {
  const isTotal = options?.isTotal ?? false;
  ctx.save();
  ctx.translate(x + w / 2, y + h / 2);
  ctx.rotate(angle);

  // Soft lifted sticky-note shadow
  ctx.save();
  ctx.shadowColor = 'rgba(38, 30, 12, 0.16)';
  ctx.shadowBlur = 22;
  ctx.shadowOffsetX = 3;
  ctx.shadowOffsetY = 10;
  ctx.fillStyle = theme.stickyBg;
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.restore();

  // Subtle adhesive top strip gradient for realism
  const stripGrad = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
  stripGrad.addColorStop(0, 'rgba(255, 255, 255, 0.18)');
  stripGrad.addColorStop(0.28, 'rgba(255, 255, 255, 0.04)');
  stripGrad.addColorStop(1, 'rgba(180, 130, 10, 0.09)');
  ctx.fillStyle = stripGrad;
  ctx.fillRect(-w / 2, -h / 2, w, h);

  ctx.strokeStyle = theme.stickyBorder;
  ctx.lineWidth = 1.2;
  ctx.strokeRect(-w / 2, -h / 2, w, h);

  // Handwritten annotation ink text
  ctx.fillStyle = theme.stickyInk;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  if (isTotal) {
    ctx.font = `700 ${Math.round(h * 0.34)}px ${HANDWRITTEN_STACK}`;
    ctx.fillText(topText, 0, -h * 0.14, w - 34);

    // Subtle hand-drawn underline beneath total price
    const textW = Math.min(ctx.measureText(topText).width * 0.85, w - 60);
    ctx.strokeStyle = theme.stickyInk;
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-textW / 2, h * 0.06);
    ctx.quadraticCurveTo(0, h * 0.1, textW / 2, h * 0.04);
    ctx.stroke();
    ctx.globalAlpha = 1;

    ctx.font = `500 ${Math.round(h * 0.18)}px ${HANDWRITTEN_STACK}`;
    ctx.fillText(bottomText, 0, h * 0.25, w - 34);
  } else {
    ctx.font = `600 ${Math.max(19, Math.round(h * 0.19))}px ${HANDWRITTEN_STACK}`;
    const caption = truncateText(ctx, topText, w - 32);
    ctx.fillText(caption, 0, -h * 0.18);

    ctx.font = `700 ${Math.max(28, Math.round(h * 0.34))}px ${HANDWRITTEN_STACK}`;
    ctx.fillText(bottomText, 0, h * 0.18, w - 32);

    // Casual hand-drawn ink double-tick underline beneath price
    const priceW = Math.min(ctx.measureText(bottomText).width * 0.9, w - 80);
    ctx.strokeStyle = theme.stickyInk;
    ctx.globalAlpha = 0.38;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-priceW / 2, h * 0.36);
    ctx.quadraticCurveTo(0, h * 0.4, priceW / 2, h * 0.33);
    ctx.stroke();
  }

  ctx.restore();
}

function drawHandDrawnArrow(
  ctx: CanvasRenderingContext2D,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  ctrlX: number,
  ctrlY: number,
  color: string,
) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.globalAlpha = 0.65;
  ctx.lineWidth = 2.6;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(fromX, fromY);
  ctx.quadraticCurveTo(ctrlX, ctrlY, toX, toY);
  ctx.stroke();

  const angle = Math.atan2(toY - ctrlY, toX - ctrlX);
  const headLen = 14;
  ctx.beginPath();
  ctx.moveTo(toX, toY);
  ctx.lineTo(toX - headLen * Math.cos(angle - 0.52), toY - headLen * Math.sin(angle - 0.52));
  ctx.moveTo(toX, toY);
  ctx.lineTo(toX - headLen * Math.cos(angle + 0.52), toY - headLen * Math.sin(angle + 0.52));
  ctx.stroke();
  ctx.restore();
}

function drawPersonStage(
  ctx: CanvasRenderingContext2D,
  box: PosterElementBox,
  personImage: HTMLImageElement | null,
  portraitMode: PosterPortraitMode,
  theme: PosterTheme,
) {
  drawPolaroidFrame(
    ctx,
    box.x,
    box.y,
    box.w,
    box.h,
    box.angle,
    personImage,
    '暂无试穿人物图',
    theme,
    {
      borderPad: 22,
      chinRatio: 0.125,
      fitMode: 'contain',
      innerRadius: portraitMode === 'soft-cutout' ? 14 : 2,
      withTape: true,
    },
  );
}

function drawTotalStickyNote(
  ctx: CanvasRenderingContext2D,
  box: PosterElementBox,
  items: PosterGarmentItem[],
  theme: PosterTheme,
) {
  const totalCents = calculatePosterTotalCents(items);
  const topText = totalCents > 0 ? `Total ${formatPosterPrice(totalCents / 100)} ♡` : 'FitCheck AI ♡';
  const bottomText = totalCents > 0 ? '今日穿搭 · 质感记录' : 'OOTD 拍立得日记';

  drawStickyNote(ctx, box.x, box.y, box.w, box.h, box.angle, topText, bottomText, theme, {
    isTotal: true,
  });
}

export function drawOutfitPoster(input: PosterDrawInput): void {
  const { ctx, width, height, theme, lookLabel, personImage, portraitMode, items, layout } = input;
  ctx.clearRect(0, 0, width, height);

  // Clean matte editorial paper background (no polka dots)
  drawPaperTexture(ctx, width, height, theme);

  // Minimal tracked editorial header
  drawEditorialHeader(ctx, width, lookLabel, theme);

  const visibleItems = items.slice(0, 5);
  const defaultBoxes = getDefaultPosterBoxes(
    visibleItems.length,
    visibleItems.map((i) => `${i.slotLabel} · ${i.name}`),
  );
  const boxMap = new Map<string, PosterElementBox>();
  for (const baseBox of defaultBoxes) {
    const rawOffset = layout?.offsets?.[baseBox.id];
    const clamped = rawOffset
      ? clampPosterOffset(baseBox, rawOffset, width, height)
      : { dx: 0, dy: 0 };
    boxMap.set(baseBox.id, {
      ...baseBox,
      x: baseBox.x + clamped.dx,
      y: baseBox.y + clamped.dy,
    });
  }

  const orderedIds = resolvePosterZOrder(
    defaultBoxes.map((b) => b.id),
    layout?.zOrder,
  );

  // Optional hand-drawn arrow connecting Total note to last garment note when reasonably close
  if (visibleItems.length >= 2) {
    const totalBox = boxMap.get('total');
    const targetNoteBox = boxMap.get(`note-${visibleItems.length - 1}`);
    if (totalBox && targetNoteBox) {
      const fromX = totalBox.x + totalBox.w + 18;
      const fromY = totalBox.y + totalBox.h * 0.45;
      const toX = targetNoteBox.x - 16;
      const toY = targetNoteBox.y + targetNoteBox.h * 0.42;
      const dist = Math.hypot(toX - fromX, toY - fromY);
      if (toX - fromX > 24 && dist < 360) {
        drawHandDrawnArrow(
          ctx,
          fromX,
          fromY,
          toX,
          toY,
          (fromX + toX) / 2,
          Math.min(fromY, toY) - 24,
          theme.arrowColor,
        );
      }
    }
  }

  for (const id of orderedIds) {
    const box = boxMap.get(id);
    if (!box) continue;
    if (box.kind === 'person') {
      drawPersonStage(ctx, box, personImage, portraitMode, theme);
    } else if (box.kind === 'garment' && box.itemIndex !== undefined) {
      const item = visibleItems[box.itemIndex];
      if (!item) continue;
      drawPolaroidFrame(
        ctx,
        box.x,
        box.y,
        box.w,
        box.h,
        box.angle,
        item.image,
        item.slotLabel,
        theme,
        {
          borderPad: 16,
          chinRatio: 0.16,
          fitMode: 'contain',
          innerRadius: 2,
        },
      );
    } else if (box.kind === 'note' && box.itemIndex !== undefined) {
      const item = visibleItems[box.itemIndex];
      if (!item) continue;
      drawStickyNote(
        ctx,
        box.x,
        box.y,
        box.w,
        box.h,
        box.angle,
        `${item.slotLabel} · ${item.name}`,
        formatPosterPrice(item.priceYuan),
        theme,
      );
    } else if (box.kind === 'total') {
      drawTotalStickyNote(ctx, box, items, theme);
    }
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
  method: 'share' | 'download' | 'longpress';
  message: string;
}

export function isLikelyMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

export async function savePosterBlob(blob: Blob, filename: string): Promise<SavePosterResult> {
  const isMobile = isLikelyMobileDevice();

  // 1. Mobile browsers (iOS Safari / Android Chrome) supporting file share -> Save Image to Photos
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
        return { method: 'longpress', message: '已取消分享；你也可以长按上方海报图片保存到相册。' };
      }
    }
  }

  // 2. Desktop & browsers supporting direct download (only mobile WeChat requires long-press)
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

  // 3. WeChat / older iOS fallback
  return {
    method: 'longpress',
    message: '请长按上方海报图片，在菜单中选择「保存到相册」。',
  };
}
