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
}

export const POSTER_THEMES: Record<PosterThemeId, PosterTheme> = {
  burgundy: {
    id: 'burgundy',
    label: '复古酒红',
    swatch: '#73212c',
    canvasBg: '#fbf8f3',
    titleColor: '#73212c',
    dotColor: 'rgba(115, 33, 44, 0.88)',
    dotSecondary: 'rgba(154, 70, 82, 0.45)',
    tapeBg: '#eadfc9',
    tapeText: '#2c181b',
    cardBg: '#fcf6ec',
    cardBorder: '#dfd3c3',
    stringColor: '#cbb79d',
    eyeletColor: '#3a2b2d',
    labelBg: '#1f1d1d',
    labelText: '#ffffff',
    totalBg: '#73212c',
    totalText: '#ffffff',
  },
  'dusty-blue': {
    id: 'dusty-blue',
    label: '雾霾柔蓝',
    swatch: '#5c7da8',
    canvasBg: '#f9fbfe',
    titleColor: '#4c6d99',
    dotColor: 'rgba(92, 125, 168, 0.82)',
    dotSecondary: 'rgba(143, 169, 201, 0.45)',
    tapeBg: '#e4ecf6',
    tapeText: '#263a54',
    cardBg: '#ffffff',
    cardBorder: '#d2deee',
    stringColor: '#a8bbd3',
    eyeletColor: '#3d5678',
    labelBg: '#1f1d1d',
    labelText: '#ffffff',
    totalBg: '#5c7da8',
    totalText: '#ffffff',
  },
  'soft-purple': {
    id: 'soft-purple',
    label: '柔雾浅紫',
    swatch: '#7b689c',
    canvasBg: '#fbf9fd',
    titleColor: '#6b568e',
    dotColor: 'rgba(123, 104, 156, 0.82)',
    dotSecondary: 'rgba(173, 156, 204, 0.48)',
    tapeBg: '#ebe4f4',
    tapeText: '#35274a',
    cardBg: '#fdfaff',
    cardBorder: '#ddd3ec',
    stringColor: '#bbaed0',
    eyeletColor: '#4b3b66',
    labelBg: '#1f1d1d',
    labelText: '#ffffff',
    totalBg: '#7b689c',
    totalText: '#ffffff',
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
}

export const POSTER_WIDTH = 1080;
export const POSTER_HEIGHT = 1350;

const FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif';

interface TagPlacement {
  x: number;
  y: number;
  w: number;
  h: number;
  angle: number;
  stringTargetX: number;
  stringTargetY: number;
}

function getTagPlacements(count: number): TagPlacement[] {
  if (count <= 0) return [];
  if (count === 1) {
    return [{ x: 742, y: 470, w: 264, h: 350, angle: 0.055, stringTargetX: 890, stringTargetY: 270 }];
  }
  if (count === 2) {
    return [
      { x: 64, y: 500, w: 260, h: 344, angle: -0.058, stringTargetX: 165, stringTargetY: 280 },
      { x: 752, y: 455, w: 260, h: 344, angle: 0.052, stringTargetX: 900, stringTargetY: 275 },
    ];
  }
  if (count === 3) {
    return [
      { x: 56, y: 505, w: 252, h: 334, angle: -0.06, stringTargetX: 158, stringTargetY: 285 },
      { x: 760, y: 390, w: 250, h: 330, angle: 0.052, stringTargetX: 902, stringTargetY: 245 },
      { x: 754, y: 785, w: 236, h: 312, angle: -0.036, stringTargetX: 878, stringTargetY: 720 },
    ];
  }
  if (count === 4) {
    return [
      { x: 52, y: 395, w: 240, h: 316, angle: -0.055, stringTargetX: 148, stringTargetY: 248 },
      { x: 58, y: 775, w: 234, h: 308, angle: 0.038, stringTargetX: 170, stringTargetY: 710 },
      { x: 776, y: 390, w: 240, h: 316, angle: 0.05, stringTargetX: 912, stringTargetY: 245 },
      { x: 772, y: 780, w: 234, h: 308, angle: -0.04, stringTargetX: 888, stringTargetY: 712 },
    ];
  }
  return [
    { x: 48, y: 365, w: 232, h: 304, angle: -0.055, stringTargetX: 145, stringTargetY: 235 },
    { x: 52, y: 715, w: 226, h: 296, angle: 0.035, stringTargetX: 162, stringTargetY: 660 },
    { x: 788, y: 350, w: 232, h: 304, angle: 0.05, stringTargetX: 920, stringTargetY: 230 },
    { x: 784, y: 690, w: 222, h: 290, angle: -0.038, stringTargetX: 902, stringTargetY: 635 },
    { x: 750, y: 1005, w: 212, h: 256, angle: 0.042, stringTargetX: 860, stringTargetY: 965 },
  ];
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

function drawPolkaDots(ctx: CanvasRenderingContext2D, width: number, height: number, theme: PosterTheme) {
  const dots: Array<[number, number, number, boolean]> = [
    [40, height - 320, 26, true],
    [130, height - 270, 28, false],
    [76, height - 200, 30, true],
    [195, height - 185, 24, true],
    [55, height - 95, 28, false],
    [152, height - 70, 32, true],
    [270, height - 98, 22, true],
    [350, height - 42, 26, false],
    [680, height - 58, 24, false],
    [760, height - 110, 28, true],
    [855, height - 62, 32, true],
    [955, height - 125, 26, false],
    [1035, height - 65, 30, true],
    [1005, height - 235, 24, true],
    [912, height - 260, 22, false],
    [width - 42, height - 340, 26, true],
  ];

  for (const [cx, cy, r, primary] of dots) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = primary ? theme.dotColor : theme.dotSecondary;
    ctx.fill();
  }
}

function drawTitleAndTape(
  ctx: CanvasRenderingContext2D,
  width: number,
  lookLabel: string,
  theme: PosterTheme,
) {
  // Bold condensed 3D editorial masthead ("THE OUTFITS")
  ctx.save();
  ctx.translate(width / 2, 134);
  ctx.scale(1, 1.18);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 156px ${FONT_STACK}`;

  // Soft 3D stacked extrusion depth layers
  const depthLayers = 5;
  for (let i = depthLayers; i >= 1; i--) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.085)';
    ctx.fillText('THE OUTFITS', i * 1.4, i * 1.8, width - 56);
  }

  // Front face with subtle crisp elevation shadow
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.22)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetX = 4;
  ctx.shadowOffsetY = 7;
  ctx.fillStyle = theme.titleColor;
  ctx.fillText('THE OUTFITS', 0, 0, width - 56);
  ctx.restore();

  // Very subtle top-edge highlight stroke for tactile 3D relief
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
  ctx.strokeText('THE OUTFITS', 0, -1, width - 56);
  ctx.restore();

  // Slightly tilted masking tape sticker ("LOOK 01") tucked over top-left
  const label = (lookLabel.trim() || 'LOOK 01').slice(0, 12).toUpperCase();
  ctx.save();
  ctx.translate(182, 56);
  ctx.rotate(-0.075);
  ctx.shadowColor = 'rgba(0,0,0,0.12)';
  ctx.shadowBlur = 12;
  ctx.shadowOffsetY = 4;
  drawRoundedRect(ctx, -118, -31, 236, 62, 6);
  ctx.fillStyle = theme.tapeBg;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = 'rgba(0,0,0,0.07)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = theme.tapeText;
  ctx.font = `800 34px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 0, 1, 206);
  ctx.restore();
}

function drawPersonStage(
  ctx: CanvasRenderingContext2D,
  personImage: HTMLImageElement | null,
  portraitMode: PosterPortraitMode,
  theme: PosterTheme,
) {
  const stageX = 278;
  const stageY = 236;
  const stageW = 524;
  const stageH = 975;

  if (!personImage) {
    ctx.save();
    drawRoundedRect(ctx, stageX + 36, stageY + 120, stageW - 72, 680, 28);
    ctx.fillStyle = theme.cardBg;
    ctx.fill();
    ctx.strokeStyle = theme.cardBorder;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = theme.titleColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 30px ${FONT_STACK}`;
    ctx.fillText('暂无试穿人物图', stageX + stageW / 2, stageY + 440);
    ctx.font = `500 22px ${FONT_STACK}`;
    ctx.fillText('先上传形象或生成试穿后再导出', stageX + stageW / 2, stageY + 492);
    ctx.restore();
    return;
  }

  // Fit the FULL image inside the center stage without ever cropping heads/edges
  const iw = personImage.naturalWidth || personImage.width;
  const ih = personImage.naturalHeight || personImage.height;
  const maxInnerW = stageW - 44;
  const maxInnerH = stageH - 70;
  const fitScale = iw > 0 && ih > 0 ? Math.min(maxInnerW / iw, maxInnerH / ih) : 1;
  const drawW = Math.round(iw * fitScale);
  const drawH = Math.round(ih * fitScale);
  const drawX = Math.round(stageX + (stageW - drawW) / 2);
  const drawY = Math.round(stageY + (stageH - drawH) / 2);

  ctx.save();
  if (portraitMode === 'soft-cutout') {
    const pad = 14;
    const cardX = drawX - pad;
    const cardY = drawY - pad;
    const cardW = drawW + pad * 2;
    const cardH = drawH + pad * 2;

    // Ground shadow directly below fitted sticker
    ctx.beginPath();
    ctx.ellipse(stageX + stageW / 2, cardY + cardH + 14, Math.min(cardW * 0.36, 175), 18, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,0.08)';
    ctx.fill();

    // Soft white sticker border wrapping the complete image (zero cropping)
    drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 36);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.12)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 10;
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();

    ctx.save();
    drawRoundedRect(ctx, drawX, drawY, drawW, drawH, 24);
    ctx.clip();
    ctx.drawImage(personImage, drawX, drawY, drawW, drawH);
    ctx.restore();

    drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 36);
    ctx.strokeStyle = theme.cardBorder;
    ctx.lineWidth = 2.5;
    ctx.stroke();
  } else {
    const pad = 10;
    drawRoundedRect(ctx, drawX - pad, drawY - pad, drawW + pad * 2, drawH + pad * 2, 22);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.12)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 10;
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();

    ctx.save();
    drawRoundedRect(ctx, drawX, drawY, drawW, drawH, 14);
    ctx.clip();
    ctx.drawImage(personImage, drawX, drawY, drawW, drawH);
    ctx.restore();
  }
  ctx.restore();
}

function drawHangTag(
  ctx: CanvasRenderingContext2D,
  item: PosterGarmentItem & { image: HTMLImageElement | null },
  p: TagPlacement,
  theme: PosterTheme,
) {
  const cx = p.x + p.w / 2;
  const cy = p.y + p.h / 2;

  // Cotton twine string connecting top of poster to eyelet
  const localEyeletY = -p.h / 2 + 28;
  const eyeletWorldX = cx - Math.sin(p.angle) * localEyeletY;
  const eyeletWorldY = cy + Math.cos(p.angle) * localEyeletY;

  ctx.save();
  ctx.strokeStyle = theme.stringColor;
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(p.stringTargetX, p.stringTargetY);
  ctx.quadraticCurveTo(
    (p.stringTargetX + eyeletWorldX) / 2 + (p.angle > 0 ? 20 : -20),
    (p.stringTargetY + eyeletWorldY) / 2,
    eyeletWorldX,
    eyeletWorldY,
  );
  ctx.stroke();
  ctx.restore();

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(p.angle);

  // Paper hang-tag polygon (chamfered top corners)
  const hw = p.w / 2;
  const hh = p.h / 2;
  const cut = 34;

  ctx.beginPath();
  ctx.moveTo(-hw + cut, -hh);
  ctx.lineTo(hw - cut, -hh);
  ctx.lineTo(hw, -hh + cut);
  ctx.lineTo(hw, hh - 10);
  ctx.quadraticCurveTo(hw, hh, hw - 10, hh);
  ctx.lineTo(-hw + 10, hh);
  ctx.quadraticCurveTo(-hw, hh, -hw, hh - 10);
  ctx.lineTo(-hw, -hh + cut);
  ctx.closePath();

  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.12)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetX = 4;
  ctx.shadowOffsetY = 8;
  ctx.fillStyle = theme.cardBg;
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = theme.cardBorder;
  ctx.lineWidth = 2;
  ctx.stroke();

  // Eyelet ring
  ctx.beginPath();
  ctx.arc(0, -hh + 28, 13, 0, Math.PI * 2);
  ctx.fillStyle = theme.eyeletColor;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(0, -hh + 28, 6.5, 0, Math.PI * 2);
  ctx.fillStyle = theme.canvasBg;
  ctx.fill();

  // Garment photo window
  const imgPad = 18;
  const imgTop = -hh + 56;
  const imgW = p.w - imgPad * 2;
  const imgH = p.h - 122;

  ctx.save();
  drawRoundedRect(ctx, -hw + imgPad, imgTop, imgW, imgH, 8);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.clip();
  if (item.image) {
    drawImageContain(ctx, item.image, -hw + imgPad + 6, imgTop + 6, imgW - 12, imgH - 12);
  } else {
    ctx.fillStyle = theme.titleColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `600 22px ${FONT_STACK}`;
    ctx.fillText(item.slotLabel, 0, imgTop + imgH / 2);
  }
  ctx.restore();

  // Slot caption inside tag footer
  ctx.fillStyle = '#5f5b57';
  ctx.font = `600 18px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const shortName = truncateText(ctx, `${item.slotLabel} · ${item.name}`, imgW - 4);
  ctx.fillText(shortName, 0, hh - 46);

  // Dark tilted price sticker strip at bottom of tag
  const priceText = formatPosterPrice(item.priceYuan);

  ctx.save();
  ctx.translate(0, hh - 10);
  ctx.rotate(p.angle > 0 ? -0.04 : 0.04);
  ctx.font = `800 24px ${FONT_STACK}`;
  const pillW = Math.max(122, ctx.measureText(priceText).width + 38);
  drawRoundedRect(ctx, -pillW / 2, -20, pillW, 40, 6);
  ctx.fillStyle = theme.labelBg;
  ctx.fill();
  ctx.fillStyle = theme.labelText;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(priceText, 0, 1);
  ctx.restore();

  ctx.restore();
}

function drawTotalBadge(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  items: PosterGarmentItem[],
  theme: PosterTheme,
) {
  const totalCents = calculatePosterTotalCents(items);
  const label = totalCents > 0 ? `TOTAL ${formatPosterPrice(totalCents / 100)}` : 'FITCHECK AI';

  ctx.save();
  ctx.font = `800 28px ${FONT_STACK}`;
  const pillW = Math.max(240, ctx.measureText(label).width + 64);
  const x = (width - pillW) / 2;
  const y = height - 92;
  ctx.shadowColor = 'rgba(0,0,0,0.12)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 5;
  drawRoundedRect(ctx, x, y, pillW, 56, 28);
  ctx.fillStyle = theme.totalBg;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = theme.totalText;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, width / 2, y + 29);
  ctx.restore();
}

export function drawOutfitPoster(input: PosterDrawInput): void {
  const { ctx, width, height, theme, lookLabel, personImage, portraitMode, items } = input;
  ctx.clearRect(0, 0, width, height);

  // Base paper background
  ctx.fillStyle = theme.canvasBg;
  ctx.fillRect(0, 0, width, height);

  // Decorative sticker polka dots (switches instantly with theme)
  drawPolkaDots(ctx, width, height, theme);

  // Top title + tilted masking tape
  drawTitleAndTape(ctx, width, lookLabel, theme);

  // Centered outfit portrait
  drawPersonStage(ctx, personImage, portraitMode, theme);

  // Floating garment hang-tags
  const visibleItems = items.slice(0, 5);
  const placements = getTagPlacements(visibleItems.length);
  visibleItems.forEach((item, idx) => {
    const placement = placements[idx];
    if (placement) {
      drawHangTag(ctx, item, placement, theme);
    }
  });

  // Bottom total price pill
  drawTotalBadge(ctx, width, height, items, theme);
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
