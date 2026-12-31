import { getPresetAvatarById } from './preset-avatars';
import type { TryOnAvatarSource, TryOnSlotKey } from './tryon-shared';

export const LOCAL_FALLBACK_WATERMARK_TEXT = '本地简易预览（非 AI 试穿效果）';

export interface LocalPreviewSlotItem {
  slot: TryOnSlotKey;
  label: string;
  imageDataUrl: string | null;
}

export interface LocalPreviewInput {
  avatarSource: TryOnAvatarSource;
  presetAvatarId: string;
  avatarImageDataUrl: string | null;
  activeSlots: LocalPreviewSlotItem[];
  variant?: 'fallback' | 'generating_placeholder';
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('LOAD_PREVIEW_IMAGE_FAILED'));
    img.src = src;
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

const SLOT_LAYOUT_BOX: Record<
  TryOnSlotKey,
  { x: number; y: number; w: number; h: number; badge: string; color: string }
> = {
  top: { x: 162, y: 170, w: 156, h: 150, badge: '上装', color: '#ea580c' },
  bottom: { x: 166, y: 318, w: 148, h: 185, badge: '下装', color: '#2563eb' },
  outerwear: { x: 128, y: 160, w: 224, h: 205, badge: '外套', color: '#059669' },
  accessory: { x: 300, y: 86, w: 112, h: 98, badge: '配饰', color: '#7c3aed' },
};

/**
 * Pure client-side Canvas fallback preview.
 * Zero network requests, zero server cost, zero quota deduction.
 */
export async function renderLocalFallbackPreviewDataUrl(
  input: LocalPreviewInput,
): Promise<string> {
  const width = 480;
  const height = 640;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('CANVAS_NOT_SUPPORTED');
  }

  // Clean background
  ctx.fillStyle = '#f4f4f5';
  ctx.fillRect(0, 0, width, height);

  drawRoundedRect(ctx, 16, 16, width - 32, height - 32, 20);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#e4e4e7';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Draw original base avatar
  const avatarSrc =
    input.avatarSource === 'L1_PRESET'
      ? getPresetAvatarById(input.presetAvatarId).svgUrl
      : input.avatarImageDataUrl;

  if (avatarSrc) {
    try {
      const avatarImg = await loadImageElement(avatarSrc);
      const scale = Math.min((width - 80) / avatarImg.width, (height - 150) / avatarImg.height);
      const drawW = avatarImg.width * scale;
      const drawH = avatarImg.height * scale;
      const drawX = (width - drawW) / 2;
      const drawY = 66 + (height - 150 - drawH) / 2;
      ctx.drawImage(avatarImg, drawX, drawY, drawW, drawH);
    } catch {
      ctx.fillStyle = '#71717a';
      ctx.font = 'bold 14px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('原始人物底座预览', width / 2, 280);
    }
  }

  // Overlay active slots without overwriting original avatar
  const ordered = [...input.activeSlots].sort((a, b) => {
    const order: Record<TryOnSlotKey, number> = { bottom: 0, top: 1, outerwear: 2, accessory: 3 };
    return order[a.slot] - order[b.slot];
  });

  for (const item of ordered) {
    const box = SLOT_LAYOUT_BOX[item.slot];
    ctx.save();
    ctx.globalAlpha = 0.92;
    drawRoundedRect(ctx, box.x, box.y, box.w, box.h, 12);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = box.color;
    ctx.lineWidth = 2.5;
    ctx.stroke();

    if (item.imageDataUrl) {
      try {
        const garmentImg = await loadImageElement(item.imageDataUrl);
        const pad = 8;
        const scale = Math.min((box.w - pad * 2) / garmentImg.width, (box.h - 28) / garmentImg.height);
        const gw = garmentImg.width * scale;
        const gh = garmentImg.height * scale;
        const gx = box.x + (box.w - gw) / 2;
        const gy = box.y + 22 + (box.h - 28 - gh) / 2;
        ctx.drawImage(garmentImg, gx, gy, gw, gh);
      } catch {
        // Text fallback below
      }
    }

    drawRoundedRect(ctx, box.x + 6, box.y + 6, 46, 18, 6);
    ctx.fillStyle = box.color;
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 10px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(box.badge, box.x + 29, box.y + 18);

    ctx.fillStyle = '#18181b';
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(item.label.slice(0, 8), box.x + 58, box.y + 18);
    ctx.restore();
  }

  const isGeneratingPlaceholder = input.variant === 'generating_placeholder';

  // Prominent top watermark banner
  drawRoundedRect(ctx, 28, 28, width - 56, 36, 10);
  ctx.fillStyle = isGeneratingPlaceholder ? '#f4f4f5' : '#fef3c7';
  ctx.fill();
  ctx.strokeStyle = isGeneratingPlaceholder ? '#a1a1aa' : '#f59e0b';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = isGeneratingPlaceholder ? '#3f3f46' : '#92400e';
  ctx.font = 'bold 14px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(
    isGeneratingPlaceholder ? 'AI 构图预览 · 正在云端渲染中...' : LOCAL_FALLBACK_WATERMARK_TEXT,
    width / 2,
    51,
  );

  // Diagonal subtle watermark across image
  if (!isGeneratingPlaceholder) {
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(-Math.PI / 8);
    ctx.fillStyle = 'rgba(146, 64, 14, 0.16)';
    ctx.font = 'bold 26px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('本地简易预览 · 非 AI 试穿', 0, 0);
    ctx.restore();
  }

  // Footer note
  drawRoundedRect(ctx, 28, height - 66, width - 56, 38, 10);
  ctx.fillStyle = '#f4f4f5';
  ctx.fill();
  ctx.fillStyle = '#52525b';
  ctx.font = '12px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(
    isGeneratingPlaceholder
      ? '本地构图占位预览 · 正式 AI 试穿成片生成后将自动替换'
      : '仅浏览器本地合成 · 未调用付费接口 · 未扣减今日额度',
    width / 2,
    height - 43,
  );

  return canvas.toDataURL('image/png');
}
