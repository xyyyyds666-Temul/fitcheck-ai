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
  enforceBottomLayer,
  getDefaultPosterBoxes,
  getDefaultPosterElementText,
  getLockedBottomElementId,
  isOpaqueGarmentFilename,
  loadImageElement,
  normalizePosterLayoutState,
  resolvePosterZOrder,
  savePosterBlob,
} from '@/lib/outfit-poster';
import { cutoutPersonLocally } from '@/lib/poster-cutout';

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

interface LoadedAssets {
  key: string;
  personImage: HTMLImageElement | null;
  itemImages: Array<HTMLImageElement | null>;
  personCutoutCanvas: HTMLCanvasElement | null;
  itemCutoutCanvases: Array<HTMLCanvasElement | null>;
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

function createDefaultLayout(defaultIds: string[], templateId: PosterThemeId): PosterLayoutState {
  return {
    offsets: {},
    zOrder: enforceBottomLayer(defaultIds, getLockedBottomElementId(templateId)),
    locked: false,
  };
}

function isTextEditableElementId(id: string, templateId: PosterThemeId): boolean {
  if (id.startsWith('garment-')) {
    return templateId !== 'sky-scrapbook';
  }
  return (
    id.startsWith('callout-') ||
    id === 'total' ||
    id === 'caption-top' ||
    id === 'caption-bottom' ||
    id === 'header-tape' ||
    id === 'footer-signature'
  );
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
  const [themeId, setThemeId] = useState<PosterThemeId>('editorial-pink');
  const [portraitMode, setPortraitMode] = useState<PosterPortraitMode>('cutout');
  const [lookLabel, setLookLabel] = useState(defaultLookLabel);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);
  const [cutoutBusy, setCutoutBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [editingElementId, setEditingElementId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState('');

  const visibleItems = useMemo(() => items.slice(0, 5), [items]);
  const itemLabels = useMemo(
    () =>
      visibleItems.map((i) =>
        i.name && !isOpaqueGarmentFilename(i.name) ? i.name : i.slotLabel,
      ),
    [visibleItems],
  );
  const assetKey = useMemo(
    () =>
      JSON.stringify({
        personImageUrl,
        itemUrls: visibleItems.map((i) => i.imageUrl),
      }),
    [personImageUrl, visibleItems],
  );
  const defaultBoxes = useMemo(
    () => getDefaultPosterBoxes(visibleItems.length, itemLabels, themeId),
    [visibleItems.length, itemLabels, themeId],
  );
  const defaultIds = useMemo(() => defaultBoxes.map((b) => b.id), [defaultBoxes]);
  const lockedBottomId = useMemo(() => getLockedBottomElementId(themeId), [themeId]);
  const storageKey = useMemo(
    () => buildPosterLayoutStorageKey(userId, outfitKey, themeId),
    [userId, outfitKey, themeId],
  );

  const [layout, setLayout] = useState<PosterLayoutState>(() =>
    createDefaultLayout(defaultIds, themeId),
  );

  const prevOpenRef = useRef(false);
  const lastRestoredKeyRef = useRef<string | null>(null);
  const defaultIdsRef = useRef<string[]>(defaultIds);
  defaultIdsRef.current = defaultIds;
  const themeIdRef = useRef<PosterThemeId>(themeId);
  themeIdRef.current = themeId;
  const portraitModeRef = useRef<PosterPortraitMode>(portraitMode);
  portraitModeRef.current = portraitMode;
  const lookLabelRef = useRef<string>(lookLabel);
  lookLabelRef.current = lookLabel;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const activeDragRef = useRef<ActiveDragState | null>(null);
  const rafRef = useRef<number | null>(null);
  const layoutRef = useRef<PosterLayoutState>(layout);
  const loadedAssetsRef = useRef<LoadedAssets | null>(null);
  const cutoutDoneKeyRef = useRef<string | null>(null);
  const editingOriginalRef = useRef<{ id: string; hadOverride: boolean; value: string } | null>(null);
  const visibleItemsRef = useRef(visibleItems);
  visibleItemsRef.current = visibleItems;
  const drawWithLayoutRef = useRef<(nextLayout: PosterLayoutState, syncDataUrl: boolean) => void>(() => {});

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
        theme: POSTER_THEMES[themeIdRef.current],
        lookLabel: lookLabelRef.current,
        personImage: assets.personImage,
        personCutoutCanvas: assets.personCutoutCanvas,
        itemCutoutCanvases: assets.itemCutoutCanvases,
        portraitMode: portraitModeRef.current,
        items: visibleItems.map((item, idx) => ({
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
    [visibleItems],
  );
  drawWithLayoutRef.current = drawWithLayout;

  // Restore persisted layout on open or template/outfit change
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
      const bottomId = getLockedBottomElementId(themeIdRef.current);
      const next: PosterLayoutState = saved
        ? {
            offsets: saved.offsets,
            zOrder: enforceBottomLayer(resolvePosterZOrder(ids, saved.zOrder), bottomId),
            locked: saved.locked,
            ...(saved.textOverrides ? { textOverrides: saved.textOverrides } : {}),
          }
        : createDefaultLayout(ids, themeIdRef.current);
      layoutRef.current = next;
      setLayout(next);
      editingOriginalRef.current = null;
      setEditingElementId(null);
    } else if (!open && wasOpen) {
      cancelActiveDrag();
      lastRestoredKeyRef.current = null;
      loadedAssetsRef.current = null;
      cutoutDoneKeyRef.current = null;
      editingOriginalRef.current = null;
      setPreviewUrl(null);
      setCutoutBusy(false);
      setEditingElementId(null);
      setNotice(null);
      if (canvasRef.current) {
        canvasRef.current.width = 0;
        canvasRef.current.height = 0;
      }
    }
  }, [open, defaultLookLabel, storageKey, cancelActiveDrag]);

  // Load raw images immediately, then run local person cutout keyed stably by `assetKey`
  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    async function loadAndCutout() {
      const currentVisible = visibleItemsRef.current;
      let baseAssets = loadedAssetsRef.current;

      if (!baseAssets || baseAssets.key !== assetKey) {
        setRendering(true);
        cutoutDoneKeyRef.current = null;
        try {
          const [personImage, ...itemImages] = await Promise.all([
            loadImageElement(personImageUrl),
            ...currentVisible.map((item) => loadImageElement(item.imageUrl)),
          ]);
          if (cancelled) return;

          baseAssets = {
            key: assetKey,
            personImage,
            itemImages,
            personCutoutCanvas: null,
            itemCutoutCanvases: itemImages.map(() => null),
          };
          loadedAssetsRef.current = baseAssets;
          drawWithLayoutRef.current(layoutRef.current, true);
        } catch {
          if (!cancelled) {
            setPreviewUrl(null);
            setNotice('海报生成失败，请关闭弹窗后重试。');
          }
          return;
        } finally {
          if (!cancelled) setRendering(false);
        }
      } else {
        drawWithLayoutRef.current(layoutRef.current, true);
      }

      // Skip cutout only when it has genuinely completed for this exact assetKey
      if (cutoutDoneKeyRef.current === assetKey || !baseAssets.personImage) {
        setCutoutBusy(false);
        return;
      }

      setCutoutBusy(true);
      try {
        const res = await cutoutPersonLocally(baseAssets.personImage);
        if (cancelled) return;
        const personCutoutCanvas = res.method !== 'original' ? res.canvas : null;
        cutoutDoneKeyRef.current = assetKey;
        loadedAssetsRef.current = {
          ...baseAssets,
          personCutoutCanvas,
        };
        drawWithLayoutRef.current(layoutRef.current, true);
      } catch {
        if (!cancelled) {
          cutoutDoneKeyRef.current = assetKey;
        }
      } finally {
        if (!cancelled) {
          setCutoutBusy(false);
        }
      }
    }

    void loadAndCutout();
    return () => {
      cancelled = true;
      setCutoutBusy(false);
    };
  }, [open, assetKey, personImageUrl]);

  // Redraw immediately on theme, portraitMode, lookLabel, or layout change
  useEffect(() => {
    if (!open || activeDragRef.current || !loadedAssetsRef.current) return;
    drawWithLayout(layout, true);
  }, [open, themeId, portraitMode, lookLabel, layout, drawWithLayout]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  if (!open) return null;

  const resolvedZOrder = enforceBottomLayer(
    resolvePosterZOrder(defaultIds, layout.zOrder),
    lockedBottomId,
  );
  const boxById = new Map(defaultBoxes.map((b) => [b.id, b]));

  function bringToFront(id: string) {
    if (id === lockedBottomId) return;
    const current = layoutRef.current;
    const nextZ = enforceBottomLayer(
      [...resolvePosterZOrder(defaultIds, current.zOrder).filter((x) => x !== id), id],
      lockedBottomId,
    );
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
      // Synthetic pointer events may not support capture.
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
    if (box.id !== lockedBottomId) {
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
    if (editingOriginalRef.current) {
      cancelInlineEdit();
    }
    const nextLocked = !layoutRef.current.locked;
    const nextLayout: PosterLayoutState = {
      ...layoutRef.current,
      zOrder: enforceBottomLayer(
        resolvePosterZOrder(defaultIds, layoutRef.current.zOrder),
        lockedBottomId,
      ),
      locked: nextLocked,
    };
    layoutRef.current = nextLayout;
    setLayout(nextLayout);
    writePersistedLayout(storageKey, nextLayout);
    drawWithLayout(nextLayout, true);
    setNotice(
      nextLocked
        ? '已定格当前排版，刷新后仍会保持；如需调整请点「已定格 · 解锁调整」。'
        : '已解锁调整，现在可以继续自由拖动人物、单品与标签。',
    );
  }

  function getEffectiveElementText(id: string): string {
    if (layoutRef.current.textOverrides && id in layoutRef.current.textOverrides) {
      return layoutRef.current.textOverrides[id];
    }
    return getDefaultPosterElementText(id, themeIdRef.current, visibleItems, lookLabelRef.current);
  }

  function updateElementText(id: string, value: string, persist = true) {
    const trimmed = value.slice(0, 60);
    const current = layoutRef.current;
    const nextOverrides: Record<string, string> = {
      ...(current.textOverrides ?? {}),
      [id]: trimmed,
    };
    const nextLayout: PosterLayoutState = {
      ...current,
      textOverrides: nextOverrides,
    };
    layoutRef.current = nextLayout;
    setLayout(nextLayout);
    if (persist) {
      writePersistedLayout(storageKey, nextLayout);
    }
    drawWithLayout(nextLayout, true);
  }

  function resetElementText(id: string) {
    const current = layoutRef.current;
    if (!current.textOverrides || !(id in current.textOverrides)) return;
    const nextOverrides = { ...current.textOverrides };
    delete nextOverrides[id];
    const nextLayout: PosterLayoutState = {
      ...current,
      textOverrides: Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined,
    };
    layoutRef.current = nextLayout;
    setLayout(nextLayout);
    writePersistedLayout(storageKey, nextLayout);
    drawWithLayout(nextLayout, true);
  }

  function startInlineEdit(id: string) {
    if (!isTextEditableElementId(id, themeIdRef.current)) return;
    if (editingOriginalRef.current && editingOriginalRef.current.id !== id) {
      cancelInlineEdit();
    }
    cancelActiveDrag();
    const hadOverride = Boolean(layoutRef.current.textOverrides && id in layoutRef.current.textOverrides);
    const prevValue = hadOverride ? (layoutRef.current.textOverrides?.[id] ?? '') : '';
    editingOriginalRef.current = { id, hadOverride, value: prevValue };
    setEditingElementId(id);
    setEditingDraft(getEffectiveElementText(id));
    setNotice(null);
  }

  function cancelInlineEdit() {
    const snap = editingOriginalRef.current;
    editingOriginalRef.current = null;
    if (snap) {
      const current = layoutRef.current;
      const nextOverrides: Record<string, string> = { ...(current.textOverrides ?? {}) };
      if (snap.hadOverride) {
        nextOverrides[snap.id] = snap.value;
      } else {
        delete nextOverrides[snap.id];
      }
      const nextLayout: PosterLayoutState = {
        ...current,
        textOverrides: Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined,
      };
      layoutRef.current = nextLayout;
      setLayout(nextLayout);
      drawWithLayout(nextLayout, true);
    }
    setEditingElementId(null);
  }

  function commitInlineEdit() {
    if (!editingElementId) return;
    editingOriginalRef.current = null;
    updateElementText(editingElementId, editingDraft, true);
    setEditingElementId(null);
  }

  function handleResetLayout() {
    cancelActiveDrag();
    editingOriginalRef.current = null;
    setEditingElementId(null);
    const reset = createDefaultLayout(defaultIds, themeId);
    layoutRef.current = reset;
    setLayout(reset);
    clearPersistedLayout(storageKey);
    drawWithLayout(reset, true);
    setNotice('已恢复当前模板默认排版与默认文字。');
  }

  async function handleSave() {
    if (saving || rendering || !canvasRef.current) return;
    setSaving(true);
    setNotice(null);
    try {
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
          zOrder: enforceBottomLayer(
            resolvePosterZOrder(defaultIds, layoutRef.current.zOrder),
            lockedBottomId,
          ),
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

  const activeTheme = POSTER_THEMES[themeId];
  const titleHint =
    themeId === 'editorial-pink'
      ? 'Woke Up, Styled Up.'
      : themeId === 'sky-scrapbook'
        ? 'OOTD · 随手记'
        : 'LOOK 01';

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
        {/* Left: Toolbar + interactive 4:5 editorial collage canvas stage */}
        <div className="flex flex-1 shrink-0 flex-col items-center gap-3 bg-[#f3f1ed] p-3 sm:p-5 md:overflow-auto">
          <div className="flex w-full max-w-[460px] flex-wrap items-center justify-between gap-2 rounded-2xl border border-zinc-200/80 bg-white/95 px-3 py-2 shadow-xs">
            <span className="text-xs font-medium text-zinc-600">
              {layout.locked
                ? '已定格 · 长按海报或点击保存'
                : '拖动人物 / 单品 / 标签自由排版'}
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

            {/* Non-blocking local cutout progress pill */}
            {cutoutBusy ? (
              <div className="pointer-events-none absolute bottom-3 left-1/2 z-50 -translate-x-1/2 whitespace-nowrap rounded-full bg-zinc-900/80 px-3 py-1 text-[11px] font-medium text-white shadow-sm backdrop-blur-xs">
                正在本地智能抠出人物轮廓…
              </div>
            ) : null}

            {/* Inline editor bar overlaid at top of stage when double-clicking a text box */}
            {editingElementId ? (
              <div
                className="absolute inset-x-3 top-3 z-[120] flex items-center gap-1.5 rounded-2xl border border-zinc-200 bg-white/95 p-2 shadow-lg backdrop-blur-xs"
                onPointerDown={(e) => e.stopPropagation()}
              >
                <input
                  type="text"
                  autoFocus
                  maxLength={60}
                  value={editingDraft}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setEditingDraft(nextVal);
                    updateElementText(editingElementId, nextVal, false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitInlineEdit();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      cancelInlineEdit();
                    }
                  }}
                  placeholder="输入价格或自定义文字（留空隐藏）"
                  className="min-w-0 flex-1 rounded-xl border border-zinc-300 bg-white px-2.5 py-1.5 text-xs text-zinc-900 outline-none focus:border-zinc-800"
                />
                <button
                  type="button"
                  onClick={commitInlineEdit}
                  className="shrink-0 rounded-xl bg-zinc-900 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800"
                >
                  确定
                </button>
                <button
                  type="button"
                  onClick={cancelInlineEdit}
                  className="shrink-0 rounded-xl border border-zinc-200 bg-white px-2 py-1.5 text-xs text-zinc-600 hover:bg-zinc-100"
                >
                  取消
                </button>
              </div>
            ) : null}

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
                  // Match drawEditorialPinkPoster: skip invisible foreground person handle when cutout isn't drawn.
                  if (
                    themeId === 'editorial-pink' &&
                    box.kind === 'person' &&
                    !(portraitMode === 'cutout' && loadedAssetsRef.current?.personCutoutCanvas)
                  ) {
                    return null;
                  }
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
                      onDoubleClick={(e) => {
                        if (!isTextEditableElementId(id, themeId)) return;
                        e.preventDefault();
                        e.stopPropagation();
                        startInlineEdit(id);
                      }}
                      className={`group absolute rounded-sm outline-none transition-shadow ${
                        isDragging
                          ? 'cursor-grabbing bg-zinc-900/5 ring-2 ring-zinc-800/70'
                          : 'cursor-grab hover:ring-2 hover:ring-zinc-700/45'
                      }`}
                      style={{
                        left: `${leftPct}%`,
                        top: `${topPct}%`,
                        width: `${widthPct}%`,
                        height: `${heightPct}%`,
                        transform: `rotate(${box.angle}rad)`,
                        touchAction: 'none',
                        zIndex: id === lockedBottomId ? 1 : isDragging ? 99 : idx + 2,
                      }}
                    >
                      {isDragging ? (
                        <span className="pointer-events-none absolute left-2 top-2 whitespace-nowrap rounded-full bg-zinc-900/85 px-2 py-0.5 text-[10px] font-semibold text-white shadow-xs">
                          正在拖动 · {box.label}
                        </span>
                      ) : isTextEditableElementId(id, themeId) ? (
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            startInlineEdit(id);
                          }}
                          className="absolute right-1 top-1 hidden whitespace-nowrap rounded-full bg-zinc-900/85 px-1.5 py-0.5 text-[10px] font-medium text-white shadow-xs group-hover:inline-flex"
                        >
                          编辑文字
                        </button>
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

        {/* Right: Template Switcher, Cutout Toggle, Title Input & Save Button */}
        <div className="flex w-full shrink-0 flex-col justify-between gap-4 border-t border-zinc-100 p-4 sm:gap-5 sm:p-5 md:w-80 md:overflow-y-auto md:border-l md:border-t-0">
          <div className="space-y-5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-lg font-bold text-zinc-900">穿搭海报</h3>
                <p className="text-[11px] text-zinc-500">人物本地抠图 + 单品高清直出，原图零上传</p>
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

            {/* 3 Editorial Template Cards */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-zinc-700">拼贴模板</div>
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
                      className={`flex flex-col items-center gap-1.5 rounded-xl border-2 px-1.5 py-2.5 text-xs font-semibold transition ${
                        active
                          ? 'border-zinc-900 bg-zinc-50 text-zinc-900 shadow-xs'
                          : 'border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300'
                      }`}
                    >
                      <span
                        className="relative flex h-7 w-10 items-center justify-center overflow-hidden rounded-md border border-black/10 shadow-xs"
                        style={{ backgroundColor: theme.swatch }}
                        aria-hidden="true"
                      >
                        <span
                          className="h-4 w-5 rounded-[2px] border border-black/5 shadow-xs"
                          style={{ backgroundColor: theme.swatchSecondary }}
                        />
                      </span>
                      <span className="leading-tight">{theme.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Portrait presentation mode */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-zinc-700">人物呈现</div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setPortraitMode('cutout')}
                  className={`rounded-xl border px-3 py-2 text-xs font-medium transition ${
                    portraitMode === 'cutout'
                      ? 'border-zinc-900 bg-zinc-900 text-white'
                      : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:border-zinc-300'
                  }`}
                >
                  自动抠除背景
                </button>
                <button
                  type="button"
                  onClick={() => setPortraitMode('original')}
                  className={`rounded-xl border px-3 py-2 text-xs font-medium transition ${
                    portraitMode === 'original'
                      ? 'border-zinc-900 bg-zinc-900 text-white'
                      : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:border-zinc-300'
                  }`}
                >
                  保留原始照片
                </button>
              </div>
            </div>

            {/* Title / Look Label input */}
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-zinc-700">海报标题</span>
              <input
                type="text"
                maxLength={24}
                value={lookLabel}
                onChange={(e) => setLookLabel(e.target.value)}
                placeholder={titleHint}
                className="w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:border-zinc-700"
              />
            </label>

            {/* Editable per-box price / caption overrides */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-700">框内文字 / 价格</span>
                <span className="text-[11px] text-zinc-400">也可双击画布框编辑</span>
              </div>
              <div className="max-h-44 space-y-2 overflow-y-auto pr-0.5">
                {defaultBoxes
                  .filter((box) => isTextEditableElementId(box.id, themeId))
                  .map((box) => {
                    const hasOverride = Boolean(
                      layout.textOverrides && box.id in layout.textOverrides,
                    );
                    const value = hasOverride
                      ? (layout.textOverrides?.[box.id] ?? '')
                      : getDefaultPosterElementText(box.id, themeId, visibleItems, lookLabel);
                    const labelText =
                      box.kind === 'garment' && box.itemIndex !== undefined
                        ? `单品 ${box.itemIndex + 1}（${visibleItems[box.itemIndex]?.slotLabel ?? '单品'}）`
                        : box.kind === 'callout' && box.itemIndex !== undefined
                          ? `标注 ${box.itemIndex + 1}（${visibleItems[box.itemIndex]?.slotLabel ?? '单品'}）`
                          : box.label;
                    return (
                      <div key={box.id} className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-medium text-zinc-600">{labelText}</span>
                          {hasOverride ? (
                            <button
                              type="button"
                              onClick={() => resetElementText(box.id)}
                              className="text-[10px] text-zinc-400 hover:text-zinc-800"
                            >
                              恢复默认
                            </button>
                          ) : null}
                        </div>
                        <input
                          type="text"
                          maxLength={60}
                          value={value}
                          onChange={(e) => updateElementText(box.id, e.target.value, true)}
                          placeholder="留空则隐藏该行文字"
                          className="w-full rounded-lg border border-zinc-200 bg-zinc-50/70 px-2.5 py-1.5 text-xs text-zinc-900 outline-none transition focus:border-zinc-700 focus:bg-white"
                        />
                      </div>
                    );
                  })}
              </div>
            </div>

            {notice ? (
              <div
                className="rounded-xl border px-3 py-2 text-xs leading-relaxed"
                style={{
                  borderColor: activeTheme.swatch,
                  backgroundColor: '#faf9f7',
                  color: activeTheme.inkColor,
                }}
              >
                {notice}
              </div>
            ) : items.length === 0 ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">
                先将左侧单品拖入槽位并填写价格，海报就会自动生成抠图拼贴与价格标注。
              </div>
            ) : null}
          </div>

          <div className="space-y-2">
            <button
              type="button"
              disabled={saving || rendering || cutoutBusy || !previewUrl}
              onClick={() => void handleSave()}
              className="w-full rounded-xl bg-zinc-900 py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-zinc-800 disabled:opacity-50"
            >
              {saving ? '正在保存...' : cutoutBusy ? '正在抠图处理...' : '保存到本地 / 相册'}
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
