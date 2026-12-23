'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import type { SerializedGarmentAnalysis } from '@/lib/analyze';
import {
  PLATFORM_TAG_OPTIONS,
  type WorkbenchSubmittedImagesSnapshot,
  describeSizeChartSource,
  resolveWorkbenchSubmissionImages,
} from '@/lib/analyze-shared';
import {
  ACCOUNT_LIFECYCLE_CHANNEL,
  type AccountLifecycleMessage,
  closeAllActiveLocalMediaConnections,
  deleteLocalGarmentThumb,
  listLocalGarmentThumbs,
  saveLocalGarmentThumb,
  setLocalDestroyingBarrier,
} from '@/lib/idb-media';
import {
  type ProcessedGarmentScreenshot,
  processLocalGarmentScreenshot,
} from '@/lib/image-privacy';
import { WARDROBE_CATEGORY_LABELS } from '@/lib/profile-shared';
import type { VlmProviderKind } from '@/lib/quota';

interface GarmentAnalyzerWorkbenchProps {
  userId: string;
  activeVlmProvider: VlmProviderKind;
  hasBodyProfile: boolean;
  initialAnalyses: SerializedGarmentAnalysis[];
}

const SILHOUETTE_LABELS: Record<string, string> = {
  slim: '修身贴合',
  regular: '合身常规',
  loose: '宽松休闲',
  oversized: 'Oversize 大廓形',
};

const LENGTH_CLASS_LABELS: Record<string, string> = {
  cropped: '短款 / 高腰线',
  regular: '常规衣长/裤长',
  mid_long: '中长款（盖臀/及膝）',
  long: '长款 / 过膝及踝',
};

const WAISTLINE_LABELS: Record<string, string> = {
  high: '高腰',
  mid: '中腰',
  low: '低腰',
  natural: '自然腰线',
};

const PROVIDER_BADGES: Record<VlmProviderKind, string> = {
  mock: 'Mock 零费用本地引擎',
  zhipu: '智谱 GLM-4V-Flash（免费多模态）',
  dashscope: '阿里云百炼 Qwen-VL',
};

const SIZE_CHART_BADGE_CLASSES = {
  emerald: 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200',
  amber: 'bg-amber-50 text-amber-900 ring-1 ring-amber-200',
  rose: 'bg-rose-50 text-rose-800 ring-1 ring-rose-200',
  zinc: 'bg-zinc-100 text-zinc-600',
} as const;

function analysisThumbItemId(analysisId: string): string {
  return `analysis:${analysisId}`;
}

function extractImageFileFromDataTransfer(dt: DataTransfer | null): File | null {
  if (!dt) return null;
  if (dt.items) {
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i];
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) return file;
      }
    }
  }
  if (dt.files) {
    for (let i = 0; i < dt.files.length; i++) {
      const file = dt.files[i];
      if (file.type.startsWith('image/')) {
        return file;
      }
    }
  }
  return null;
}

export function GarmentAnalyzerWorkbench({
  userId,
  activeVlmProvider,
  hasBodyProfile,
  initialAnalyses,
}: GarmentAnalyzerWorkbenchProps) {
  const router = useRouter();
  const uid = useId();
  const dialogTitleId = `${uid}-size-chart-dialog-title`;

  // Step 1 & Step 2 draft screenshot states + last actually-submitted selection snapshot
  const [garmentDraft, setGarmentDraft] = useState<ProcessedGarmentScreenshot | null>(null);
  const [garmentPreviewUrl, setGarmentPreviewUrl] = useState<string | null>(null);
  const [sizeChartDraft, setSizeChartDraft] = useState<ProcessedGarmentScreenshot | null>(null);
  const [sizeChartPreviewUrl, setSizeChartPreviewUrl] = useState<string | null>(null);
  const [lastSubmittedImages, setLastSubmittedImages] = useState<
    WorkbenchSubmittedImagesSnapshot<ProcessedGarmentScreenshot, ProcessedGarmentScreenshot> | null
  >(null);
  const [draftChangedSinceSubmit, setDraftChangedSinceSubmit] = useState<boolean>(false);

  // Optional shopping metadata & BYOK states (omitted from request until explicitly touched so cache hits preserve saved values)
  const [platformTag, setPlatformTag] = useState<string>('');
  const [platformTouched, setPlatformTouched] = useState<boolean>(false);
  const [priceInput, setPriceInput] = useState<string>('');
  const [priceTouched, setPriceTouched] = useState<boolean>(false);
  const [showByokPanel, setShowByokPanel] = useState(false);
  const [byokProvider, setByokProvider] = useState<'zhipu' | 'dashscope'>('zhipu');
  const [byokApiKey, setByokApiKey] = useState('');

  // UI interaction states
  const [draggingGarment, setDraggingGarment] = useState(false);
  const [draggingChart, setDraggingChart] = useState(false);
  const [compressingTarget, setCompressingTarget] = useState<'garment' | 'chart' | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<{
    text: string;
    cacheHit?: boolean;
  } | null>(null);

  // Results & history states (single source of truth: activeAnalysis is derived from `analyses` + `selectedAnalysisId`)
  const [analyses, setAnalyses] = useState<SerializedGarmentAnalysis[]>(initialAnalyses);
  const [selectedAnalysisId, setSelectedAnalysisId] = useState<string | null>(
    initialAnalyses[0]?.id ?? null,
  );
  const [lastCacheHitId, setLastCacheHitId] = useState<string | null>(null);
  const [showRawJson, setShowRawJson] = useState<boolean>(false);
  const [historyThumbUrls, setHistoryThumbUrls] = useState<Record<string, string>>({});
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const activeAnalysis =
    analyses.find(item => item.id === selectedAnalysisId) ?? analyses[0] ?? null;
  const lastCacheHit = Boolean(activeAnalysis && activeAnalysis.id === lastCacheHitId);

  // DOM & lifecycle refs
  const garmentFileInputRef = useRef<HTMLInputElement | null>(null);
  const chartFileInputRef = useRef<HTMLInputElement | null>(null);
  const sizeChartDialogRef = useRef<HTMLDialogElement | null>(null);
  const skipChartButtonRef = useRef<HTMLButtonElement | null>(null);

  const unmountedRef = useRef(false);
  const destroyingRef = useRef(false);
  const analyzingRef = useRef(false);
  const deletingRef = useRef(false);
  const compressingRef = useRef(false);
  const hasExistingGarmentDraftRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  function resetOptionalMetadataDraft() {
    setPlatformTag('');
    setPlatformTouched(false);
    setPriceInput('');
    setPriceTouched(false);
  }

  const garmentUrlRef = useRef<string | null>(null);
  const chartUrlRef = useRef<string | null>(null);
  const historyThumbUrlsRef = useRef<Record<string, string>>({});

  function revokeDraftUrls() {
    if (garmentUrlRef.current) {
      URL.revokeObjectURL(garmentUrlRef.current);
      garmentUrlRef.current = null;
    }
    if (chartUrlRef.current) {
      URL.revokeObjectURL(chartUrlRef.current);
      chartUrlRef.current = null;
    }
  }

  function revokeAllObjectUrls() {
    revokeDraftUrls();
    for (const url of Object.values(historyThumbUrlsRef.current)) {
      URL.revokeObjectURL(url);
    }
    historyThumbUrlsRef.current = {};
  }

  function openSizeChartModal() {
    const dialog = sizeChartDialogRef.current;
    if (!dialog || dialog.open) return;
    setErrorMsg(null);
    dialog.showModal();
    // React's autoFocus is not reflected as a DOM attribute, so focus the safe primary action explicitly.
    skipChartButtonRef.current?.focus();
  }

  function closeSizeChartModal() {
    const dialog = sizeChartDialogRef.current;
    if (!dialog || !dialog.open) return;
    dialog.close();
  }

  async function ingestGarmentFile(file: File, autoOpenModal = true) {
    if (destroyingRef.current || analyzingRef.current || compressingRef.current) return;
    compressingRef.current = true;
    setCompressingTarget('garment');
    setErrorMsg(null);
    setStatusBanner(null);

    try {
      const processed = await processLocalGarmentScreenshot(file, {
        maxDimension: 1280,
        extractThumb: true,
      });
      if (unmountedRef.current || destroyingRef.current) return;

      if (garmentUrlRef.current) {
        URL.revokeObjectURL(garmentUrlRef.current);
      }
      const nextGarmentUrl = URL.createObjectURL(processed.previewBlob);
      garmentUrlRef.current = nextGarmentUrl;

      // Reset previous size-chart draft; also clear prior item's platform/price when replacing an existing garment draft
      if (chartUrlRef.current) {
        URL.revokeObjectURL(chartUrlRef.current);
        chartUrlRef.current = null;
      }
      setSizeChartDraft(null);
      setSizeChartPreviewUrl(null);
      if (hasExistingGarmentDraftRef.current) {
        resetOptionalMetadataDraft();
      }
      hasExistingGarmentDraftRef.current = true;

      setGarmentDraft(processed);
      setGarmentPreviewUrl(nextGarmentUrl);
      setDraftChangedSinceSubmit(true);

      if (autoOpenModal) {
        openSizeChartModal();
      }
    } catch (err) {
      if (!unmountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : '衣服截图本地压缩失败，请更换图片');
      }
    } finally {
      compressingRef.current = false;
      if (!unmountedRef.current) {
        setCompressingTarget(null);
      }
    }
  }

  async function ingestSizeChartFile(file: File) {
    if (destroyingRef.current || analyzingRef.current || compressingRef.current) return;
    compressingRef.current = true;
    setCompressingTarget('chart');
    setErrorMsg(null);

    try {
      const processed = await processLocalGarmentScreenshot(file, {
        maxDimension: 1280,
        extractThumb: false,
      });
      if (unmountedRef.current || destroyingRef.current) return;

      if (chartUrlRef.current) {
        URL.revokeObjectURL(chartUrlRef.current);
      }
      const nextChartUrl = URL.createObjectURL(processed.previewBlob);
      chartUrlRef.current = nextChartUrl;

      setSizeChartDraft(processed);
      setSizeChartPreviewUrl(nextChartUrl);
      setDraftChangedSinceSubmit(true);
    } catch (err) {
      if (!unmountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : '尺码表截图本地处理失败，请更换图片');
      }
    } finally {
      compressingRef.current = false;
      if (!unmountedRef.current) {
        setCompressingTarget(null);
      }
    }
  }

  const ingestGarmentRef = useRef(ingestGarmentFile);
  const ingestSizeChartRef = useRef(ingestSizeChartFile);
  useEffect(() => {
    // Keep latest handlers for the window-level paste listener without re-subscribing every render.
    ingestGarmentRef.current = ingestGarmentFile;
    ingestSizeChartRef.current = ingestSizeChartFile;
  });

  useEffect(() => {
    unmountedRef.current = false;

    async function hydrateHistoryThumbs() {
      try {
        const stored = await listLocalGarmentThumbs(userId);
        if (unmountedRef.current || destroyingRef.current || stored.length === 0) return;

        const nextMap: Record<string, string> = {};
        for (const rec of stored) {
          if (!rec.itemId.startsWith('analysis:')) continue;
          const analysisId = rec.itemId.slice('analysis:'.length);
          if (analysisId) {
            nextMap[analysisId] = URL.createObjectURL(rec.blob);
          }
        }

        for (const oldUrl of Object.values(historyThumbUrlsRef.current)) {
          URL.revokeObjectURL(oldUrl);
        }
        historyThumbUrlsRef.current = nextMap;
        setHistoryThumbUrls(nextMap);
      } catch {
        // Degrade gracefully when IndexedDB is unavailable.
      }
    }

    void hydrateHistoryThumbs();

    // Global Ctrl+V / Cmd+V screenshot paste handler
    const handleWindowPaste = (event: ClipboardEvent) => {
      if (destroyingRef.current || analyzingRef.current || compressingRef.current) return;
      const pastedImage = extractImageFileFromDataTransfer(event.clipboardData);
      if (!pastedImage) {
        // Leave normal text pasting inside inputs untouched
        return;
      }
      event.preventDefault();
      if (sizeChartDialogRef.current?.open) {
        void ingestSizeChartRef.current(pastedImage);
      } else {
        void ingestGarmentRef.current(pastedImage, true);
      }
    };

    window.addEventListener('paste', handleWindowPaste);

    // Progressive enhancement fallback for `<dialog closedby="any">` on browsers lacking `HTMLDialogElement.prototype.closedBy`
    const dialogEl = sizeChartDialogRef.current;
    let cleanupDialogListeners: (() => void) | null = null;

    if (dialogEl) {
      const handleDialogCancel = (e: Event) => {
        if (analyzingRef.current) {
          e.preventDefault();
        }
      };

      const handleDialogClose = () => {
        dialogEl.returnValue = '';
      };

      dialogEl.addEventListener('cancel', handleDialogCancel);
      dialogEl.addEventListener('close', handleDialogClose);

      let removeLightDismissFallback: (() => void) | null = null;
      if (
        typeof HTMLDialogElement !== 'undefined' &&
        !('closedBy' in HTMLDialogElement.prototype)
      ) {
        let pressedOutside = false;
        const isPointerOutside = (e: PointerEvent) => {
          const rect = dialogEl.getBoundingClientRect();
          return (
            e.clientX < rect.left ||
            e.clientX > rect.right ||
            e.clientY < rect.top ||
            e.clientY > rect.bottom
          );
        };
        const onPointerDown = (e: PointerEvent) => {
          pressedOutside = e.target === dialogEl && isPointerOutside(e);
        };
        const onPointerUp = (e: PointerEvent) => {
          if (
            pressedOutside &&
            !analyzingRef.current &&
            e.target === dialogEl &&
            isPointerOutside(e)
          ) {
            dialogEl.close();
          }
          pressedOutside = false;
        };
        dialogEl.addEventListener('pointerdown', onPointerDown);
        dialogEl.addEventListener('pointerup', onPointerUp);
        removeLightDismissFallback = () => {
          dialogEl.removeEventListener('pointerdown', onPointerDown);
          dialogEl.removeEventListener('pointerup', onPointerUp);
        };
      }

      cleanupDialogListeners = () => {
        dialogEl.removeEventListener('cancel', handleDialogCancel);
        dialogEl.removeEventListener('close', handleDialogClose);
        removeLightDismissFallback?.();
      };
    }

    // Multi-tab account destroy barrier listener
    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(ACCOUNT_LIFECYCLE_CHANNEL);
        channel.onmessage = (event: MessageEvent<AccountLifecycleMessage>) => {
          const msg = event.data;
          if (!msg || msg.userId !== userId) return;
          if (msg.type === 'ACCOUNT_DESTROYING') {
            setLocalDestroyingBarrier(userId, true);
            destroyingRef.current = true;
            abortControllerRef.current?.abort();
            closeSizeChartModal();
            closeAllActiveLocalMediaConnections();
            revokeAllObjectUrls();
            setGarmentDraft(null);
            setGarmentPreviewUrl(null);
            setSizeChartDraft(null);
            setSizeChartPreviewUrl(null);
            setLastSubmittedImages(null);
            setDraftChangedSinceSubmit(false);
            setHistoryThumbUrls({});
          } else if (msg.type === 'ACCOUNT_DESTROY_ABORTED') {
            setLocalDestroyingBarrier(userId, false);
            destroyingRef.current = false;
          } else if (msg.type === 'ACCOUNT_DESTROYED') {
            router.push('/auth?destroyed=1');
            router.refresh();
          }
        };
      } catch {
        channel = null;
      }
    }

    return () => {
      unmountedRef.current = true;
      abortControllerRef.current?.abort();
      window.removeEventListener('paste', handleWindowPaste);
      cleanupDialogListeners?.();
      channel?.close();
      revokeAllObjectUrls();
    };
  }, [userId, router]);

  async function runAnalyzeRequest(options: { skipSizeChart?: boolean; forceRefresh?: boolean }) {
    if (analyzingRef.current || deletingRef.current || destroyingRef.current) {
      return;
    }

    const isForceRefresh = options.forceRefresh === true;
    const resolvedSubmission = resolveWorkbenchSubmissionImages({
      mode: isForceRefresh ? 'force_refresh' : 'regular',
      skipSizeChart: options.skipSizeChart,
      currentGarment: garmentDraft,
      currentSizeChart: sizeChartDraft,
      lastSubmitted: lastSubmittedImages,
      draftChangedSinceLastSubmit: draftChangedSinceSubmit,
    });

    if (!resolvedSubmission) {
      return;
    }

    const trimmedPrice = priceInput.trim();
    if (priceTouched && trimmedPrice !== '') {
      const parsedPrice = Number(trimmedPrice);
      if (!Number.isFinite(parsedPrice) || parsedPrice < 0 || parsedPrice > 999999) {
        setErrorMsg('参考价格请填写 0 ~ 999999 之间的有效数字');
        return;
      }
    }

    // Record the exact submitted image choice before firing so forceRefresh without input edits strictly replays it.
    setLastSubmittedImages(resolvedSubmission);
    setDraftChangedSinceSubmit(false);

    analyzingRef.current = true;
    setAnalyzing(true);
    setErrorMsg(null);
    setStatusBanner(null);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    const targetGarment = resolvedSubmission.garment;
    const chartPayload = resolvedSubmission.sizeChart?.dataUrl ?? null;
    const effectiveSkippedChart = resolvedSubmission.skippedSizeChart;
    const trimmedByok = byokApiKey.trim();

    const requestBody: Record<string, unknown> = {
      garmentImageDataUrl: targetGarment.dataUrl,
      sizeChartImageDataUrl: chartPayload,
      clientHintColor: targetGarment.dominantColor,
      forceRefresh: isForceRefresh,
    };
    if (platformTouched) {
      requestBody.platformTag = platformTag || null;
    }
    if (priceTouched) {
      requestBody.priceCny = trimmedPrice !== '' ? Number(trimmedPrice) : null;
    }
    if (trimmedByok) {
      requestBody.byokApiKey = trimmedByok;
      requestBody.byokProvider = byokProvider;
    }

    try {
      const response = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        cacheHit?: boolean;
        analysis?: SerializedGarmentAnalysis;
        message?: string;
      };

      if (unmountedRef.current || destroyingRef.current) return;

      if (!response.ok || !data.analysis) {
        setErrorMsg(data.message ?? '识衣解析未成功，请检查图片或稍后重试');
        return;
      }

      const savedAnalysis = data.analysis;
      const isCacheHit = Boolean(data.cacheHit);

      // Persist compact garment thumbnail locally in browser IndexedDB (0 bytes on server)
      try {
        const rec = await saveLocalGarmentThumb(
          userId,
          analysisThumbItemId(savedAnalysis.id),
          targetGarment.thumbBlob,
        );
        if (!unmountedRef.current && !destroyingRef.current) {
          const prevThumbUrl = historyThumbUrlsRef.current[savedAnalysis.id];
          if (prevThumbUrl) {
            URL.revokeObjectURL(prevThumbUrl);
          }
          const nextThumbUrl = URL.createObjectURL(rec.blob);
          historyThumbUrlsRef.current[savedAnalysis.id] = nextThumbUrl;
          setHistoryThumbUrls(prev => ({
            ...prev,
            [savedAnalysis.id]: nextThumbUrl,
          }));
        }
      } catch {
        // Non-fatal if browser blocks IndexedDB writes in strict incognito mode.
      }

      closeSizeChartModal();
      setSelectedAnalysisId(savedAnalysis.id);
      setLastCacheHitId(isCacheHit ? savedAnalysis.id : null);
      setAnalyses(prev => {
        const filtered = prev.filter(item => item.id !== savedAnalysis.id);
        return [savedAnalysis, ...filtered].slice(0, 20);
      });
      resetOptionalMetadataDraft();

      const isSimulatedEngine = savedAnalysis.parsedSpecs.analyzerMeta.provider === 'mock';
      let successText = isSimulatedEngine
        ? '已完成双图模拟模板解析（当前为 Mock 演示通道 · ¥0 不扣试穿额度）'
        : '已完成衣服款式 + 尺码表双图结构化解析（¥0 免费不扣试穿额度）';
      if (isCacheHit) {
        successText = '命中 SHA-256 截图去重缓存 · 零上游调用秒级返回（¥0 免费不扣试穿额度）';
      } else if (effectiveSkippedChart) {
        successText = isSimulatedEngine
          ? '已完成单图模拟款式解析（已跳过尺码表 · Mock 演示通道）'
          : '已完成单图款式视觉解析（已跳过尺码表 · ¥0 免费不扣试穿额度）';
      }
      setStatusBanner({ cacheHit: isCacheHit, text: successText });
    } catch (err) {
      if (unmountedRef.current || destroyingRef.current) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      setErrorMsg('网络请求中断，请重试');
    } finally {
      analyzingRef.current = false;
      if (!unmountedRef.current) {
        setAnalyzing(false);
      }
    }
  }

  async function handleDeleteHistoryItem(itemId: string) {
    if (deletingRef.current || analyzingRef.current || destroyingRef.current) return;
    deletingRef.current = true;
    setDeletingId(itemId);
    setErrorMsg(null);

    try {
      const response = await fetch(`/api/analyze?id=${encodeURIComponent(itemId)}`, {
        method: 'DELETE',
      });
      if (unmountedRef.current) return;

      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { message?: string };
        setErrorMsg(data.message ?? '删除识衣记录失败');
        return;
      }

      try {
        await deleteLocalGarmentThumb(userId, analysisThumbItemId(itemId));
      } catch {
        // Ignore IndexedDB cleanup error.
      }

      const oldThumbUrl = historyThumbUrlsRef.current[itemId];
      if (oldThumbUrl) {
        URL.revokeObjectURL(oldThumbUrl);
        delete historyThumbUrlsRef.current[itemId];
      }
      setHistoryThumbUrls(prev => {
        const copy = { ...prev };
        delete copy[itemId];
        return copy;
      });

      setAnalyses(prev => prev.filter(item => item.id !== itemId));
      setLastCacheHitId(prev => (prev === itemId ? null : prev));
    } catch {
      if (!unmountedRef.current) {
        setErrorMsg('网络异常，删除识衣记录未成功');
      }
    } finally {
      deletingRef.current = false;
      if (!unmountedRef.current) {
        setDeletingId(null);
      }
    }
  }

  function handleClearDrafts() {
    if (analyzingRef.current || deletingRef.current) return;
    revokeDraftUrls();
    hasExistingGarmentDraftRef.current = false;
    setGarmentDraft(null);
    setGarmentPreviewUrl(null);
    setSizeChartDraft(null);
    setSizeChartPreviewUrl(null);
    setLastSubmittedImages(null);
    setDraftChangedSinceSubmit(false);
    resetOptionalMetadataDraft();
    setErrorMsg(null);
    setStatusBanner(null);
  }

  const effectiveDisplayProvider: VlmProviderKind = byokApiKey.trim()
    ? byokProvider
    : activeVlmProvider;

  const primaryAnalyzeLabel = sizeChartDraft
    ? '开始双图精准识衣（含尺码表 OCR）'
    : '跳过尺码图 · 仅凭款式图直接识衣';

  function renderDraftChartStatusBadge() {
    if (!sizeChartDraft) {
      return (
        <span className="rounded-full bg-amber-100 px-2.5 py-0.5 font-medium text-amber-900">
          未附带尺码表（可补传或直接跳过）
        </span>
      );
    }
    if (!draftChangedSinceSubmit && lastSubmittedImages?.skippedSizeChart) {
      return (
        <span className="rounded-full bg-amber-100 px-2.5 py-0.5 font-medium text-amber-900">
          草稿含尺码图（上次提交已跳过；点下方主按钮可按双图解析）
        </span>
      );
    }
    return (
      <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 font-medium text-emerald-900">
        已附带尺码表图（{sizeChartDraft.sizeKb} KB）
      </span>
    );
  }

  return (
    <div className="space-y-6">
      {/* Main Step 1 Upload & Paste Workbench Card */}
      <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-zinc-900 px-2.5 py-0.5 text-xs font-semibold text-white">
                高频免费识衣层 · ¥0 不扣试穿额度
              </span>
              <span className="rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-0.5 text-xs font-medium text-zinc-700">
                当前识衣通道：{PROVIDER_BADGES[effectiveDisplayProvider]}
              </span>
            </div>
            <h2 className="pt-1 text-xl font-bold text-zinc-900">
              跨平台商品截图极速识衣 & 尺码表 OCR
            </h2>
            <p className="text-xs leading-relaxed text-zinc-600">
              逛淘宝、拼多多、小红书、抖音看到心动衣服？直接截屏按{' '}
              <kbd className="rounded border border-zinc-300 bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-zinc-800">
                Ctrl + V
              </kbd>{' '}
              粘贴，或从手机相册选图。图片在浏览器本地压缩且推理完即焚，服务端零原图落盘。
            </p>
          </div>

          <button
            type="button"
            onClick={() => setShowByokPanel(prev => !prev)}
            className="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs font-medium text-zinc-700 transition hover:border-zinc-900 hover:bg-white"
          >
            {showByokPanel ? '收起实模密钥设置' : '可选：切换智谱/百炼 BYOK'}
          </button>
        </div>

        {!hasBodyProfile && (
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs text-amber-950">
            提示：你还未填写个人身高体重记忆档案，当前可正常识衣提取尺码表；填写档案后即可联动计算厘米级合身余量。
          </div>
        )}

        {showByokPanel && (
          <div className="mt-4 rounded-xl border border-zinc-200 bg-zinc-50/80 p-4 text-xs">
            <div className="font-semibold text-zinc-900">
              自带国内免费/低价多模态 API Key（仅当前页面内存单次转发，绝不写入数据库）
            </div>
            <p className="mt-1 text-zinc-500">
              智谱开放平台 <code className="font-mono">glm-4v-flash</code> 提供官方免费多模态调用额度；留空则使用服务端默认通道（{PROVIDER_BADGES[activeVlmProvider]}）。
            </p>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor={`${uid}-byok-provider`} className="block font-medium text-zinc-700">
                  目标多模态平台
                </label>
                <select
                  id={`${uid}-byok-provider`}
                  value={byokProvider}
                  onChange={e => setByokProvider(e.target.value === 'dashscope' ? 'dashscope' : 'zhipu')}
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-900"
                >
                  <option value="zhipu">智谱 BigModel (glm-4v-flash 免费)</option>
                  <option value="dashscope">阿里云百炼 (qwen-vl-plus)</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label htmlFor={`${uid}-byok-key`} className="block font-medium text-zinc-700">
                  API Key（留空即走默认零费用通道）
                </label>
                <input
                  id={`${uid}-byok-key`}
                  type="password"
                  autoComplete="off"
                  placeholder="粘贴你的智谱或阿里云百炼 API Key..."
                  value={byokApiKey}
                  onChange={e => setByokApiKey(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-900"
                />
              </div>
            </div>
          </div>
        )}

        {/* Optional Platform & Price Tag Bar */}
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-medium text-zinc-500">来源平台(选填)：</span>
            {PLATFORM_TAG_OPTIONS.map(tag => {
              const active = platformTag === tag;
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => {
                    setPlatformTag(active ? '' : tag);
                    setPlatformTouched(true);
                  }}
                  className={`rounded-full px-2.5 py-1 text-xs font-medium transition ${
                    active
                      ? 'bg-zinc-900 text-white'
                      : 'border border-zinc-200 bg-zinc-50 text-zinc-700 hover:border-zinc-400'
                  }`}
                >
                  {tag}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5 sm:ml-auto">
            <label htmlFor={`${uid}-price-cny`} className="text-xs font-medium text-zinc-500">
              参考价(选填)：
            </label>
            <div className="relative">
              <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-xs text-zinc-400">
                ¥
              </span>
              <input
                id={`${uid}-price-cny`}
                type="number"
                inputMode="decimal"
                min={0}
                max={999999}
                step="0.01"
                placeholder="129"
                value={priceInput}
                onChange={e => {
                  setPriceInput(e.target.value);
                  setPriceTouched(true);
                }}
                className="w-28 rounded-lg border border-zinc-300 bg-white py-1.5 pr-2.5 pl-6 text-xs text-zinc-900"
              />
            </div>
            {(platformTouched || priceTouched) && (
              <button
                type="button"
                onClick={() => {
                  setPlatformTag('');
                  setPriceInput('');
                  setPlatformTouched(true);
                  setPriceTouched(true);
                }}
                className="rounded-lg px-2 py-1 text-[11px] text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800"
              >
                置空备注
              </button>
            )}
          </div>
        </div>

        {/* Hidden file inputs */}
        <input
          ref={garmentFileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="sr-only"
          onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void ingestGarmentFile(file, true);
          }}
        />
        <input
          ref={chartFileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="sr-only"
          onChange={e => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void ingestSizeChartFile(file);
          }}
        />

        {/* Step 1 Dropzone or Draft Preview */}
        {!garmentDraft ? (
          <div
            onDragOver={e => {
              e.preventDefault();
              setDraggingGarment(true);
            }}
            onDragLeave={e => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setDraggingGarment(false);
              }
            }}
            onDrop={e => {
              e.preventDefault();
              setDraggingGarment(false);
              const file = extractImageFileFromDataTransfer(e.dataTransfer);
              if (file) void ingestGarmentFile(file, true);
            }}
            className={`mt-5 rounded-2xl border-2 border-dashed p-8 text-center transition sm:p-10 ${
              draggingGarment
                ? 'border-orange-600 bg-orange-50/60'
                : 'border-zinc-300 bg-zinc-50/60 hover:border-zinc-500 hover:bg-zinc-50'
            }`}
          >
            <div className="mx-auto max-w-md space-y-3">
              <div className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-zinc-900 text-sm font-bold text-white">
                1/2
              </div>
              <h3 className="text-base font-bold text-zinc-900">
                第 1 步：粘贴或上传「衣服款式截图」
              </h3>
              <p className="text-xs leading-relaxed text-zinc-600">
                电脑端直接在任意位置按 <span className="font-semibold text-zinc-900">Ctrl + V</span>{' '}
                粘贴截图，或将商品图拖入此处；手机端点击下方按钮从相册选截屏（支持 JPG / PNG / WebP）。
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  disabled={compressingTarget === 'garment' || analyzing}
                  onClick={() => garmentFileInputRef.current?.click()}
                  className="rounded-xl bg-zinc-900 px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-zinc-800 disabled:opacity-50"
                >
                  {compressingTarget === 'garment' ? '正在本地安全压缩截图...' : '从相册 / 文件夹选择衣服图'}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-5 rounded-2xl border border-zinc-200 bg-zinc-50/70 p-5">
            <div className="grid gap-5 sm:grid-cols-[180px_1fr]">
              <div className="relative overflow-hidden rounded-xl border border-zinc-200 bg-white">
                {garmentPreviewUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={garmentPreviewUrl}
                    alt="待识衣商品款式预览"
                    className="h-48 w-full object-contain p-2"
                  />
                )}
                <span className="absolute top-2 left-2 rounded-md bg-zinc-900/85 px-2 py-0.5 text-[11px] font-medium text-white">
                  1. 款式图已就绪
                </span>
              </div>

              <div className="flex flex-col justify-between space-y-4">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-zinc-900">
                      本地压缩尺寸：{garmentDraft.width} × {garmentDraft.height}px（{garmentDraft.sizeKb} KB）
                    </span>
                    <span className="rounded-full bg-white px-2.5 py-0.5 text-zinc-700 ring-1 ring-zinc-200">
                      画布初测色调：{garmentDraft.dominantColor}
                    </span>
                    {renderDraftChartStatusBadge()}
                  </div>

                  {sizeChartPreviewUrl && (
                    <div className="flex items-center gap-3 rounded-xl border border-zinc-200 bg-white p-2.5">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={sizeChartPreviewUrl}
                        alt="商家尺码表预览"
                        className="h-14 w-20 rounded-lg border border-zinc-100 object-contain"
                      />
                      <div className="min-w-0 flex-1 text-xs">
                        <div className="font-semibold text-zinc-900">第 2 步：尺码表 / 面料截图已添加</div>
                        <div className="text-zinc-500">将自动 OCR 提取 S~XL 平铺维度与面料百分比</div>
                      </div>
                      <button
                        type="button"
                        disabled={analyzing}
                        onClick={() => {
                          if (chartUrlRef.current) {
                            URL.revokeObjectURL(chartUrlRef.current);
                            chartUrlRef.current = null;
                          }
                          setSizeChartDraft(null);
                          setSizeChartPreviewUrl(null);
                          setDraftChangedSinceSubmit(true);
                        }}
                        className="rounded-lg px-2.5 py-1 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800"
                      >
                        移除尺码图
                      </button>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={analyzing || deletingId !== null}
                    onClick={() =>
                      void runAnalyzeRequest({
                        skipSizeChart: !sizeChartDraft,
                      })
                    }
                    className="rounded-xl bg-zinc-900 px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-zinc-800 disabled:opacity-50"
                  >
                    {analyzing ? '正在多模态识衣解析中...' : primaryAnalyzeLabel}
                  </button>

                  <button
                    type="button"
                    disabled={analyzing}
                    onClick={openSizeChartModal}
                    className="rounded-xl border border-zinc-300 bg-white px-4 py-2.5 text-xs font-semibold text-zinc-800 transition hover:border-zinc-900 disabled:opacity-50"
                  >
                    {sizeChartDraft ? '更换尺码表截图' : '+ 补充尺码表 / 面料图'}
                  </button>

                  <button
                    type="button"
                    disabled={analyzing}
                    onClick={() => garmentFileInputRef.current?.click()}
                    className="rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-xs font-medium text-zinc-700 transition hover:border-zinc-400 disabled:opacity-50"
                  >
                    重选衣服图
                  </button>

                  <button
                    type="button"
                    disabled={analyzing}
                    onClick={handleClearDrafts}
                    className="rounded-xl px-3 py-2.5 text-xs text-zinc-500 hover:bg-zinc-200/60 hover:text-zinc-800 disabled:opacity-50"
                  >
                    清空
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-900"
          >
            {errorMsg}
          </div>
        )}

        {statusBanner && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50/80 px-4 py-3 text-xs font-medium text-emerald-950">
            <span>{statusBanner.text}</span>
            {(garmentDraft || lastSubmittedImages) && (
              <button
                type="button"
                disabled={analyzing}
                onClick={() =>
                  void runAnalyzeRequest({
                    forceRefresh: true,
                  })
                }
                className="underline hover:text-emerald-700 disabled:opacity-50"
              >
                忽略缓存强制重新解析
              </button>
            )}
          </div>
        )}
      </section>

      {/* Step 2 Native Modal Dialog: Size Chart / Fabric Screenshot Prompt (Supports 1-Click Skip) */}
      <dialog
        ref={sizeChartDialogRef}
        aria-labelledby={dialogTitleId}
        {...({ closedby: 'any' } as Record<string, string>)}
        className="m-auto w-[calc(100%-2rem)] max-w-lg rounded-3xl border border-zinc-200 bg-white p-0 text-zinc-900 shadow-2xl"
      >
        <div className="space-y-5 p-6 sm:p-7">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <span className="inline-block rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
                第 2 步（选填 · 可一键跳过）
              </span>
              <h1 id={dialogTitleId} className="text-lg font-bold text-zinc-900">
                顺手贴一张商家的「尺码表 / 面料成分截图」？
              </h1>
            </div>
            <button
              type="button"
              disabled={analyzing}
              onClick={closeSizeChartModal}
              aria-label="关闭尺码表上传引导窗"
              className="rounded-lg border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-100 disabled:opacity-50"
            >
              关闭
            </button>
          </div>

          <p className="text-xs leading-relaxed text-zinc-600">
            上传尺码表后，AI 会自动 OCR 提取精确的 S/M/L/XL 衣长、胸围、腰围与真实面料含量；如果详情页没放尺码表或懒得截，直接点下方<strong className="font-semibold text-zinc-900">「一键跳过」</strong>即可！
          </p>

          <div
            onDragOver={e => {
              e.preventDefault();
              setDraggingChart(true);
            }}
            onDragLeave={e => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setDraggingChart(false);
              }
            }}
            onDrop={e => {
              e.preventDefault();
              setDraggingChart(false);
              const file = extractImageFileFromDataTransfer(e.dataTransfer);
              if (file) void ingestSizeChartFile(file);
            }}
            className={`rounded-2xl border-2 border-dashed p-5 text-center transition ${
              draggingChart
                ? 'border-orange-600 bg-orange-50/70'
                : 'border-zinc-300 bg-zinc-50/80 hover:border-zinc-500'
            }`}
          >
            {sizeChartPreviewUrl && sizeChartDraft ? (
              <div className="space-y-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={sizeChartPreviewUrl}
                  alt="已选尺码表截图预览"
                  className="mx-auto max-h-44 rounded-xl border border-zinc-200 bg-white object-contain p-1.5"
                />
                <div className="text-xs font-medium text-emerald-800">
                  尺码表截图已就绪（{sizeChartDraft.width}×{sizeChartDraft.height}px · {sizeChartDraft.sizeKb} KB）
                </div>
                <button
                  type="button"
                  disabled={analyzing || compressingTarget === 'chart'}
                  onClick={() => chartFileInputRef.current?.click()}
                  className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:border-zinc-900"
                >
                  重新选择尺码表图
                </button>
              </div>
            ) : (
              <div className="space-y-2.5 py-2">
                <div className="text-xs font-semibold text-zinc-900">
                  在此弹窗直接按 <kbd className="rounded border border-zinc-300 bg-white px-1.5 py-0.5 font-mono">Ctrl + V</kbd> 粘贴尺码表，或拖入/选图
                </div>
                <div className="text-[11px] text-zinc-500">
                  支持商品详情页尺码表、水洗标或面料成分表截屏
                </div>
                <button
                  type="button"
                  disabled={analyzing || compressingTarget === 'chart'}
                  onClick={() => chartFileInputRef.current?.click()}
                  className="mt-1 rounded-xl border border-zinc-300 bg-white px-4 py-2 text-xs font-semibold text-zinc-900 transition hover:border-zinc-900 disabled:opacity-50"
                >
                  {compressingTarget === 'chart' ? '正在处理尺码图...' : '选择尺码表 / 面料截图'}
                </button>
              </div>
            )}
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-900"
            >
              {errorMsg}
            </div>
          )}

          <div className="flex flex-col-reverse gap-2.5 pt-1 sm:flex-row sm:justify-end">
            <button
              ref={skipChartButtonRef}
              type="button"
              disabled={analyzing || deletingId !== null}
              onClick={() => void runAnalyzeRequest({ skipSizeChart: true })}
              className="rounded-xl border border-zinc-300 bg-zinc-50 px-4 py-2.5 text-xs font-semibold text-zinc-800 transition hover:border-zinc-900 hover:bg-white disabled:opacity-50"
            >
              {analyzing && !sizeChartDraft
                ? '正在仅凭款式图识衣...'
                : '跳过尺码图，直接识衣 →'}
            </button>

            <button
              type="button"
              disabled={!sizeChartDraft || analyzing || deletingId !== null}
              onClick={() => void runAnalyzeRequest({ skipSizeChart: false })}
              className="rounded-xl bg-zinc-900 px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {analyzing && sizeChartDraft
                ? '正在双图精准解析...'
                : '已传尺码表，开始双图解析'}
            </button>
          </div>
        </div>
      </dialog>

      {/* Active Structured Garment Specs Result Card */}
      {activeAnalysis && (
        <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-xs sm:p-8">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-zinc-100 pb-5">
            <div className="flex items-start gap-4">
              {historyThumbUrls[activeAnalysis.id] && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={historyThumbUrls[activeAnalysis.id]}
                  alt={activeAnalysis.parsedSpecs.garmentName}
                  className="h-20 w-20 shrink-0 rounded-xl border border-zinc-200 bg-zinc-50 object-contain p-1"
                />
              )}
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <span className="rounded-md bg-zinc-900 px-2 py-0.5 font-semibold text-white">
                    {WARDROBE_CATEGORY_LABELS[activeAnalysis.parsedSpecs.category] ??
                      activeAnalysis.parsedSpecs.category}
                  </span>
                  <span className="rounded-md bg-zinc-100 px-2 py-0.5 font-medium text-zinc-700">
                    {activeAnalysis.parsedSpecs.subCategory}
                  </span>
                  {activeAnalysis.platformTag && (
                    <span className="rounded-md bg-orange-50 px-2 py-0.5 font-semibold text-orange-800 ring-1 ring-orange-200">
                      {activeAnalysis.platformTag}
                    </span>
                  )}
                  {activeAnalysis.priceCny !== null && (
                    <span className="rounded-md bg-amber-50 px-2 py-0.5 font-semibold text-amber-900 ring-1 ring-amber-200">
                      ¥{activeAnalysis.priceCny}
                    </span>
                  )}
                  {(() => {
                    const chartUi = describeSizeChartSource(
                      activeAnalysis.parsedSpecs.sizeChartSource,
                      activeAnalysis.parsedSpecs.sizeChart.length,
                    );
                    return (
                      <span
                        className={`rounded-md px-2 py-0.5 font-medium ${SIZE_CHART_BADGE_CLASSES[chartUi.badgeTone]}`}
                      >
                        {chartUi.badgeLabel}
                      </span>
                    );
                  })()}
                  {lastCacheHit && (
                    <span className="rounded-md bg-sky-50 px-2 py-0.5 font-semibold text-sky-800 ring-1 ring-sky-200">
                      SHA-256 缓存秒回
                    </span>
                  )}
                </div>

                <h3 className="text-lg font-bold text-zinc-900">
                  {activeAnalysis.parsedSpecs.garmentName}
                </h3>
                <p className="text-xs text-zinc-500">
                  解析引擎：{PROVIDER_BADGES[activeAnalysis.parsedSpecs.analyzerMeta.provider]} (
                  {activeAnalysis.parsedSpecs.analyzerMeta.model}) · 指纹{' '}
                  <code className="font-mono">{activeAnalysis.imageSha256.slice(0, 12)}</code>
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowRawJson(prev => !prev)}
              className="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs font-medium text-zinc-700 transition hover:border-zinc-900 hover:bg-white"
            >
              {showRawJson ? '收起参数 JSON' : '查看结构化 JSON'}
            </button>
          </div>

          {/* Core Specs Attribute Grid */}
          <div className="mt-5 grid gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-zinc-100 bg-zinc-50/70 p-3.5">
              <div className="text-[11px] text-zinc-500">主色调 / 辅色</div>
              <div className="mt-1 text-xs font-bold text-zinc-900">
                {activeAnalysis.parsedSpecs.primaryColor}
                {activeAnalysis.parsedSpecs.secondaryColors.length > 0
                  ? ` + ${activeAnalysis.parsedSpecs.secondaryColors.join('/')}`
                  : ''}
              </div>
            </div>

            <div className="rounded-xl border border-zinc-100 bg-zinc-50/70 p-3.5">
              <div className="text-[11px] text-zinc-500">版型松紧廓形</div>
              <div className="mt-1 text-xs font-bold text-zinc-900">
                {SILHOUETTE_LABELS[activeAnalysis.parsedSpecs.silhouette] ??
                  activeAnalysis.parsedSpecs.silhouette}
              </div>
            </div>

            <div className="rounded-xl border border-zinc-100 bg-zinc-50/70 p-3.5">
              <div className="text-[11px] text-zinc-500">衣长 / 裤长比例档位</div>
              <div className="mt-1 text-xs font-bold text-zinc-900">
                {LENGTH_CLASS_LABELS[activeAnalysis.parsedSpecs.lengthClass] ??
                  activeAnalysis.parsedSpecs.lengthClass}
              </div>
            </div>

            <div className="rounded-xl border border-zinc-100 bg-zinc-50/70 p-3.5">
              <div className="text-[11px] text-zinc-500">领型 · 袖型 · 腰线</div>
              <div className="mt-1 text-xs font-bold text-zinc-900">
                {[
                  activeAnalysis.parsedSpecs.neckline,
                  activeAnalysis.parsedSpecs.sleeveStyle,
                  activeAnalysis.parsedSpecs.waistline
                    ? WAISTLINE_LABELS[activeAnalysis.parsedSpecs.waistline] ??
                      activeAnalysis.parsedSpecs.waistline
                    : null,
                ]
                  .filter(Boolean)
                  .join(' / ') || '常规基础剪裁'}
              </div>
            </div>
          </div>

          {/* Fabric & Craft Highlights */}
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div className="rounded-xl border border-zinc-200 p-4">
              <div className="text-xs font-bold text-zinc-900">面料成分与质感研判</div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {activeAnalysis.parsedSpecs.fabricComposition.map((fab, idx) => (
                  <span
                    key={`${fab.material}-${idx}`}
                    className="rounded-lg bg-zinc-100 px-2.5 py-1 text-xs font-semibold text-zinc-800"
                  >
                    {fab.material}
                    {fab.percentage !== null ? ` ${fab.percentage}%` : ''}
                  </span>
                ))}
              </div>
              <p className="mt-2.5 text-xs leading-relaxed text-zinc-600">
                {activeAnalysis.parsedSpecs.fabricFeelSummary}
              </p>
            </div>

            <div className="rounded-xl border border-zinc-200 p-4">
              <div className="text-xs font-bold text-zinc-900">工艺特征与视觉避雷线索</div>
              {activeAnalysis.parsedSpecs.craftHighlights.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {activeAnalysis.parsedSpecs.craftHighlights.map(tag => (
                    <span
                      key={tag}
                      className="rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-xs text-zinc-700"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              )}
              {activeAnalysis.parsedSpecs.riskHintsFromVisual.length > 0 ? (
                <ul className="mt-2.5 space-y-1 text-xs text-amber-900">
                  {activeAnalysis.parsedSpecs.riskHintsFromVisual.map(hint => (
                    <li key={hint} className="flex items-start gap-1.5">
                      <span className="mt-0.5 text-orange-600">•</span>
                      <span>{hint}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2.5 text-xs text-zinc-500">款式剪裁规整，未见明显夸张版型雷点</p>
              )}
            </div>
          </div>

          {/* Structured Size Chart Table */}
          {(() => {
            const chartUi = describeSizeChartSource(
              activeAnalysis.parsedSpecs.sizeChartSource,
              activeAnalysis.parsedSpecs.sizeChart.length,
            );
            return (
              <div className="mt-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-bold text-zinc-900">
                    结构化平铺尺码表（单位：{activeAnalysis.parsedSpecs.sizeChartUnit}，围度已归一为整圈周长）
                  </h4>
                </div>

                {chartUi.mockBanner && (
                  <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-950">
                    {chartUi.mockBanner}
                  </div>
                )}

                {activeAnalysis.parsedSpecs.sizeChart.length > 0 ? (
                  <div className="mt-2.5 overflow-x-auto rounded-xl border border-zinc-200">
                    <table className="w-full min-w-[540px] border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-zinc-200 bg-zinc-50 text-zinc-600">
                          <th className="px-3.5 py-2.5 font-semibold">尺码</th>
                          <th className="px-3.5 py-2.5 font-semibold">衣长/裙长</th>
                          <th className="px-3.5 py-2.5 font-semibold">裤长</th>
                          <th className="px-3.5 py-2.5 font-semibold">胸围</th>
                          <th className="px-3.5 py-2.5 font-semibold">腰围</th>
                          <th className="px-3.5 py-2.5 font-semibold">臀围</th>
                          <th className="px-3.5 py-2.5 font-semibold">肩宽</th>
                          <th className="px-3.5 py-2.5 font-semibold">袖长</th>
                          <th className="px-3.5 py-2.5 font-semibold">建议体重(kg)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-100">
                        {activeAnalysis.parsedSpecs.sizeChart.map(row => (
                          <tr key={row.size} className="hover:bg-zinc-50/80">
                            <td className="px-3.5 py-2.5 font-bold text-zinc-900">{row.size}</td>
                            <td className="px-3.5 py-2.5 text-zinc-700">
                              {row.garmentLengthCm ?? '—'}
                            </td>
                            <td className="px-3.5 py-2.5 text-zinc-700">
                              {row.pantsLengthCm ?? '—'}
                            </td>
                            <td className="px-3.5 py-2.5 text-zinc-700">{row.chestCm ?? '—'}</td>
                            <td className="px-3.5 py-2.5 text-zinc-700">{row.waistCm ?? '—'}</td>
                            <td className="px-3.5 py-2.5 text-zinc-700">{row.hipCm ?? '—'}</td>
                            <td className="px-3.5 py-2.5 text-zinc-700">{row.shoulderCm ?? '—'}</td>
                            <td className="px-3.5 py-2.5 text-zinc-700">{row.sleeveCm ?? '—'}</td>
                            <td className="px-3.5 py-2.5 text-zinc-700">
                              {row.recommendedWeightKgRange
                                ? `${row.recommendedWeightKgRange[0]} ~ ${row.recommendedWeightKgRange[1]} kg`
                                : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="mt-2.5 rounded-xl border border-dashed border-zinc-300 bg-zinc-50/60 px-4 py-3.5 text-xs text-zinc-600">
                    {chartUi.emptyNotice}
                  </div>
                )}
              </div>
            );
          })()}

          {showRawJson && (
            <div className="mt-4">
              <pre className="max-h-96 overflow-auto rounded-xl bg-zinc-950 p-4 font-mono text-[11px] leading-relaxed text-zinc-100">
                {JSON.stringify(activeAnalysis.parsedSpecs, null, 2)}
              </pre>
            </div>
          )}
        </section>
      )}

      {/* Recent Account-Isolated Analysis History */}
      {analyses.length > 0 && (
        <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-xs">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-zinc-900">
              最近识衣记录（{analyses.length} 条 · 按账号隔离缓存）
            </h3>
            <span className="text-xs text-zinc-500">相同截图重复提交自动秒回</span>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {analyses.map(item => {
              const isSelected = activeAnalysis?.id === item.id;
              const thumbUrl = historyThumbUrls[item.id];
              return (
                <div
                  key={item.id}
                  className={`flex items-center gap-3 rounded-xl border p-3 transition ${
                    isSelected
                      ? 'border-zinc-900 bg-zinc-50'
                      : 'border-zinc-200 bg-white hover:border-zinc-400'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedAnalysisId(item.id);
                      setLastCacheHitId(null);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    {thumbUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={thumbUrl}
                        alt={item.title}
                        className="h-12 w-12 shrink-0 rounded-lg border border-zinc-200 bg-white object-contain p-0.5"
                      />
                    ) : (
                      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-[11px] font-semibold text-zinc-500">
                        {WARDROBE_CATEGORY_LABELS[item.category] ?? '单品'}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-bold text-zinc-900">{item.title}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500">
                        {item.platformTag && <span>{item.platformTag}</span>}
                        {item.priceCny !== null && <span>¥{item.priceCny}</span>}
                        <span>
                          {
                            describeSizeChartSource(
                              item.parsedSpecs.sizeChartSource,
                              item.parsedSpecs.sizeChart.length,
                            ).historyLabel
                          }
                        </span>
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={deletingId !== null || analyzing}
                    onClick={() => void handleDeleteHistoryItem(item.id)}
                    aria-label={`删除识衣记录 ${item.title}`}
                    className="shrink-0 rounded-lg px-2 py-1 text-[11px] text-zinc-400 hover:bg-red-50 hover:text-red-700 disabled:opacity-40"
                  >
                    {deletingId === item.id ? '...' : '删除'}
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
