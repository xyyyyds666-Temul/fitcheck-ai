'use client';

import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  POSTER_HEIGHT,
  POSTER_THEME_LIST,
  POSTER_THEMES,
  POSTER_WIDTH,
  type PosterElementBox,
  type PosterGarmentItem,
  type PosterLayoutState,
  type PosterPortraitMode,
  type PosterThemeId,
  buildPosterLayoutStorageKey,
  clampPosterOffset,
  drawOutfitPoster,
  getDefaultPosterBoxes,
  loadImageElement,
  normalizePosterLayoutState,
  resolvePosterZOrder,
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

interface ActiveDragState {
  id: string;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  originDx: number;
  originDy: number;
  scaleX: number;
  scaleY: number;
  box: PosterElementBox;
}

function readPersistedLayout(storageKey: string): PosterLayoutState | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    return normalizePosterLayoutState(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writePersistedLayout(storageKey: string, layout: PosterLayoutState): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(storageKey, JSON.stringify(layout));
  } catch {
    // Ignore storage quota errors in restricted browsing modes.
  }
}

function clearPersistedLayout(storageKey: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(storageKey);
  } catch {
    // Ignore storage access errors.
  }
}

function createDefaultLayout(defaultIds: string[]): PosterLayoutState {
  return {
    offsets: {},
    zOrder: defaultIds,
    locked: false,
  };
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
  const [themeId, setThemeId] = useState<PosterThemeId>('dusty-blue');
  const [portraitMode, setPortraitMode] = useState<PosterPortraitMode>('soft-cutout');
  const [lookLabel, setLookLabel] = useState(defaultLookLabel);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  const defaultBoxes = useMemo(
    () =>
      getDefaultPosterBoxes(
        Math.min(items.length, 5),
        items.slice(0, 5).map((i) => `${i.slotLabel} · ${i.name}`),
      ),
    [items],
  );
  const defaultIds = useMemo(() => defaultBoxes.map((b) => b.id), [defaultBoxes]);
  const defaultIdsKey = useMemo(() => defaultIds.join(','), [defaultIds]);
  const storageKey = useMemo(
    () => buildPosterLayoutStorageKey(userId, outfitKey),
    [userId, outfitKey],
  );

  const [layout, setLayout] = useState<PosterLayoutState>(() => createDefaultLayout(defaultIds));

  const prevOpenRef = useRef(false);
  const lastRestoredKeyRef = useRef<string | null>(null);
  const defaultIdsRef = useRef<string[]>(defaultIds);
  defaultIdsRef.current = defaultIds;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const activeDragRef = useRef<ActiveDragState | null>(null);
  const rafRef = useRef<number | null>(null);
  const layoutRef = useRef<PosterLayoutState>(layout);

  const loadedAssetsRef = useRef<{
    key: string;
    personImage: HTMLImageElement | null;
    itemImages: Array<HTMLImageElement | null>;
  } | null>(null);

  const cancelActiveDrag = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    activeDragRef.current = null;
    setDraggingId(null);
  }, []);

  const drawWithLayout = useCallback(
    (nextLayout: PosterLayoutState, syncDataUrl: boolean) => {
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
        theme: POSTER_THEMES[themeId],
        lookLabel,
        personImage: assets.personImage,
        portraitMode,
        items: items.map((item, idx) => ({
          ...item,
          image: assets.itemImages[idx] ?? null,
        })),
        layout: nextLayout,
      });

      if (syncDataUrl) {
        try {
          setPreviewUrl(canvas.toDataURL('image/png'));
        } catch {
          // Canvas tainted or unavailable.
        }
      }
    },
    [items, lookLabel, portraitMode, themeId],
  );

  // Initialize label & restore persisted layout only on open transition or real storageKey change
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (open && (!wasOpen || lastRestoredKeyRef.current !== storageKey)) {
      if (!wasOpen) {
        setLookLabel(defaultLookLabel);
      }
      setNotice(null);
      cancelActiveDrag();
      lastRestoredKeyRef.current = storageKey;
      const saved = readPersistedLayout(storageKey);
      const ids = defaultIdsRef.current;
      const next: PosterLayoutState = saved
        ? {
            offsets: saved.offsets,
            zOrder: resolvePosterZOrder(ids, saved.zOrder),
            locked: saved.locked,
          }
        : createDefaultLayout(ids);
      layoutRef.current = next;
      setLayout(next);
    } else if (!open && wasOpen) {
      cancelActiveDrag();
      lastRestoredKeyRef.current = null;
      loadedAssetsRef.current = null;
      setPreviewUrl(null);
      setNotice(null);
      if (canvasRef.current) {
        canvasRef.current.width = 0;
        canvasRef.current.height = 0;
      }
    }
  }, [open, defaultLookLabel, storageKey, defaultIdsKey, cancelActiveDrag]);

  // Draw poster when assets, theme, portraitMode, lookLabel, or layout changes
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

        const canvas = canvasRef.current;
        if (!canvas) return;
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
          layout: layoutRef.current,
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

  // Re-draw canvas synchronously when layout changes outside active drag (e.g. lock/reset/load)
  useEffect(() => {
    if (!open || activeDragRef.current || !loadedAssetsRef.current) return;
    drawWithLayout(layout, true);
  }, [open, layout, drawWithLayout]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  if (!open) return null;

  const resolvedZOrder = resolvePosterZOrder(defaultIds, layout.zOrder);
  const boxById = new Map(defaultBoxes.map((b) => [b.id, b]));

  function bringToFront(id: string) {
    const current = layoutRef.current;
    const nextZ = [...resolvePosterZOrder(defaultIds, current.zOrder).filter((x) => x !== id), id];
    const nextLayout: PosterLayoutState = {
      ...current,
      zOrder: nextZ,
    };
    layoutRef.current = nextLayout;
    setLayout(nextLayout);
    drawWithLayout(nextLayout, false);
  }

  function handleHandlePointerDown(
    e: ReactPointerEvent<HTMLDivElement>,
    box: PosterElementBox,
  ) {
    if (layoutRef.current.locked || activeDragRef.current) return;
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const rect = stageEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Some synthetic pointer events may not support capture.
    }

    const currentOffset = layoutRef.current.offsets[box.id] ?? { dx: 0, dy: 0 };
    const clampedOrigin = clampPosterOffset(box, currentOffset, POSTER_WIDTH, POSTER_HEIGHT);

    activeDragRef.current = {
      id: box.id,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originDx: clampedOrigin.dx,
      originDy: clampedOrigin.dy,
      scaleX: POSTER_WIDTH / rect.width,
      scaleY: POSTER_HEIGHT / rect.height,
      box,
    };

    setDraggingId(box.id);
    setNotice(null);
    // Keep the person stage behind garment Polaroids and sticky notes so dragging it never covers them.
    if (box.id !== 'person') {
      bringToFront(box.id);
    }
  }

  function handleHandlePointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const drag = activeDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId || layoutRef.current.locked) return;

    e.preventDefault();
    const rawDx = drag.originDx + (e.clientX - drag.startClientX) * drag.scaleX;
    const rawDy = drag.originDy + (e.clientY - drag.startClientY) * drag.scaleY;
    const nextOffset = clampPosterOffset(
      drag.box,
      { dx: rawDx, dy: rawDy },
      POSTER_WIDTH,
      POSTER_HEIGHT,
    );

    const current = layoutRef.current;
    const nextLayout: PosterLayoutState = {
      ...current,
      offsets: {
        ...current.offsets,
        [drag.id]: nextOffset,
      },
    };
    layoutRef.current = nextLayout;

    if (rafRef.current === null) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        drawWithLayout(layoutRef.current, false);
        setLayout(layoutRef.current);
      });
    }
  }

  function handleHandlePointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors.
    }

    const drag = activeDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    cancelActiveDrag();
    const finalized = layoutRef.current;
    setLayout(finalized);
    writePersistedLayout(storageKey, finalized);
    drawWithLayout(finalized, true);
  }

  function handleHandleKeyDown(
    e: ReactKeyboardEvent<HTMLDivElement>,
    box: PosterElementBox,
  ) {
    if (layoutRef.current.locked) return;
    const step = e.shiftKey ? 20 : 6;
    let deltaX = 0;
    let deltaY = 0;
    if (e.key === 'ArrowLeft') deltaX = -step;
    else if (e.key === 'ArrowRight') deltaX = step;
    else if (e.key === 'ArrowUp') deltaY = -step;
    else if (e.key === 'ArrowDown') deltaY = step;
    else return;

    e.preventDefault();
    const current = layoutRef.current;
    const origin = current.offsets[box.id] ?? { dx: 0, dy: 0 };
    const nextOffset = clampPosterOffset(
      box,
      { dx: origin.dx + deltaX, dy: origin.dy + deltaY },
      POSTER_WIDTH,
      POSTER_HEIGHT,
    );
    const nextLayout: PosterLayoutState = {
      ...current,
      offsets: {
        ...current.offsets,
        [box.id]: nextOffset,
      },
    };
    layoutRef.current = nextLayout;
    setLayout(nextLayout);
    writePersistedLayout(storageKey, nextLayout);
    drawWithLayout(nextLayout, true);
    setNotice(null);
  }

  function handleToggleLock() {
    cancelActiveDrag();
    const nextLocked = !layoutRef.current.locked;
    const nextLayout: PosterLayoutState = {
      ...layoutRef.current,
      zOrder: resolvePosterZOrder(defaultIds, layoutRef.current.zOrder),
      locked: nextLocked,
    };
    layoutRef.current = nextLayout;
    setLayout(nextLayout);
    writePersistedLayout(storageKey, nextLayout);
    drawWithLayout(nextLayout, true);
    setNotice(
      nextLocked
        ? '已定格当前排版，刷新后仍会保持；如需调整请点「已定格 · 解锁调整」。'
        : '已解锁调整，现在可以继续自由拖动拍立得与价格便签。',
    );
  }

  function handleResetLayout() {
    cancelActiveDrag();
    const reset = createDefaultLayout(defaultIds);
    layoutRef.current = reset;
    setLayout(reset);
    clearPersistedLayout(storageKey);
    drawWithLayout(reset, true);
    setNotice('已恢复默认不挡脸布局。');
  }

  async function handleSave() {
    if (saving || rendering || !canvasRef.current) return;
    setSaving(true);
    setNotice(null);
    try {
      // Guarantee canvas reflects exact current layout before exporting Blob
      drawWithLayout(layoutRef.current, false);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvasRef.current?.toBlob((b) => resolve(b), 'image/png'),
      );
      if (!blob) {
        setNotice('海报导出失败，请重试或定格后长按左侧预览图保存。');
        return;
      }
      const slug = (lookLabel.trim() || 'look-01')
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-');
      const result = await savePosterBlob(blob, `fitcheck-${slug}-${themeId}.png`);
      if (result.method === 'longpress' && !layoutRef.current.locked) {
        const lockedLayout: PosterLayoutState = {
          ...layoutRef.current,
          zOrder: resolvePosterZOrder(defaultIds, layoutRef.current.zOrder),
          locked: true,
        };
        layoutRef.current = lockedLayout;
        setLayout(lockedLayout);
        writePersistedLayout(storageKey, lockedLayout);
        drawWithLayout(lockedLayout, true);
        setNotice('已自动为你定格当前排版，请长按上方海报图片保存到相册。');
      } else {
        setNotice(result.message);
      }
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
        {/* Left: Toolbar + interactive 4:5 Polaroid canvas stage */}
        <div className="flex flex-1 shrink-0 flex-col items-center gap-3 bg-[#f3f1ed] p-3 sm:p-5 md:overflow-auto">
          <div className="flex w-full max-w-[460px] flex-wrap items-center justify-between gap-2 rounded-2xl border border-zinc-200/80 bg-white/95 px-3 py-2 shadow-xs">
            <span className="text-xs font-medium text-zinc-600">
              {layout.locked
                ? '已定格 · 长按海报或点击保存'
                : '拖动人物 / 拍立得 / 便签调整位置'}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleToggleLock}
                aria-pressed={layout.locked}
                className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                  layout.locked
                    ? 'bg-amber-100 text-amber-900 ring-1 ring-amber-300 hover:bg-amber-200/80'
                    : 'bg-zinc-900 text-white hover:bg-zinc-800'
                }`}
              >
                {layout.locked ? '已定格 · 解锁调整' : '定格位置'}
              </button>
              <button
                type="button"
                onClick={handleResetLayout}
                className="rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100"
              >
                重置默认
              </button>
            </div>
          </div>

          <div
            ref={stageRef}
            className="relative select-none overflow-hidden rounded-xl shadow-md"
            style={{
              width: 'min(100%, 460px, calc(66vh * 0.8))',
              aspectRatio: '4 / 5',
            }}
          >
            <canvas
              ref={canvasRef}
              width={POSTER_WIDTH}
              height={POSTER_HEIGHT}
              className="block h-full w-full"
            />

            {/* Locked mode shows real <img> so iOS Safari / WeChat long-press always works */}
            {layout.locked && previewUrl ? (
              <img
                src={previewUrl}
                alt="穿搭杂志海报预览（已定格，可长按保存）"
                draggable={false}
                className="absolute inset-0 block h-full w-full"
              />
            ) : null}

            {/* Unlocked mode overlays Pointer-Events handles aligned 1:1 with canvas coordinates */}
            {!layout.locked ? (
              <div className="absolute inset-0">
                {resolvedZOrder.map((id, idx) => {
                  const box = boxById.get(id);
                  if (!box) return null;
                  const rawOffset = layout.offsets[id];
                  const offset = rawOffset
                    ? clampPosterOffset(box, rawOffset, POSTER_WIDTH, POSTER_HEIGHT)
                    : { dx: 0, dy: 0 };
                  const leftPct = ((box.x + offset.dx) / POSTER_WIDTH) * 100;
                  const topPct = ((box.y + offset.dy) / POSTER_HEIGHT) * 100;
                  const widthPct = (box.w / POSTER_WIDTH) * 100;
                  const heightPct = (box.h / POSTER_HEIGHT) * 100;
                  const isDragging = draggingId === id;

                  return (
                    <div
                      key={id}
                      role="button"
                      tabIndex={0}
                      draggable={false}
                      aria-label={`拖动${box.label}`}
                      title={`按住拖动${box.label}`}
                      onPointerDown={(e) => handleHandlePointerDown(e, box)}
                      onPointerMove={handleHandlePointerMove}
                      onPointerUp={handleHandlePointerUp}
                      onPointerCancel={handleHandlePointerUp}
                      onLostPointerCapture={handleHandlePointerUp}
                      onKeyDown={(e) => handleHandleKeyDown(e, box)}
                      className={`absolute rounded-sm outline-none transition-shadow ${
                        isDragging
                          ? 'cursor-grabbing bg-[#5c7da8]/10 ring-2 ring-[#5c7da8]'
                          : 'cursor-grab hover:ring-2 hover:ring-[#5c7da8]/60'
                      }`}
                      style={{
                        left: `${leftPct}%`,
                        top: `${topPct}%`,
                        width: `${widthPct}%`,
                        height: `${heightPct}%`,
                        transform: `rotate(${box.angle}rad)`,
                        touchAction: 'none',
                        zIndex: isDragging ? 99 : idx + 1,
                      }}
                    >
                      {isDragging ? (
                        <span className="pointer-events-none absolute left-2 top-2 rounded-full bg-[#3b5577]/90 px-2 py-0.5 text-[10px] font-semibold text-white shadow-xs">
                          正在拖动 · {box.label}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}

            {rendering && !previewUrl ? (
              <div className="absolute inset-0 flex items-center justify-center bg-[#f3f1ed]/90 text-sm text-zinc-500">
                正在生成海报预览...
              </div>
            ) : null}
          </div>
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
              <span className="text-xs font-semibold text-zinc-700">左上角刊号标</span>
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
                先将左侧单品拖入槽位并填写价格，海报就会自动生成拍立得拼贴和手写便签价格。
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
