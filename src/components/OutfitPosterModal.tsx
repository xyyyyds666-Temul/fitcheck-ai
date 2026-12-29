'use client';

import { useEffect, useRef, useState } from 'react';
import {
  POSTER_HEIGHT,
  POSTER_THEME_LIST,
  POSTER_THEMES,
  POSTER_WIDTH,
  type PosterGarmentItem,
  type PosterPortraitMode,
  type PosterThemeId,
  drawOutfitPoster,
  loadImageElement,
  savePosterBlob,
} from '@/lib/outfit-poster';

interface OutfitPosterModalProps {
  open: boolean;
  onClose: () => void;
  personImageUrl: string | null;
  items: PosterGarmentItem[];
  defaultLookLabel?: string;
}

export function OutfitPosterModal({
  open,
  onClose,
  personImageUrl,
  items,
  defaultLookLabel = 'LOOK 01',
}: OutfitPosterModalProps) {
  const [themeId, setThemeId] = useState<PosterThemeId>('dusty-blue');
  const [portraitMode, setPortraitMode] = useState<PosterPortraitMode>('soft-cutout');
  const [lookLabel, setLookLabel] = useState(defaultLookLabel);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const prevOpenRef = useRef(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const loadedAssetsRef = useRef<{
    key: string;
    personImage: HTMLImageElement | null;
    itemImages: Array<HTMLImageElement | null>;
  } | null>(null);

  // Initialize label only on false -> true transition and clear memory on close
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (open && !wasOpen) {
      setLookLabel(defaultLookLabel);
      setNotice(null);
    } else if (!open && wasOpen) {
      loadedAssetsRef.current = null;
      setPreviewUrl(null);
      setNotice(null);
      if (canvasRef.current) {
        canvasRef.current.width = 0;
        canvasRef.current.height = 0;
      }
    }
  }, [open, defaultLookLabel]);

  // Draw poster instantaneously whenever color sticker / portrait mode / look label changes
  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    async function render() {
      setRendering(true);
      try {
        const assetKey = JSON.stringify({
          personImageUrl,
          itemUrls: items.map((i) => i.imageUrl),
        });

        let personImage: HTMLImageElement | null = null;
        let itemImages: Array<HTMLImageElement | null> = [];

        if (loadedAssetsRef.current && loadedAssetsRef.current.key === assetKey) {
          personImage = loadedAssetsRef.current.personImage;
          itemImages = loadedAssetsRef.current.itemImages;
        } else {
          const [pImg, ...iImgs] = await Promise.all([
            loadImageElement(personImageUrl),
            ...items.map((item) => loadImageElement(item.imageUrl)),
          ]);
          if (cancelled) return;
          personImage = pImg;
          itemImages = iImgs;
          loadedAssetsRef.current = { key: assetKey, personImage, itemImages };
        }

        const canvas = canvasRef.current ?? document.createElement('canvas');
        canvasRef.current = canvas;
        canvas.width = POSTER_WIDTH;
        canvas.height = POSTER_HEIGHT;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          if (!cancelled) setNotice('当前浏览器暂不支持海报绘制，请尝试更换浏览器。');
          return;
        }

        drawOutfitPoster({
          ctx,
          width: POSTER_WIDTH,
          height: POSTER_HEIGHT,
          theme: POSTER_THEMES[themeId],
          lookLabel,
          personImage,
          portraitMode,
          items: items.map((item, idx) => ({
            ...item,
            image: itemImages[idx] ?? null,
          })),
        });

        const dataUrl = canvas.toDataURL('image/png');
        if (!cancelled) {
          setPreviewUrl(dataUrl);
        }
      } catch {
        if (!cancelled) {
          setPreviewUrl(null);
          setNotice('海报生成失败，请关闭弹窗后重试。');
        }
      } finally {
        if (!cancelled) setRendering(false);
      }
    }

    void render();
    return () => {
      cancelled = true;
    };
  }, [open, personImageUrl, items, themeId, portraitMode, lookLabel]);

  if (!open) return null;

  async function handleSave() {
    if (saving || rendering || !canvasRef.current) return;
    setSaving(true);
    setNotice(null);
    try {
      // Always export fresh Blob from current canvas to guarantee match with preview & themeId
      const blob = await new Promise<Blob | null>((resolve) =>
        canvasRef.current?.toBlob((b) => resolve(b), 'image/png'),
      );
      if (!blob) {
        setNotice('海报导出失败，请重试或长按左侧预览图保存。');
        return;
      }
      const slug = (lookLabel.trim() || 'look-01')
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-');
      const result = await savePosterBlob(blob, `fitcheck-${slug}-${themeId}.png`);
      setNotice(result.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 backdrop-blur-xs sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="穿搭海报预览与保存"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92dvh] w-full max-w-4xl flex-col overflow-y-auto rounded-3xl border border-zinc-200 bg-white shadow-xl md:flex-row md:overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left: Real <img> poster preview so iOS Safari / WeChat long-press always works */}
        <div className="flex flex-1 shrink-0 items-center justify-center bg-[#f3f1ed] p-4 sm:p-6 md:overflow-auto">
          {previewUrl ? (
            <img
              src={previewUrl}
              alt="穿搭杂志海报预览（可长按保存）"
              className="max-h-[56vh] w-auto max-w-full rounded-xl shadow-md md:max-h-[78vh]"
            />
          ) : (
            <div className="flex h-64 items-center justify-center text-sm text-zinc-500">
              {rendering ? '正在生成海报预览...' : '暂无预览'}
            </div>
          )}
        </div>

        {/* Right: Instant Color Sticker Controls + Save Button */}
        <div className="flex w-full shrink-0 flex-col justify-between gap-4 border-t border-zinc-100 p-4 sm:gap-5 sm:p-5 md:w-80 md:overflow-y-auto md:border-l md:border-t-0">
          <div className="space-y-5">
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-lg font-bold text-zinc-900">穿搭海报</h3>
              <button
                type="button"
                onClick={onClose}
                aria-label="关闭弹窗"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-base text-zinc-600 transition hover:bg-zinc-200"
              >
                ×
              </button>
            </div>

            {/* Instant sticker theme switcher */}
            <div className="grid grid-cols-3 gap-2">
              {POSTER_THEME_LIST.map((theme) => {
                const active = theme.id === themeId;
                return (
                  <button
                    key={theme.id}
                    type="button"
                    onClick={() => {
                      setThemeId(theme.id);
                      setNotice(null);
                    }}
                    className={`flex flex-col items-center gap-1.5 rounded-xl border-2 px-2 py-2.5 text-xs font-semibold transition ${
                      active
                        ? 'border-[#5c7da8] bg-[#edf2f9] text-[#3b5577] shadow-xs'
                        : 'border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300'
                    }`}
                  >
                    <span
                      className="h-6 w-6 rounded-full border border-white shadow-xs"
                      style={{ backgroundColor: theme.swatch }}
                      aria-hidden="true"
                    />
                    <span>{theme.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Portrait presentation mode */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-zinc-700">人物呈现</div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setPortraitMode('soft-cutout')}
                  className={`rounded-xl border px-3 py-2 text-xs font-medium transition ${
                    portraitMode === 'soft-cutout'
                      ? 'border-[#5c7da8] bg-[#5c7da8] text-white'
                      : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:border-zinc-300'
                  }`}
                >
                  柔边贴纸人像
                </button>
                <button
                  type="button"
                  onClick={() => setPortraitMode('full')}
                  className={`rounded-xl border px-3 py-2 text-xs font-medium transition ${
                    portraitMode === 'full'
                      ? 'border-[#5c7da8] bg-[#5c7da8] text-white'
                      : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:border-zinc-300'
                  }`}
                >
                  完整原图框
                </button>
              </div>
            </div>

            {/* Tape label input */}
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-zinc-700">左上角胶带标</span>
              <input
                type="text"
                maxLength={12}
                value={lookLabel}
                onChange={(e) => setLookLabel(e.target.value)}
                placeholder="LOOK 01"
                className="w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:border-[#5c7da8]"
              />
            </label>

            {notice ? (
              <div className="rounded-xl border border-[#c9d7ea] bg-[#edf2f9] px-3 py-2 text-xs leading-relaxed text-[#3b5577]">
                {notice}
              </div>
            ) : items.length === 0 ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">
                先将左侧单品拖入槽位并填写价格，海报就会自动挂上对应吊牌和价格框。
              </div>
            ) : null}
          </div>

          <div className="space-y-2">
            <button
              type="button"
              disabled={saving || rendering || !previewUrl}
              onClick={() => void handleSave()}
              className="w-full rounded-xl bg-[#5c7da8] py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-[#4b6a94] disabled:opacity-50"
            >
              {saving ? '正在保存...' : '保存到本地 / 相册'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="w-full rounded-xl border border-zinc-200 bg-white py-2.5 text-xs font-medium text-zinc-600 transition hover:bg-zinc-50"
            >
              返回继续搭配
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
