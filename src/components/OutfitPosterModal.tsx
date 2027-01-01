'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  POSTER_HEIGHT,
  POSTER_ITEM_NAME_MAX_LEN,
  POSTER_ITEM_PRICE_MAX_LEN,
  POSTER_MAX_ITEMS,
  POSTER_MODE,
  POSTER_TITLE_MAX_LEN,
  POSTER_WIDTH,
  type PosterEditState,
  type PosterGarmentItem,
  buildPosterEditStorageKey,
  drawOutfitPoster,
  getDefaultPosterItemName,
  getDefaultPosterItemPrice,
  loadImageElement,
  normalizePosterEditState,
  savePosterBlob,
} from '@/lib/outfit-poster';

interface OutfitPosterModalProps {
  open: boolean;
  onClose: () => void;
  personImageUrl: string | null;
  items: PosterGarmentItem[];
  defaultLookLabel?: string;
  userId?: string;
  outfitKey?: string;
}

interface LoadedAssets {
  key: string;
  personImage: HTMLImageElement | null;
  itemImages: Array<HTMLImageElement | null>;
}

function readPersistedEdits(storageKey: string): PosterEditState {
  try {
    if (typeof localStorage === 'undefined') return { items: {} };
    const raw = localStorage.getItem(storageKey);
    if (!raw) return { items: {} };
    return normalizePosterEditState(JSON.parse(raw)) ?? { items: {} };
  } catch {
    return { items: {} };
  }
}

function writePersistedEdits(storageKey: string, edits: PosterEditState): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const hasTitle = edits.title !== undefined;
    const hasItems = Object.keys(edits.items).length > 0;
    if (!hasTitle && !hasItems) {
      localStorage.removeItem(storageKey);
      return;
    }
    localStorage.setItem(storageKey, JSON.stringify(edits));
  } catch {
    // Ignore storage quota errors in restricted browsing modes.
  }
}

function clearPersistedEdits(storageKey: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(storageKey);
  } catch {
    // Ignore storage access errors.
  }
}

export function OutfitPosterModal({
  open,
  onClose,
  personImageUrl,
  items,
  defaultLookLabel = 'LOOK 01',
  userId = 'anon',
  outfitKey = 'default',
}: OutfitPosterModalProps) {
  const [edits, setEdits] = useState<PosterEditState>({ items: {} });
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const visibleItems = useMemo(() => items.slice(0, POSTER_MAX_ITEMS), [items]);
  const assetKey = useMemo(
    () =>
      JSON.stringify({
        personImageUrl,
        itemUrls: visibleItems.map((i) => i.imageUrl),
      }),
    [personImageUrl, visibleItems],
  );
  const storageKey = useMemo(
    () => buildPosterEditStorageKey(userId, outfitKey),
    [userId, outfitKey],
  );

  const prevOpenRef = useRef(false);
  const lastRestoredKeyRef = useRef<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const loadedAssetsRef = useRef<LoadedAssets | null>(null);
  const editsRef = useRef<PosterEditState>(edits);
  editsRef.current = edits;
  const visibleItemsRef = useRef(visibleItems);
  visibleItemsRef.current = visibleItems;
  const defaultLookLabelRef = useRef(defaultLookLabel);
  defaultLookLabelRef.current = defaultLookLabel;

  const drawPoster = useCallback((nextEdits: PosterEditState, syncDataUrl: boolean) => {
    const canvas = canvasRef.current;
    const assets = loadedAssetsRef.current;
    if (!canvas || !assets) return;
    canvas.width = POSTER_WIDTH;
    canvas.height = POSTER_HEIGHT;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    drawOutfitPoster({
      ctx,
      width: POSTER_WIDTH,
      height: POSTER_HEIGHT,
      title: defaultLookLabelRef.current,
      personImage: assets.personImage,
      items: visibleItemsRef.current.map((item, idx) => ({
        ...item,
        image: assets.itemImages[idx] ?? null,
      })),
      edits: nextEdits,
    });

    if (syncDataUrl) {
      try {
        setPreviewUrl(canvas.toDataURL('image/png'));
      } catch {
        // Canvas tainted or unavailable.
      }
    }
  }, []);

  // Restore persisted edits on open or user/outfit change; release memory on close
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (open && (!wasOpen || lastRestoredKeyRef.current !== storageKey)) {
      lastRestoredKeyRef.current = storageKey;
      setNotice(null);
      const restored = readPersistedEdits(storageKey);
      editsRef.current = restored;
      setEdits(restored);
    } else if (!open && wasOpen) {
      lastRestoredKeyRef.current = null;
      loadedAssetsRef.current = null;
      setPreviewUrl(null);
      setNotice(null);
      if (canvasRef.current) {
        canvasRef.current.width = 0;
        canvasRef.current.height = 0;
      }
    }
  }, [open, storageKey]);

  // Close modal on Escape key
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  // Load raw images directly with zero cutout overhead
  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    async function loadAndRender() {
      const currentVisible = visibleItemsRef.current;
      let assets = loadedAssetsRef.current;

      if (!assets || assets.key !== assetKey) {
        setRendering(true);
        try {
          const [personImage, ...itemImages] = await Promise.all([
            loadImageElement(personImageUrl),
            ...currentVisible.map((item) => loadImageElement(item.imageUrl)),
          ]);
          if (cancelled) return;

          assets = {
            key: assetKey,
            personImage,
            itemImages,
          };
          loadedAssetsRef.current = assets;
          drawPoster(editsRef.current, true);
        } catch {
          if (!cancelled) {
            setPreviewUrl(null);
            setNotice('海报生成失败，请关闭弹窗后重试。');
          }
        } finally {
          if (!cancelled) setRendering(false);
        }
      } else {
        drawPoster(editsRef.current, true);
      }
    }

    void loadAndRender();
    return () => {
      cancelled = true;
    };
  }, [open, assetKey, personImageUrl, drawPoster]);

  // Redraw whenever edits or default title change
  useEffect(() => {
    if (!open || !loadedAssetsRef.current) return;
    drawPoster(edits, true);
  }, [open, edits, defaultLookLabel, drawPoster]);

  if (!open) return null;

  const hasAnyOverride = edits.title !== undefined || Object.keys(edits.items).length > 0;
  const titleValue = edits.title !== undefined ? edits.title : defaultLookLabel;

  function applyEdits(next: PosterEditState) {
    editsRef.current = next;
    setEdits(next);
    writePersistedEdits(storageKey, next);
  }

  function handleTitleChange(value: string) {
    setNotice(null);
    applyEdits({
      ...editsRef.current,
      title: value,
    });
  }

  function handleItemFieldChange(index: number, field: 'name' | 'price', value: string) {
    setNotice(null);
    const key = String(index);
    const current = editsRef.current;
    const prevEntry = current.items[key] ?? {};
    applyEdits({
      ...current,
      items: {
        ...current.items,
        [key]: {
          ...prevEntry,
          [field]: value,
        },
      },
    });
  }

  function handleResetItem(index: number) {
    const key = String(index);
    const current = editsRef.current;
    if (!(key in current.items)) return;
    const nextItems = { ...current.items };
    delete nextItems[key];
    setNotice(null);
    applyEdits({
      ...(current.title !== undefined ? { title: current.title } : {}),
      items: nextItems,
    });
  }

  function handleResetAll() {
    clearPersistedEdits(storageKey);
    const cleared: PosterEditState = { items: {} };
    editsRef.current = cleared;
    setEdits(cleared);
    setNotice('已恢复默认标题、衣服名字与价格。');
  }

  async function handleSave() {
    if (saving || rendering || !canvasRef.current) return;
    setSaving(true);
    setNotice(null);
    try {
      drawPoster(editsRef.current, false);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvasRef.current?.toBlob((b) => resolve(b), 'image/png'),
      );
      if (!blob) {
        setNotice('海报导出失败，请重试或长按左侧预览图保存。');
        return;
      }
      const slug = (titleValue.trim() || 'look-01')
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-');
      const result = await savePosterBlob(blob, `fitcheck-${slug}-${POSTER_MODE}.png`);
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
        className="flex max-h-[92dvh] w-full max-w-5xl flex-col overflow-y-auto rounded-3xl border border-zinc-200 bg-white shadow-xl md:flex-row md:overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left: Instant 4:5 split-lookbook preview (real <img> overlaid for mobile long-press save) */}
        <div className="flex flex-1 shrink-0 flex-col items-center justify-center gap-3 bg-[#f3f1ed] p-3 sm:p-5 md:overflow-auto">
          <div
            className="relative overflow-hidden rounded-xl bg-white shadow-md"
            style={{
              width: 'min(100%, 480px, calc(76vh * 0.8))',
              aspectRatio: '4 / 5',
            }}
          >
            <canvas
              ref={canvasRef}
              width={POSTER_WIDTH}
              height={POSTER_HEIGHT}
              className="block h-full w-full"
            />

            {previewUrl ? (
              <img
                src={previewUrl}
                alt="穿搭海报预览（可长按保存）"
                draggable={false}
                className="absolute inset-0 block h-full w-full"
              />
            ) : null}

            {rendering && !previewUrl ? (
              <div className="absolute inset-0 flex items-center justify-center bg-[#f3f1ed]/90 text-sm text-zinc-500">
                正在生成海报预览...
              </div>
            ) : null}
          </div>
          <p className="text-[11px] text-zinc-500">
            左图试衣形象 · 右图穿搭单品原图直出（手机端可长按海报直接保存）
          </p>
        </div>

        {/* Right: Editable title, garment names & prices, save action */}
        <div className="flex w-full shrink-0 flex-col justify-between gap-4 border-t border-zinc-100 p-4 sm:gap-5 sm:p-5 md:w-88 md:overflow-y-auto md:border-l md:border-t-0">
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-lg font-bold text-zinc-900">穿搭海报</h3>
                <p className="text-[11px] text-zinc-500">左图试衣形象 · 右图单品清单（原图直出，零上传）</p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="关闭弹窗"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-base text-zinc-600 transition hover:bg-zinc-200"
              >
                ×
              </button>
            </div>

            {/* Editable top title */}
            <label className="block space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-700">海报标题</span>
                <span className="text-[10px] text-zinc-400">留空则隐藏</span>
              </div>
              <input
                type="text"
                maxLength={POSTER_TITLE_MAX_LEN}
                value={titleValue}
                onChange={(e) => handleTitleChange(e.target.value)}
                placeholder="例如 LOOK 01 或个人昵称"
                className="w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:border-zinc-700"
              />
            </label>

            {/* Editable garment name & price list */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-700">右侧单品名字与价格</span>
                {hasAnyOverride ? (
                  <button
                    type="button"
                    onClick={handleResetAll}
                    className="text-[11px] font-medium text-zinc-500 underline-offset-2 hover:text-zinc-900 hover:underline"
                  >
                    恢复默认文字
                  </button>
                ) : null}
              </div>

              {visibleItems.length === 0 ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs leading-relaxed text-amber-900">
                  先将单品拖入穿搭槽位，海报右侧就会自动排布单品原图，并在这里编辑名字和价格。
                </div>
              ) : (
                <div className="max-h-72 space-y-2.5 overflow-y-auto pr-0.5">
                  {visibleItems.map((item, idx) => {
                    const key = String(idx);
                    const override = edits.items[key];
                    const hasItemOverride = Boolean(
                      override && (override.name !== undefined || override.price !== undefined),
                    );
                    const nameVal =
                      override?.name !== undefined ? override.name : getDefaultPosterItemName(item);
                    const priceVal =
                      override?.price !== undefined
                        ? override.price
                        : getDefaultPosterItemPrice(item);

                    return (
                      <div
                        key={`${item.slotLabel}-${idx}`}
                        className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-2.5"
                      >
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-zinc-200 bg-white">
                              {item.imageUrl ? (
                                <img
                                  src={item.imageUrl}
                                  alt={item.slotLabel}
                                  className="h-full w-full object-contain"
                                />
                              ) : (
                                <span className="text-[9px] text-zinc-400">{item.slotLabel}</span>
                              )}
                            </div>
                            <span className="truncate text-[11px] font-semibold text-zinc-700">
                              单品 {idx + 1} · {item.slotLabel}
                            </span>
                          </div>
                          {hasItemOverride ? (
                            <button
                              type="button"
                              onClick={() => handleResetItem(idx)}
                              className="shrink-0 text-[10px] text-zinc-400 hover:text-zinc-800"
                            >
                              恢复默认
                            </button>
                          ) : null}
                        </div>

                        <div className="space-y-1.5">
                          <input
                            type="text"
                            maxLength={POSTER_ITEM_NAME_MAX_LEN}
                            value={nameVal}
                            onChange={(e) => handleItemFieldChange(idx, 'name', e.target.value)}
                            aria-label={`单品 ${idx + 1} 衣服名字`}
                            placeholder="输入衣服名字（留空隐藏）"
                            className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 outline-none transition focus:border-zinc-700"
                          />
                          <input
                            type="text"
                            maxLength={POSTER_ITEM_PRICE_MAX_LEN}
                            value={priceVal}
                            onChange={(e) => handleItemFieldChange(idx, 'price', e.target.value)}
                            aria-label={`单品 ${idx + 1} 价格`}
                            placeholder="如 ¥ 199（留空隐藏）"
                            className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900 outline-none transition focus:border-zinc-700"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {notice ? (
              <div className="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs leading-relaxed text-zinc-800">
                {notice}
              </div>
            ) : null}
          </div>

          <div className="space-y-2">
            <button
              type="button"
              disabled={saving || rendering || !previewUrl}
              onClick={() => void handleSave()}
              className="w-full rounded-xl bg-zinc-900 py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-zinc-800 disabled:opacity-50"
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
