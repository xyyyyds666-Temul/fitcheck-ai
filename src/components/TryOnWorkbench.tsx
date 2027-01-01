'use client';

import Link from 'next/link';
import { type ClipboardEvent, type DragEvent, useEffect, useRef, useState } from 'react';
import {
  ACCOUNT_LIFECYCLE_CHANNEL,
  type AccountLifecycleMessage,
  buildTryOnResultKey,
  deleteLocalTryOnResult,
  listLocalTryOnResults,
  reconcileLocalAvatarWithPrivacyMode,
  saveLocalTryOnResult,
} from '@/lib/idb-media';
import { PLATFORM_TAG_OPTIONS } from '@/lib/looks-shared';
import { ApiErrorDiagnosisModal } from '@/components/ApiErrorDiagnosisModal';
import {
  type ErrorDiagnosisItem,
  diagnoseTryOnError,
  getUserByokKeys,
  saveUserByokKey,
} from '@/lib/byok-store';
import {
  compressImageDataUrlForTryOn,
  processLocalAvatarImage,
  processLocalGarmentScreenshot,
} from '@/lib/image-privacy';
import { renderLocalFallbackPreviewDataUrl } from '@/lib/local-tryon-preview';
import { getPresetAvatarById } from '@/lib/preset-avatars';
import type { TryOnProviderKind } from '@/lib/quota';
import {
  type LiveTryOnProviderKind,
  TRYON_PROVIDER_KEY_GUIDES,
  TRYON_SLOT_KEYS,
  TRYON_SLOT_LABELS,
  type TryOnAvatarSource,
  type TryOnSlotKey,
  type TryOnSpeedMode,
  type TryOnTimings,
  computeCompactDataUrlCacheKey,
  computeTryOnSignature,
  formatTryOnModelLabel,
  formatTryOnTimingsTooltip,
  getTryOnProgressStage,
} from '@/lib/tryon-shared';

interface SlotStateItem {
  label: string;
  imageDataUrl: string | null;
  analysisId: string | null;
}

export interface RecentAnalysisOption {
  id: string;
  title: string;
  category: string;
  platformTag: string | null;
  priceCny: number | null;
  recommendedSize: string | null;
  wardrobeScore: number;
}

export interface TryOnWorkbenchProps {
  userId: string;
  initialDailyRemaining: number;
  dailyFreeLimit: number;
  defaultTryOnProvider: TryOnProviderKind;
  defaultPrivacyMode?: TryOnAvatarSource;
  defaultPresetAvatarId?: string;
  recentAnalyses?: RecentAnalysisOption[];
}

interface HistoryGalleryItem {
  key: string;
  signature: string | null;
  imageUrl: string;
  providerLabel: string;
  usedByok: boolean;
  slotSummary: string;
  accessoryTip: string | null;
  updatedAt: string;
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return res.blob();
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('READ_BLOB_FAILED'));
    };
    reader.onerror = () => reject(new Error('READ_BLOB_FAILED'));
    reader.readAsDataURL(blob);
  });
}

const EMPTY_SLOTS: Record<TryOnSlotKey, SlotStateItem | null> = {
  top: null,
  bottom: null,
  outerwear: null,
  accessory: null,
};

export function TryOnWorkbench({
  userId,
  initialDailyRemaining,
  dailyFreeLimit,
  defaultTryOnProvider,
  defaultPrivacyMode = 'L1_PRESET',
  defaultPresetAvatarId = 'female-standard-m',
  recentAnalyses = [],
}: TryOnWorkbenchProps) {
  const [analysesOptions, setAnalysesOptions] =
    useState<RecentAnalysisOption[]>(recentAnalyses);

  useEffect(() => {
    setAnalysesOptions(recentAnalyses);
  }, [recentAnalyses]);

  // Keep linked-analysis dropdown live with same-page GarmentAnalyzerWorkbench add/delete actions.
  useEffect(() => {
    function onAnalysesUpdated(e: Event) {
      const detail = (
        e as CustomEvent<
          | { action: 'upsert'; analysis: RecentAnalysisOption }
          | { action: 'delete'; id: string }
        >
      ).detail;
      if (!detail) return;
      if (detail.action === 'upsert') {
        setAnalysesOptions((prev) =>
          [detail.analysis, ...prev.filter((a) => a.id !== detail.analysis.id)].slice(0, 20),
        );
      } else if (detail.action === 'delete') {
        setAnalysesOptions((prev) => prev.filter((a) => a.id !== detail.id));
        setSlots((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const key of TRYON_SLOT_KEYS) {
            if (next[key]?.analysisId === detail.id) {
              next[key] = { ...next[key]!, analysisId: null };
              changed = true;
            }
          }
          return changed ? next : prev;
        });
        setCurrentResultSlotsSnapshot((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const [k, v] of Object.entries(next)) {
            if (v?.analysisId === detail.id) {
              next[k] = { ...v, analysisId: null };
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      }
    }
    window.addEventListener('fitcheck:analyses-updated', onAnalysesUpdated);
    return () => window.removeEventListener('fitcheck:analyses-updated', onAnalysesUpdated);
  }, []);

  // Always default to L3_FULL_LOCAL exclusive try-on model stored in browser IndexedDB.
  const [avatarSource, setAvatarSource] = useState<TryOnAvatarSource>('L3_FULL_LOCAL');
  const avatarSourceRef = useRef<TryOnAvatarSource>(avatarSource);
  avatarSourceRef.current = avatarSource;
  const [effectivePrivacyTier, setEffectivePrivacyTier] =
    useState<TryOnAvatarSource>('L3_FULL_LOCAL');
  const [presetAvatarId] = useState<string>(defaultPresetAvatarId);
  const [customAvatarDataUrl, setCustomAvatarDataUrl] = useState<string | null>(null);
  const [customAvatarMode, setCustomAvatarMode] = useState<'L2_BLUR_FACE' | 'L3_FULL_LOCAL' | null>(null);
  const [savedDefaultAvatar, setSavedDefaultAvatar] = useState<{
    mode: 'L2_BLUR_FACE' | 'L3_FULL_LOCAL';
    dataUrl: string;
  } | null>(null);
  const [usingDefaultAvatar, setUsingDefaultAvatar] = useState(false);
  const customAvatarModeRef = useRef<'L2_BLUR_FACE' | 'L3_FULL_LOCAL' | null>(null);
  customAvatarModeRef.current = customAvatarMode;
  const userOverrodeAvatarRef = useRef(false);
  const avatarLoadGenerationRef = useRef(0);

  useEffect(() => {
    setEffectivePrivacyTier('L3_FULL_LOCAL');
  }, [defaultPrivacyMode]);

  // Automatically load the saved exclusive try-on model / photo from IndexedDB,
  // and re-load immediately when OnboardingWizardModal emits `fitcheck:avatar-updated`.
  useEffect(() => {
    let cancelled = false;

    const loadSavedAvatar = () => {
      const gen = ++avatarLoadGenerationRef.current;
      void reconcileLocalAvatarWithPrivacyMode(userId, 'L3_FULL_LOCAL')
        .then(async ({ storedAvatar }) => {
          if (cancelled || gen !== avatarLoadGenerationRef.current || !storedAvatar) return;
          const dataUrl = await blobToDataUrl(storedAvatar.blob);
          if (cancelled || gen !== avatarLoadGenerationRef.current) return;
          setSavedDefaultAvatar({ mode: storedAvatar.mode, dataUrl });
          if (!userOverrodeAvatarRef.current) {
            setAvatarSource('L3_FULL_LOCAL');
            setCustomAvatarDataUrl(dataUrl);
            setCustomAvatarMode('L3_FULL_LOCAL');
            setUsingDefaultAvatar(true);
          }
        })
        .catch(() => {
          // Non-fatal: user can still manually upload or paste a temporary avatar.
        });
    };

    userOverrodeAvatarRef.current = false;
    loadSavedAvatar();

    const onAvatarUpdated = () => {
      userOverrodeAvatarRef.current = false;
      loadSavedAvatar();
    };
    window.addEventListener('fitcheck:avatar-updated', onAvatarUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener('fitcheck:avatar-updated', onAvatarUpdated);
    };
  }, [userId]);
  const [slots, setSlots] = useState<Record<TryOnSlotKey, SlotStateItem | null>>(EMPTY_SLOTS);
  const [dailyRemaining, setDailyRemaining] = useState<number>(initialDailyRemaining);
  const [activePasteTarget, setActivePasteTarget] = useState<'avatar' | TryOnSlotKey>('top');
  const abortControllerRef = useRef<AbortController | null>(null);
  const previewSectionRef = useRef<HTMLDivElement | null>(null);
  const tryOnReqSeqRef = useRef(0);
  const activeTryOnSeqRef = useRef<number | null>(null);
  const destroyedRef = useRef(false);
  const compressedTryOnCacheRef = useRef<Map<string, string>>(new Map());
  const compressedCacheEpochRef = useRef(0);

  function clearCompressedTryOnCache() {
    compressedCacheEpochRef.current += 1;
    compressedTryOnCacheRef.current.clear();
  }

  async function getCompressedTryOnDataUrl(
    dataUrl: string,
    requestEpoch: number,
  ): Promise<string> {
    const cache = compressedTryOnCacheRef.current;
    const cacheKey = await computeCompactDataUrlCacheKey(dataUrl);
    if (requestEpoch !== compressedCacheEpochRef.current || destroyedRef.current) {
      return dataUrl;
    }
    const hit = cache.get(cacheKey);
    if (hit) {
      cache.delete(cacheKey);
      cache.set(cacheKey, hit);
      return hit;
    }
    const compressed = await compressImageDataUrlForTryOn(dataUrl);
    if (requestEpoch === compressedCacheEpochRef.current && !destroyedRef.current) {
      if (cache.size >= 30) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey !== undefined) cache.delete(oldestKey);
      }
      cache.set(cacheKey, compressed);
    }
    return compressed;
  }

  function updateDailyRemaining(nextValue: number) {
    setDailyRemaining(nextValue);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('fitcheck:quota-updated', { detail: { remaining: nextValue } }),
      );
    }
  }

  const [speedMode, setSpeedMode] = useState<TryOnSpeedMode>('fast');
  const [isGenerating, setIsGenerating] = useState(false);
  const [generatingElapsedMs, setGeneratingElapsedMs] = useState(0);
  const [placeholderPreviewUrl, setPlaceholderPreviewUrl] = useState<string | null>(null);
  const [bgDoneNotice, setBgDoneNotice] = useState(false);
  const [lastTryOnElapsedMs, setLastTryOnElapsedMs] = useState<number | null>(null);
  const [lastTryOnTimings, setLastTryOnTimings] = useState<TryOnTimings | null>(null);

  // Live 100ms elapsed timer strictly while generating; always cleared on finish/abort/unmount.
  useEffect(() => {
    if (!isGenerating) {
      return;
    }
    const startedAt = Date.now();
    setGeneratingElapsedMs(0);
    const id = window.setInterval(() => {
      setGeneratingElapsedMs(Date.now() - startedAt);
    }, 100);
    return () => {
      window.clearInterval(id);
    };
  }, [isGenerating]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorDiagnosis, setErrorDiagnosis] = useState<ErrorDiagnosisItem | null>(null);
  const [showErrorModal, setShowErrorModal] = useState(false);
  const [byokAutoNotice, setByokAutoNotice] = useState<string | null>(null);
  const [resultImageUrl, setResultImageUrl] = useState<string | null>(null);
  const [currentResultLocalKey, setCurrentResultLocalKey] = useState<string | null>(null);
  const [currentResultSignature, setCurrentResultSignature] = useState<string | null>(null);
  const [currentResultDefaultTitle, setCurrentResultDefaultTitle] = useState<string>('');
  const [currentResultSlotsSnapshot, setCurrentResultSlotsSnapshot] = useState<
    Record<string, { label: string; analysisId: string | null }>
  >({});
  const [resultMeta, setResultMeta] = useState<{
    mode: 'ai' | 'local_fallback';
    providerLabel: string;
    usedByok: boolean;
    cacheHit?: boolean;
    accessoryTip: string | null;
  } | null>(null);

  // Save to PK / Compare board modal state
  const [showSaveModal, setShowSaveModal] = useState(false);
  const [saveTitle, setSaveTitle] = useState('');
  const [savePlatformTag, setSavePlatformTag] = useState<string>('淘宝');
  const [savePriceCny, setSavePriceCny] = useState('');
  const [savePkGroupName, setSavePkGroupName] = useState('');
  const [isSavingLook, setIsSavingLook] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSuccessNotice, setSaveSuccessNotice] = useState<string | null>(null);

  // Client-side memory cache (never touches server disk or quota) for identical outfit re-clicks.
  const localResultCacheRef = useRef<
    Map<
      string,
      {
        resultImageDataUrl: string;
        providerLabel: string;
        usedByok: boolean;
        accessoryTip: string | null;
      }
    >
  >(new Map());
  const [historyItems, setHistoryItems] = useState<HistoryGalleryItem[]>([]);
  // Preview inspection controls: circular loupe magnifier + one-click fullscreen lightbox
  const [loupeEnabled, setLoupeEnabled] = useState(false);
  const [loupeZoom, setLoupeZoom] = useState<2 | 3>(2);
  const [loupeState, setLoupeState] = useState<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);
  const [showLightbox, setShowLightbox] = useState(false);
  const [lightboxZoom, setLightboxZoom] = useState<1 | 2 | 3>(1);

  useEffect(() => {
    if (!showLightbox) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setShowLightbox(false);
        setLightboxZoom(1);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showLightbox]);

  function handlePreviewMouseMove(e: React.MouseEvent<HTMLImageElement>) {
    if (!loupeEnabled) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.min(rect.width, Math.max(0, e.clientX - rect.left));
    const y = Math.min(rect.height, Math.max(0, e.clientY - rect.top));
    setLoupeState({ x, y, width: rect.width, height: rect.height });
  }

  function openLightbox() {
    setLightboxZoom(1);
    setShowLightbox(true);
  }

  // Load past AI try-on results from local browser IndexedDB (zero server storage, strictly per userId).
  // Clear prior account memory/cache first and listen to BroadcastChannel lifecycle events.
  useEffect(() => {
    let cancelled = false;
    destroyedRef.current = false;
    tryOnReqSeqRef.current += 1;
    activeTryOnSeqRef.current = null;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    localResultCacheRef.current.clear();
    clearCompressedTryOnCache();
    userOverrodeAvatarRef.current = false;
    setIsGenerating(false);
    setGeneratingElapsedMs(0);
    setPlaceholderPreviewUrl(null);
    setBgDoneNotice(false);
    setLastTryOnElapsedMs(null);
    setLastTryOnTimings(null);
    setHistoryItems([]);
    setCustomAvatarDataUrl(null);
    setCustomAvatarMode(null);
    setSavedDefaultAvatar(null);
    setUsingDefaultAvatar(false);
    setAvatarSource(defaultPrivacyMode);
    setSlots(EMPTY_SLOTS);
    setResultImageUrl(null);
    setResultMeta(null);

    void (async () => {
      try {
        const records = await listLocalTryOnResults(userId);
        const mapped: HistoryGalleryItem[] = [];
        for (const rec of records.slice(0, 24)) {
          const dataUrl = await blobToDataUrl(rec.blob);
          if (cancelled) return;
          const providerLabel = rec.providerLabel ?? '历史试穿成片';
          const usedByok = Boolean(rec.usedByok);
          const accessoryTip = rec.accessoryTip ?? null;
          if (rec.signature) {
            localResultCacheRef.current.set(rec.signature, {
              resultImageDataUrl: dataUrl,
              providerLabel,
              usedByok,
              accessoryTip,
            });
          }
          mapped.push({
            key: rec.key,
            signature: rec.signature ?? null,
            imageUrl: dataUrl,
            providerLabel,
            usedByok,
            slotSummary: rec.slotSummary ?? '试穿穿搭',
            accessoryTip,
            updatedAt: rec.updatedAt,
          });
        }
        if (!cancelled) {
          setHistoryItems(mapped);
        }
      } catch {
        // Ignore IndexedDB unavailability in restricted browser contexts.
      }
    })();

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(ACCOUNT_LIFECYCLE_CHANNEL);
        channel.onmessage = (event: MessageEvent<AccountLifecycleMessage>) => {
          const msg = event.data;
          if (!msg || msg.userId !== userId) return;
          if (msg.type === 'ACCOUNT_DESTROYING' || msg.type === 'ACCOUNT_DESTROYED') {
            if (msg.type === 'ACCOUNT_DESTROYED') {
              destroyedRef.current = true;
            }
            avatarLoadGenerationRef.current += 1;
            tryOnReqSeqRef.current += 1;
            activeTryOnSeqRef.current = null;
            abortControllerRef.current?.abort();
            abortControllerRef.current = null;
            localResultCacheRef.current.clear();
            clearCompressedTryOnCache();
            setIsGenerating(false);
            setGeneratingElapsedMs(0);
            setPlaceholderPreviewUrl(null);
            setBgDoneNotice(false);
            setLastTryOnElapsedMs(null);
            setLastTryOnTimings(null);
            setHistoryItems([]);
            setCustomAvatarDataUrl(null);
            setCustomAvatarMode(null);
            setSavedDefaultAvatar(null);
            setUsingDefaultAvatar(false);
            setAvatarSource('L1_PRESET');
            setSlots(EMPTY_SLOTS);
            setResultImageUrl(null);
            setResultMeta(null);
          } else if (
            msg.type === 'PRIVACY_TIER_CHANGED' &&
            (msg.privacyMode === 'L1_PRESET' || msg.privacyMode === 'L2_BLUR_FACE')
          ) {
            avatarLoadGenerationRef.current += 1;
            tryOnReqSeqRef.current += 1;
            activeTryOnSeqRef.current = null;
            abortControllerRef.current?.abort();
            abortControllerRef.current = null;
            clearCompressedTryOnCache();
            setIsGenerating(false);
            setGeneratingElapsedMs(0);
            setPlaceholderPreviewUrl(null);
            setBgDoneNotice(false);
            setLastTryOnElapsedMs(null);
            setLastTryOnTimings(null);
            setEffectivePrivacyTier(msg.privacyMode);
            if (msg.privacyMode === 'L1_PRESET') {
              setAvatarSource('L1_PRESET');
              setCustomAvatarDataUrl(null);
              setCustomAvatarMode(null);
              setSavedDefaultAvatar(null);
              setUsingDefaultAvatar(false);
            } else {
              // L2_BLUR_FACE: clamp mode away from L3 and wipe any unmasked L3 photo from memory.
              if (avatarSourceRef.current === 'L3_FULL_LOCAL') {
                setAvatarSource('L2_BLUR_FACE');
              }
              if (customAvatarModeRef.current === 'L3_FULL_LOCAL') {
                setCustomAvatarDataUrl(null);
                setCustomAvatarMode(null);
                setUsingDefaultAvatar(false);
              }
              setSavedDefaultAvatar((prev) => {
                if (prev?.mode === 'L3_FULL_LOCAL') {
                  setUsingDefaultAvatar(false);
                  return null;
                }
                return prev;
              });
            }
          }
        };
      } catch {
        channel = null;
      }
    }

    return () => {
      cancelled = true;
      abortControllerRef.current?.abort();
      channel?.close();
    };
  }, [userId]);

  async function handleDeleteHistoryItem(item: HistoryGalleryItem) {
    setErrorMessage(null);
    try {
      await deleteLocalTryOnResult(userId, item.key);
    } catch {
      setErrorMessage('删除本机历史记录失败，请检查浏览器存储权限后重试。');
      return;
    }
    if (item.signature) {
      localResultCacheRef.current.delete(item.signature);
    }
    setHistoryItems((prev) => prev.filter((x) => x.key !== item.key));
    if (currentResultLocalKey === item.key) {
      setResultImageUrl(null);
      setLastTryOnElapsedMs(null);
      setLastTryOnTimings(null);
      setBgDoneNotice(false);
      setCurrentResultLocalKey(null);
      setCurrentResultSignature(null);
      setCurrentResultDefaultTitle('');
      setCurrentResultSlotsSnapshot({});
      setResultMeta(null);
    }
  }

  function handleSelectHistoryItem(item: HistoryGalleryItem) {
    setResultImageUrl(item.imageUrl);
    setLastTryOnElapsedMs(null);
    setLastTryOnTimings(null);
    setBgDoneNotice(false);
    setCurrentResultLocalKey(item.key);
    setCurrentResultSignature(item.signature);
    setCurrentResultDefaultTitle(item.slotSummary || '历史试穿搭配');
    // Historical IndexedDB entries don't carry full slot analysisIds: clear snapshot to avoid attaching unrelated current slots.
    setCurrentResultSlotsSnapshot({});
    setSaveSuccessNotice(null);
    setResultMeta({
      mode: 'ai',
      providerLabel: item.providerLabel,
      usedByok: item.usedByok,
      cacheHit: true,
      accessoryTip: item.accessoryTip,
    });
  }

  function snapshotActiveSlots(): {
    slotsSummary: Record<string, { label: string; analysisId: string | null }>;
    title: string;
  } {
    const slotsSummary: Record<string, { label: string; analysisId: string | null }> = {};
    const titleParts: string[] = [];
    for (const slot of TRYON_SLOT_KEYS) {
      const item = slots[slot];
      if (!item) continue;
      if (!item.imageDataUrl && !item.analysisId && !item.label.trim()) continue;
      const label = (item.label || TRYON_SLOT_LABELS[slot]).slice(0, 60);
      slotsSummary[slot] = {
        label,
        analysisId: item.analysisId ?? null,
      };
      titleParts.push(label);
    }
    return {
      slotsSummary,
      title: titleParts.join(' + ').slice(0, 60) || '我的试穿搭配',
    };
  }

  function openSaveModal() {
    if (!resultImageUrl) return;
    const linkedIds = Object.values(currentResultSlotsSnapshot)
      .map((s) => s.analysisId)
      .filter((id): id is string => Boolean(id));
    const firstLinked = linkedIds
      .map((id) => analysesOptions.find((a) => a.id === id))
      .find(Boolean);

    setSaveTitle(currentResultDefaultTitle || '我的试穿搭配');
    setSavePlatformTag(firstLinked?.platformTag ?? '淘宝');
    setSavePriceCny(firstLinked?.priceCny !== null && firstLinked?.priceCny !== undefined ? String(firstLinked.priceCny) : '');
    setSavePkGroupName('');
    setSaveError(null);
    setShowSaveModal(true);
  }

  async function handleConfirmSaveLook() {
    if (!resultImageUrl) return;
    const trimmedTitle = saveTitle.trim();
    if (!trimmedTitle) {
      setSaveError('请填写试穿搭配标题');
      return;
    }

    setIsSavingLook(true);
    setSaveError(null);
    setSaveSuccessNotice(null);
    try {
      // Always verify & persist the blob into browser IndexedDB BEFORE writing metadata to server
      // (closes race where background IDB write failed or was still in flight).
      const sigForSave = currentResultSignature ?? `saved-${Date.now()}`;
      const blob = await dataUrlToBlob(resultImageUrl);
      const saved = await saveLocalTryOnResult(userId, {
        signature: sigForSave,
        blob,
        providerLabel: resultMeta?.providerLabel ?? '试穿成片',
        usedByok: Boolean(resultMeta?.usedByok),
        slotSummary: trimmedTitle.slice(0, 60),
        accessoryTip: resultMeta?.accessoryTip ?? null,
      });
      const localImageKey = saved.key;
      setCurrentResultLocalKey(saved.key);
      setCurrentResultSignature(sigForSave);
      setHistoryItems((prev) => [
        {
          key: saved.key,
          signature: sigForSave,
          imageUrl: resultImageUrl,
          providerLabel: saved.providerLabel ?? '试穿成片',
          usedByok: Boolean(saved.usedByok),
          slotSummary: saved.slotSummary ?? trimmedTitle,
          accessoryTip: saved.accessoryTip ?? null,
          updatedAt: saved.updatedAt,
        },
        ...prev.filter((x) => x.key !== saved.key),
      ]);

      const parsedPrice = savePriceCny.trim() ? Number(savePriceCny.trim()) : null;
      const res = await fetch('/api/looks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: trimmedTitle,
          localImageKey,
          slots: currentResultSlotsSnapshot,
          platformTag: savePlatformTag || null,
          priceCny: parsedPrice,
          pkGroupName: savePkGroupName.trim() || null,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string };
      if (!res.ok || !data.ok) {
        setSaveError(data.message ?? '保存到试衣库失败，请稍后重试。');
        return;
      }

      setShowSaveModal(false);
      setSavePlatformTag('淘宝');
      setSavePriceCny('');
      setSavePkGroupName('');
      setSaveSuccessNotice('已保存到 PK / 试衣库！图片仅留在你本机浏览器，元数据和价格已归档。');
    } catch {
      setSaveError('保存失败：本机 IndexedDB 写入受阻或网络异常，请检查浏览器存储权限后重试。');
    } finally {
      setIsSavingLook(false);
    }
  }

  // BYOK modal (only opened when daily free quota is exhausted and no local key is saved)
  const [showQuotaModal, setShowQuotaModal] = useState(false);
  const byokProvider: LiveTryOnProviderKind = 'volcengine';
  const [byokApiKey, setByokApiKey] = useState('');

  const activeSlotEntries = TRYON_SLOT_KEYS.map((slot) => ({
    slot,
    item: slots[slot],
  })).filter(
    (entry): entry is { slot: TryOnSlotKey; item: SlotStateItem } =>
      Boolean(entry.item && (entry.item.imageDataUrl || entry.item.analysisId)),
  );

  async function rasterizePresetAvatarToPngDataUrl(presetId: string): Promise<string> {
    const preset = getPresetAvatarById(presetId);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('LOAD_PRESET_FAILED'));
      img.src = preset.svgUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 768;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('CANVAS_NOT_SUPPORTED');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const scale = Math.min(canvas.width / Math.max(1, img.width), canvas.height / Math.max(1, img.height));
    const dw = img.width * scale;
    const dh = img.height * scale;
    ctx.drawImage(img, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
    return canvas.toDataURL('image/png');
  }

  async function handleAvatarUpload(file: File | undefined) {
    if (!file) return;
    setErrorMessage(null);
    try {
      const processed = await processLocalAvatarImage(file, { mode: 'L3_FULL_LOCAL' });
      const dataUrl = await blobToDataUrl(processed.blob);
      userOverrodeAvatarRef.current = true;
      setAvatarSource('L3_FULL_LOCAL');
      setCustomAvatarDataUrl(dataUrl);
      setCustomAvatarMode('L3_FULL_LOCAL');
      setUsingDefaultAvatar(false);
    } catch {
      setErrorMessage('试衣形象图片读取或压缩失败，请换一张 JPG/PNG/WebP 图片重试。');
    }
  }

  async function handleSlotImageUpload(slot: TryOnSlotKey, file: File | undefined) {
    if (!file) return;
    setErrorMessage(null);
    try {
      const processed = await processLocalGarmentScreenshot(file);
      const rawName = file.name.replace(/\.[^.]+$/, '').trim();
      const isGenericClipboardName = /^(image|pasted-screenshot|blob)$/i.test(rawName);
      const fallbackLabel = isGenericClipboardName ? '' : rawName.slice(0, 24);
      setSlots((prev) => {
        const cur = prev[slot];
        // Preserve a pre-selected analysisId when uploading the first image into an empty slot.
        // Only clear it when replacing an existing garment image so stale associations don't linger.
        const preserveAnalysisId = !cur?.imageDataUrl ? (cur?.analysisId ?? null) : null;
        return {
          ...prev,
          [slot]: {
            label: cur?.label || fallbackLabel,
            imageDataUrl: processed.dataUrl,
            analysisId: preserveAnalysisId,
          },
        };
      });
    } catch {
      setErrorMessage(`${TRYON_SLOT_LABELS[slot]}图片读取失败，请换一张截图重试。`);
    }
  }

  function extractImageFileFromClipboardEvent(e: ClipboardEvent): File | undefined {
    const items = e.clipboardData?.items;
    if (!items) return undefined;
    for (const item of Array.from(items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const blob = item.getAsFile();
        if (blob) return blob;
      }
    }
    return undefined;
  }

  async function readImageFileFromClipboardApi(): Promise<File | undefined> {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.read) {
      throw new Error('CLIPBOARD_UNSUPPORTED');
    }
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const imageType = item.types.find((t) => t.startsWith('image/'));
      if (imageType) {
        const blob = await item.getType(imageType);
        const ext = imageType.split('/')[1] || 'png';
        return new File([blob], `pasted-screenshot.${ext}`, { type: imageType });
      }
    }
    return undefined;
  }

  async function handlePasteButtonClick(target: 'avatar' | TryOnSlotKey) {
    setActivePasteTarget(target);
    setErrorMessage(null);
    try {
      const file = await readImageFileFromClipboardApi();
      if (!file) {
        setErrorMessage('剪贴板里没有检测到图片，请先截图或复制图片后再点「粘贴截图」。');
        return;
      }
      if (target === 'avatar') {
        await handleAvatarUpload(file);
      } else {
        await handleSlotImageUpload(target, file);
      }
    } catch {
      setErrorMessage('浏览器未授权直接读取剪贴板，请点一下对应卡片后直接按 Ctrl+V 粘贴截图。');
    }
  }

  function handlePasteOnTarget(target: 'avatar' | TryOnSlotKey, e: ClipboardEvent) {
    const file = extractImageFileFromClipboardEvent(e);
    if (!file) return;
    e.preventDefault();
    e.stopPropagation();
    setActivePasteTarget(target);
    if (target === 'avatar') {
      void handleAvatarUpload(file);
    } else {
      void handleSlotImageUpload(target, file);
    }
  }

  function handleDropOnTarget(target: 'avatar' | TryOnSlotKey, e: DragEvent) {
    e.preventDefault();
    e.stopPropagation();
    const file = Array.from(e.dataTransfer.files ?? []).find((f) => f.type.startsWith('image/'));
    if (!file) return;
    setActivePasteTarget(target);
    if (target === 'avatar') {
      void handleAvatarUpload(file);
    } else {
      void handleSlotImageUpload(target, file);
    }
  }

  function handleSlotLabelChange(slot: TryOnSlotKey, label: string) {
    setSlots((prev) => {
      const existing = prev[slot];
      if (!existing) {
        return {
          ...prev,
          [slot]: { label, imageDataUrl: null, analysisId: null },
        };
      }
      return {
        ...prev,
        [slot]: { ...existing, label },
      };
    });
  }

  function handleClearSlot(slot: TryOnSlotKey) {
    setSlots((prev) => ({ ...prev, [slot]: null }));
  }

  function buildSlotsPayload() {
    const out: Record<TryOnSlotKey, { label: string; imageDataUrl?: string; analysisId?: string } | null> = {
      top: null,
      bottom: null,
      outerwear: null,
      accessory: null,
    };
    for (const slot of TRYON_SLOT_KEYS) {
      const item = slots[slot];
      if (!item) continue;
      if (!item.imageDataUrl && !item.analysisId) continue;
      out[slot] = {
        label: item.label || TRYON_SLOT_LABELS[slot],
        ...(item.imageDataUrl ? { imageDataUrl: item.imageDataUrl } : {}),
        ...(item.analysisId ? { analysisId: item.analysisId } : {}),
      };
    }
    return out;
  }

  async function submitTryOnRequest(options?: {
    byokApiKey?: string;
    byokProvider?: LiveTryOnProviderKind;
  }) {
    const requestEpoch = compressedCacheEpochRef.current;
    setErrorMessage(null);
    setErrorDiagnosis(null);
    setShowErrorModal(false);
    setByokAutoNotice(null);

    if (activeSlotEntries.length === 0) {
      setErrorMessage('请先至少上传 1 件单品图片到上装 / 下装 / 外套 / 配饰槽位。');
      return;
    }

    if (!customAvatarDataUrl) {
      setErrorMessage('请先在「身材与衣橱记忆」或完成首次引导上传你的个人全身照（仅存本机浏览器）。');
      return;
    }

    const slotsPayload = buildSlotsPayload();
    const requestedSpeedMode = speedMode;
    const signature = await computeTryOnSignature({
      avatarSource,
      presetAvatarId,
      avatarImageDataUrl: customAvatarDataUrl,
      slots: slotsPayload,
      speedMode: requestedSpeedMode,
    });
    if (destroyedRef.current || requestEpoch !== compressedCacheEpochRef.current) {
      return;
    }

    // Repeat generation for the exact same outfit + avatar base: read local cache, zero quota deduction.
    const cached = localResultCacheRef.current.get(signature);
    if (cached) {
      const snap = snapshotActiveSlots();
      setResultImageUrl(cached.resultImageDataUrl);
      setLastTryOnElapsedMs(null);
      setLastTryOnTimings(null);
      setBgDoneNotice(false);
      setCurrentResultLocalKey(buildTryOnResultKey(userId, signature));
      setCurrentResultSignature(signature);
      setCurrentResultDefaultTitle(snap.title);
      setCurrentResultSlotsSnapshot(snap.slotsSummary);
      setSaveSuccessNotice(null);
      setResultMeta({
        mode: 'ai',
        providerLabel: cached.providerLabel,
        usedByok: cached.usedByok,
        cacheHit: true,
        accessoryTip: cached.accessoryTip,
      });
      return;
    }

    // Re-check live quota before auto-using saved personal Key or opening BYOK modal.
    // Safety rule: ONLY auto-charge the user's saved personal Key when `/api/quota` explicitly confirms `dailyFreeTryOnRemaining === 0`.
    let effectiveByokKey = options?.byokApiKey;
    let effectiveByokProvider = options?.byokProvider ?? byokProvider;

    if (dailyRemaining <= 0 && !effectiveByokKey) {
      let confirmedRemaining: number | null = null;
      try {
        const qRes = await fetch('/api/quota', { cache: 'no-store' });
        if (qRes.ok) {
          const qData = (await qRes.json()) as {
            quota?: { dailyFreeTryOnRemaining?: number };
          };
          if (typeof qData?.quota?.dailyFreeTryOnRemaining === 'number') {
            confirmedRemaining = qData.quota.dailyFreeTryOnRemaining;
            updateDailyRemaining(confirmedRemaining);
          }
        }
      } catch {
        confirmedRemaining = null;
      }

      if (confirmedRemaining === null) {
        if (destroyedRef.current || requestEpoch !== compressedCacheEpochRef.current) {
          return;
        }
        setErrorMessage('暂时无法确认今日免费试穿剩余额度，为避免误扣个人 API Key，已暂停本次提交，请稍后重试。');
        return;
      }

      if (destroyedRef.current || requestEpoch !== compressedCacheEpochRef.current) {
        return;
      }

      if (confirmedRemaining <= 0) {
        const savedTryOn = getUserByokKeys(userId).tryon;
        if (savedTryOn) {
          effectiveByokKey = savedTryOn.apiKey;
          effectiveByokProvider = savedTryOn.provider;
          setByokAutoNotice(
            `今日免费 ${dailyFreeLimit} 次已用完，正在自动使用你本机保存的个人火山方舟 API Key（按当前速度/画质档位）计费。`,
          );
        } else {
          setShowQuotaModal(true);
          return;
        }
      }
    }

    const reqSeq = ++tryOnReqSeqRef.current;
    activeTryOnSeqRef.current = reqSeq;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const activeSlotsAtRequest = [...activeSlotEntries];

    setPlaceholderPreviewUrl(null);
    setBgDoneNotice(false);
    setLastTryOnElapsedMs(null);
    setLastTryOnTimings(null);
    setGeneratingElapsedMs(0);
    setIsGenerating(true);

    // Kick off instant local Canvas composition preview (zero network cost, zero quota cost).
    void renderLocalFallbackPreviewDataUrl({
      avatarSource,
      presetAvatarId,
      avatarImageDataUrl: customAvatarDataUrl,
      activeSlots: activeSlotsAtRequest.map(({ slot, item }) => ({
        slot,
        label: item.label || TRYON_SLOT_LABELS[slot],
        imageDataUrl: item.imageDataUrl,
      })),
      variant: 'generating_placeholder',
    })
      .then((previewUrl) => {
        if (
          destroyedRef.current ||
          controller.signal.aborted ||
          requestEpoch !== compressedCacheEpochRef.current ||
          activeTryOnSeqRef.current !== reqSeq ||
          reqSeq !== tryOnReqSeqRef.current
        ) {
          return;
        }
        setPlaceholderPreviewUrl(previewUrl);
      })
      .catch(() => {
        // Non-fatal: continue with progress overlay.
      });

    try {
      // Try-on input slimming: compress avatar + active slot images concurrently; never mutate state or IndexedDB originals.
      const avatarCompressTask: Promise<string | null> =
        avatarSource === 'L1_PRESET'
          ? defaultTryOnProvider !== 'mock' || effectiveByokKey
            ? rasterizePresetAvatarToPngDataUrl(presetAvatarId).then((r) => {
                if (destroyedRef.current || requestEpoch !== compressedCacheEpochRef.current) {
                  return null;
                }
                return getCompressedTryOnDataUrl(r, requestEpoch);
              })
            : Promise.resolve(null)
          : getCompressedTryOnDataUrl(customAvatarDataUrl, requestEpoch);

      const [compressedAvatar, ...compressedSlotImages] = await Promise.all([
        avatarCompressTask,
        ...TRYON_SLOT_KEYS.map((slot) => {
          const entry = slotsPayload[slot];
          return entry?.imageDataUrl
            ? getCompressedTryOnDataUrl(entry.imageDataUrl, requestEpoch)
            : Promise.resolve(null);
        }),
      ]);
      if (
        destroyedRef.current ||
        controller.signal.aborted ||
        requestEpoch !== compressedCacheEpochRef.current ||
        reqSeq !== tryOnReqSeqRef.current
      ) {
        return;
      }

      const compressedSlotsPayload: Record<
        TryOnSlotKey,
        { label: string; imageDataUrl?: string; analysisId?: string } | null
      > = {
        top: null,
        bottom: null,
        outerwear: null,
        accessory: null,
      };
      TRYON_SLOT_KEYS.forEach((slot, idx) => {
        const entry = slotsPayload[slot];
        if (!entry) return;
        const compressedImg = compressedSlotImages[idx];
        compressedSlotsPayload[slot] = {
          ...entry,
          ...(entry.imageDataUrl && compressedImg ? { imageDataUrl: compressedImg } : {}),
        };
      });

      if (destroyedRef.current || controller.signal.aborted || reqSeq !== tryOnReqSeqRef.current) {
        return;
      }

      const body: Record<string, unknown> = {
        avatarSource,
        slots: compressedSlotsPayload,
        speedMode: requestedSpeedMode,
      };
      if (avatarSource === 'L1_PRESET') {
        body.presetAvatarId = presetAvatarId;
        if (compressedAvatar) {
          body.avatarImageDataUrl = compressedAvatar;
        }
      } else {
        body.avatarImageDataUrl = compressedAvatar;
      }
      if (effectiveByokKey) {
        body.byokApiKey = effectiveByokKey;
        body.byokProvider = effectiveByokProvider;
      }

      const res = await fetch('/api/tryon', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
        resultImageDataUrl?: string;
        provider?: TryOnProviderKind;
        model?: string;
        usedByok?: boolean;
        elapsedMs?: number;
        timings?: TryOnTimings;
        freeTryOnCreditsRemaining?: number;
        accessoryTip?: string | null;
      };

      if (destroyedRef.current || controller.signal.aborted || reqSeq !== tryOnReqSeqRef.current) {
        return;
      }

      if (res.status === 402 || data.error === 'DAILY_FREE_TRYON_CREDITS_EXHAUSTED') {
        setPlaceholderPreviewUrl(null);
        updateDailyRemaining(0);
        // If local dailyRemaining was stale (e.g. consumed on another tab), auto-retry once with saved personal key.
        if (!effectiveByokKey) {
          const savedTryOn = getUserByokKeys(userId).tryon;
          if (savedTryOn) {
            setIsGenerating(false);
            setByokAutoNotice(
              `今日免费 ${dailyFreeLimit} 次已用完，正在自动切换使用你本机保存的个人火山方舟 API Key（按当前速度/画质档位）计费。`,
            );
            void submitTryOnRequest({
              byokApiKey: savedTryOn.apiKey,
              byokProvider: savedTryOn.provider,
            });
            return;
          }
        }
        setShowQuotaModal(true);
        setErrorMessage(data.message ?? '今日免费试穿额度已用完。');
        setErrorDiagnosis(diagnoseTryOnError(data.error, res.status, data.message));
        return;
      }

      if (!res.ok || !data.ok || !data.resultImageDataUrl) {
        setPlaceholderPreviewUrl(null);
        const msg = data.message ?? '试穿生成失败，请稍后重试。';
        setErrorMessage(msg);
        setErrorDiagnosis(diagnoseTryOnError(data.error, res.status, data.message));
        setShowErrorModal(true);
        // Refresh live quota so conservative timeout deductions reflect immediately in UI.
        void fetch('/api/quota', { cache: 'no-store' })
          .then((qRes) => (qRes.ok ? qRes.json() : null))
          .then((qData: { quota?: { dailyFreeTryOnRemaining?: number } } | null) => {
            if (typeof qData?.quota?.dailyFreeTryOnRemaining === 'number') {
              updateDailyRemaining(qData.quota.dailyFreeTryOnRemaining);
            }
          })
          .catch(() => {});
        return;
      }

      // IMPORTANT anti-drift guarantee: NEVER overwrite avatar base state with resultImageDataUrl!
      const providerLabel = formatTryOnModelLabel(data.provider, data.model);
      const usedByok = Boolean(data.usedByok);
      const accessoryTip = data.accessoryTip ?? null;

      // Save AI try-on result into client-side cache + IndexedDB history gallery (zero server storage).
      const cache = localResultCacheRef.current;
      cache.set(signature, {
        resultImageDataUrl: data.resultImageDataUrl,
        providerLabel,
        usedByok,
        accessoryTip,
      });
      if (cache.size > 20) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey) cache.delete(oldestKey);
      }

      const slotSummary = activeSlotEntries
        .map(({ slot, item }) => item.label || TRYON_SLOT_LABELS[slot])
        .join(' · ')
        .slice(0, 60);

      void (async () => {
        try {
          const blob = await dataUrlToBlob(data.resultImageDataUrl!);
          const saved = await saveLocalTryOnResult(userId, {
            signature,
            blob,
            providerLabel,
            usedByok,
            slotSummary,
            accessoryTip,
          });
          setHistoryItems((prev) => [
            {
              key: saved.key,
              signature,
              imageUrl: data.resultImageDataUrl!,
              providerLabel,
              usedByok,
              slotSummary: saved.slotSummary ?? slotSummary,
              accessoryTip,
              updatedAt: saved.updatedAt,
            },
            ...prev.filter((x) => x.key !== saved.key),
          ]);
        } catch {
          // Keep in-memory result visible even if IndexedDB quota is full or blocked.
        }
      })();

      const snap = snapshotActiveSlots();
      setPlaceholderPreviewUrl(null);
      setResultImageUrl(data.resultImageDataUrl);
      setLastTryOnElapsedMs(typeof data.elapsedMs === 'number' ? data.elapsedMs : null);
      setLastTryOnTimings(data.timings ?? null);
      setCurrentResultLocalKey(buildTryOnResultKey(userId, signature));
      setCurrentResultSignature(signature);
      setCurrentResultDefaultTitle(snap.title);
      setCurrentResultSlotsSnapshot(snap.slotsSummary);
      setSaveSuccessNotice(null);
      if (typeof data.freeTryOnCreditsRemaining === 'number') {
        updateDailyRemaining(data.freeTryOnCreditsRemaining);
      }
      setResultMeta({
        mode: 'ai',
        providerLabel,
        usedByok,
        cacheHit: false,
        accessoryTip,
      });
      setBgDoneNotice(true);
      setShowQuotaModal(false);
      setByokApiKey('');
    } catch (err) {
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        controller.signal.aborted
      ) {
        return;
      }
      if (reqSeq === tryOnReqSeqRef.current) {
        setPlaceholderPreviewUrl(null);
        setLastTryOnElapsedMs(null);
        setLastTryOnTimings(null);
        setErrorMessage('网络请求异常，请稍后重试。');
      }
    } finally {
      if (activeTryOnSeqRef.current === reqSeq) {
        activeTryOnSeqRef.current = null;
      }
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (reqSeq === tryOnReqSeqRef.current) {
        setPlaceholderPreviewUrl(null);
        setIsGenerating(false);
      }
    }
  }

  const currentGuide = TRYON_PROVIDER_KEY_GUIDES[byokProvider];

  return (
    <section
      tabIndex={-1}
      onPaste={(e) => handlePasteOnTarget(activePasteTarget, e)}
      className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-xs outline-none sm:p-8"
    >
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-zinc-100 pb-5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xl font-bold text-zinc-900">槽位叠穿试衣台（防人脸漂移）</h2>
            <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 text-[11px] font-semibold text-zinc-700">
              默认通道：{defaultTryOnProvider}
            </span>
          </div>
          <p className="text-xs text-zinc-500">
            每次合成始终从<strong>原始人物底座 + 当前激活槽位单品</strong>一次性出图，绝不拿上一轮成片二次叠加。
          </p>
        </div>

        <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2 text-xs">
          <span className="font-semibold text-amber-950">
            今日免费试穿剩余：
            <strong className="mx-1 text-base text-orange-700">{dailyRemaining}</strong>/ {dailyFreeLimit} 次
          </span>
          <div className="text-[11px] text-amber-800">北京时间 00:00 自动重置</div>
        </div>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-12">
        {/* Left: Avatar base + 4 slots */}
        <div className="space-y-5 lg:col-span-7">
          <div
            onClick={() => setActivePasteTarget('avatar')}
            onFocusCapture={() => setActivePasteTarget('avatar')}
            onPaste={(e) => handlePasteOnTarget('avatar', e)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => handleDropOnTarget('avatar', e)}
            className={`rounded-xl border p-4 transition ${
              activePasteTarget === 'avatar'
                ? 'border-orange-400 bg-orange-50/20 ring-1 ring-orange-200'
                : 'border-zinc-200 bg-zinc-50/60'
            }`}
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold text-zinc-900">1. 专属试衣形象（仅存本机浏览器）</span>
                {activePasteTarget === 'avatar' ? (
                  <span className="rounded-full bg-orange-100 px-2 py-0.5 text-[10px] font-semibold text-orange-800">
                    Ctrl+V 粘贴目标
                  </span>
                ) : null}
              </div>
              <a
                href="/profile"
                className="text-[11px] font-medium text-orange-700 hover:underline"
              >
                去身材与衣橱记忆更换默认形象 →
              </a>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {customAvatarDataUrl ? (
                <img
                  src={customAvatarDataUrl}
                  alt="原始人物底座预览"
                  className="h-20 w-16 rounded-lg border border-zinc-200 bg-white object-cover"
                />
              ) : (
                <div className="flex h-20 w-16 items-center justify-center rounded-lg border border-dashed border-zinc-300 bg-white text-[10px] text-zinc-400">
                  待上传
                </div>
              )}
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-block cursor-pointer rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-50">
                    临时换人 / 上传全身照
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        setAvatarSource('L3_FULL_LOCAL');
                        void handleAvatarUpload(e.target.files?.[0]);
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setAvatarSource('L3_FULL_LOCAL');
                      void handlePasteButtonClick('avatar');
                    }}
                    className="rounded-lg border border-orange-300 bg-orange-50 px-3 py-1.5 text-xs font-medium text-orange-800 hover:bg-orange-100"
                  >
                    粘贴截图
                  </button>
                  {savedDefaultAvatar && !usingDefaultAvatar ? (
                    <button
                      type="button"
                      onClick={() => {
                        userOverrodeAvatarRef.current = false;
                        setAvatarSource(savedDefaultAvatar.mode);
                        setCustomAvatarDataUrl(savedDefaultAvatar.dataUrl);
                        setCustomAvatarMode(savedDefaultAvatar.mode);
                        setUsingDefaultAvatar(true);
                      }}
                      className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100"
                    >
                      恢复默认形象
                    </button>
                  ) : null}
                </div>
                <p className="text-[11px] text-zinc-500">
                  {usingDefaultAvatar
                    ? '已自动载入「身材与衣橱记忆」中保存的专属试衣形象；如需临时换人试穿，直接重选图片即可（不会覆盖默认形象）。'
                    : '支持选图、拖拽或 Ctrl+V 粘贴；照片仅在浏览器本机 IndexedDB 与当次推理内存中转发，服务端零落盘。'}
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-bold text-zinc-900">2. 穿搭槽位（可单件试穿或多件叠穿）</div>
              <span className="text-[11px] text-zinc-500">点选任意卡片后直接 Ctrl+V 粘贴截图，或点「粘贴截图」/ 拖拽</span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {TRYON_SLOT_KEYS.map((slot) => {
                const item = slots[slot];
                const isPasteTarget = activePasteTarget === slot;
                return (
                  <div
                    key={slot}
                    onClick={() => setActivePasteTarget(slot)}
                    onFocusCapture={() => setActivePasteTarget(slot)}
                    onPaste={(e) => handlePasteOnTarget(slot, e)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => handleDropOnTarget(slot, e)}
                    className={`rounded-xl border p-3 transition ${
                      isPasteTarget
                        ? 'border-orange-400 bg-orange-50/40 ring-1 ring-orange-200'
                        : item
                          ? 'border-orange-300 bg-orange-50/20'
                          : 'border-zinc-200 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-bold text-zinc-800">{TRYON_SLOT_LABELS[slot]}</span>
                        {isPasteTarget ? (
                          <span className="rounded-full bg-orange-100 px-1.5 py-0.5 text-[10px] font-semibold text-orange-800">
                            Ctrl+V
                          </span>
                        ) : null}
                      </div>
                      {item ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleClearSlot(slot);
                          }}
                          className="text-[11px] text-zinc-500 hover:text-red-600"
                        >
                          移除
                        </button>
                      ) : null}
                    </div>

                    <div className="mt-2 flex items-center gap-2.5">
                      {item?.imageDataUrl ? (
                        <img
                          src={item.imageDataUrl}
                          alt={item.label}
                          className="h-14 w-12 rounded-md border border-zinc-200 bg-white object-cover"
                        />
                      ) : (
                        <div className="flex h-14 w-12 items-center justify-center rounded-md border border-dashed border-zinc-300 bg-zinc-50 text-[10px] text-zinc-400">
                          空
                        </div>
                      )}
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <input
                          type="text"
                          value={item?.label ?? ''}
                          onChange={(e) => handleSlotLabelChange(slot, e.target.value)}
                          placeholder={`备注名称（可选）`}
                          className="w-full rounded-md border border-zinc-200 bg-white px-2 py-1 text-[11px] text-zinc-800"
                        />
                        {analysesOptions.length > 0 ? (
                          <select
                            value={item?.analysisId ?? ''}
                            onChange={(e) => {
                              const nextId = e.target.value || null;
                              const matched = nextId
                                ? analysesOptions.find((a) => a.id === nextId)
                                : null;
                              setSlots((prev) => {
                                const cur = prev[slot];
                                if (!cur && !nextId) return prev;
                                return {
                                  ...prev,
                                  [slot]: {
                                    label:
                                      cur?.label ||
                                      matched?.title ||
                                      TRYON_SLOT_LABELS[slot],
                                    imageDataUrl: cur?.imageDataUrl ?? null,
                                    analysisId: nextId,
                                  },
                                };
                              });
                            }}
                            onClick={(e) => e.stopPropagation()}
                            className="w-full rounded-md border border-zinc-200 bg-white px-1.5 py-1 text-[10px] text-zinc-700"
                          >
                            <option value="">关联体检记录（选填，用于 PK 与记忆）</option>
                            {analysesOptions.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.title}
                                {a.recommendedSize ? ` · ${a.recommendedSize}` : ''}
                                {` · ${a.wardrobeScore}分`}
                              </option>
                            ))}
                          </select>
                        ) : null}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <label className="inline-block cursor-pointer rounded-md border border-zinc-300 bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50">
                            上传单品图
                            <input
                              type="file"
                              accept="image/jpeg,image/png,image/webp"
                              className="hidden"
                              onChange={(e) => void handleSlotImageUpload(slot, e.target.files?.[0])}
                            />
                          </label>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handlePasteButtonClick(slot);
                            }}
                            className="rounded-md border border-orange-300 bg-orange-50 px-2 py-0.5 text-[11px] font-medium text-orange-800 hover:bg-orange-100"
                          >
                            粘贴截图
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {byokAutoNotice ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
              {byokAutoNotice}
              <Link href="/keys" className="ml-2 font-semibold underline">
                管理 / 删除个人 Key →
              </Link>
            </div>
          ) : null}

          {errorMessage ? (
            <div className="space-y-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
              <div className="font-semibold">{errorMessage}</div>
              {errorDiagnosis ? (
                <div className="rounded-lg bg-white/80 px-2.5 py-1.5 text-[11px] text-zinc-700">
                  <div>
                    <strong>排查原因（{errorDiagnosis.code}）：</strong>
                    {errorDiagnosis.reason}
                  </div>
                  <div className="mt-0.5 text-zinc-600">
                    <strong>解决建议：</strong>
                    {errorDiagnosis.fix}{' '}
                    <Link
                      href="/keys"
                      className="font-semibold text-orange-700 underline"
                    >
                      查看配置流程图与充值指引 →
                    </Link>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <div
              role="radiogroup"
              aria-label="试穿速度与画质模式"
              className="inline-flex shrink-0 items-center rounded-xl border border-zinc-200 bg-zinc-100/90 p-0.5 text-xs"
            >
              <button
                type="button"
                role="radio"
                aria-checked={speedMode === 'fast'}
                disabled={isGenerating}
                title="优先极速模型"
                onClick={() => setSpeedMode('fast')}
                className={`rounded-lg px-3 py-1.5 font-semibold transition disabled:cursor-not-allowed disabled:opacity-60 ${
                  speedMode === 'fast'
                    ? 'bg-white text-zinc-900 shadow-xs'
                    : 'text-zinc-500 hover:text-zinc-800'
                }`}
              >
                极速试穿
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={speedMode === 'quality'}
                disabled={isGenerating}
                title="旗舰 Pro 画质"
                onClick={() => setSpeedMode('quality')}
                className={`rounded-lg px-3 py-1.5 font-semibold transition disabled:cursor-not-allowed disabled:opacity-60 ${
                  speedMode === 'quality'
                    ? 'bg-white text-zinc-900 shadow-xs'
                    : 'text-zinc-500 hover:text-zinc-800'
                }`}
              >
                高清精修
              </button>
            </div>
            <button
              type="button"
              disabled={isGenerating}
              onClick={() => void submitTryOnRequest()}
              className="rounded-xl bg-zinc-900 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-zinc-800 disabled:opacity-50"
            >
              {isGenerating
                ? `渲染中 ${(generatingElapsedMs / 1000).toFixed(1)}s...`
                : '生成试穿效果'}
            </button>
            <Link
              href="/keys"
              className="rounded-xl border border-zinc-300 bg-white px-4 py-2.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50"
            >
              个人 API 密钥管理
            </Link>
          </div>
        </div>

        {/* Right: Preview */}
        <div
          ref={previewSectionRef}
          className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-zinc-50/70 p-4 lg:col-span-5"
        >
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-zinc-800">试穿成片预览区</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {isGenerating ? (
                  <span className="flex items-center gap-1.5 rounded-full bg-zinc-900 px-2.5 py-0.5 tabular-nums font-semibold text-white">
                    <span
                      className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400"
                      aria-hidden="true"
                    />
                    试穿渲染中 · {(generatingElapsedMs / 1000).toFixed(1)}s
                  </span>
                ) : lastTryOnElapsedMs !== null && !resultMeta?.cacheHit ? (
                  <span
                    title={lastTryOnTimings ? formatTryOnTimingsTooltip(lastTryOnTimings) : undefined}
                    className={`rounded-full bg-zinc-200/80 px-2 py-0.5 tabular-nums font-medium text-zinc-700 ${
                      lastTryOnTimings ? 'cursor-help' : ''
                    }`}
                  >
                    本次耗时 {(lastTryOnElapsedMs / 1000).toFixed(1)}s
                  </span>
                ) : null}
                {resultMeta && !isGenerating ? (
                  <span
                    className={`rounded-full px-2 py-0.5 font-semibold ${
                      resultMeta.cacheHit
                        ? 'bg-sky-100 text-sky-900'
                        : resultMeta.mode === 'local_fallback'
                          ? 'bg-amber-100 text-amber-900'
                          : 'bg-emerald-100 text-emerald-800'
                    }`}
                  >
                    {resultMeta.cacheHit
                      ? '已命中本地缓存（未扣额度）'
                      : resultMeta.usedByok
                        ? '个人 Key 试穿'
                        : resultMeta.providerLabel}
                  </span>
                ) : null}
              </div>
            </div>

            {isGenerating ? (
              (() => {
                const stage = getTryOnProgressStage(generatingElapsedMs);
                const bgUrl = placeholderPreviewUrl ?? resultImageUrl;
                return (
                  <div className="relative flex h-72 items-center justify-center overflow-hidden rounded-xl border border-zinc-200 bg-white p-2 sm:h-[420px]">
                    {bgUrl ? (
                      <img
                        src={bgUrl}
                        alt="AI 渲染中 · 本地构图预览"
                        className="max-h-full w-auto max-w-full rounded-lg object-contain opacity-80 transition-opacity duration-300"
                      />
                    ) : null}
                    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center bg-white/40 px-4 backdrop-blur-[1.5px]">
                      <div className="w-full max-w-[260px] space-y-2.5 rounded-2xl border border-white/80 bg-white/92 p-3.5 shadow-lg">
                        <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-zinc-900">
                          <span className="flex items-center gap-1.5">
                            <span
                              className="h-2 w-2 animate-pulse rounded-full bg-orange-500"
                              aria-hidden="true"
                            />
                            AI 渲染中 · 本地构图预览
                          </span>
                          <span className="tabular-nums text-zinc-500">
                            {(generatingElapsedMs / 1000).toFixed(1)}s
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-200">
                          <div
                            className="h-full rounded-full bg-orange-500 transition-all duration-150"
                            style={{ width: `${stage.percent}%` }}
                          />
                        </div>
                        <div className="text-[11px] font-medium text-zinc-600">{stage.label}</div>
                      </div>
                    </div>
                  </div>
                );
              })()
            ) : resultImageUrl ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setLoupeEnabled((prev) => !prev);
                        setLoupeState(null);
                      }}
                      className={`rounded-lg border px-2.5 py-1 font-medium transition ${
                        loupeEnabled
                          ? 'border-zinc-900 bg-zinc-900 text-white'
                          : 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50'
                      }`}
                    >
                      {loupeEnabled ? '关闭放大镜' : '放大镜模式'}
                    </button>
                    {loupeEnabled ? (
                      <div className="flex items-center rounded-lg border border-zinc-200 bg-white p-0.5">
                        {([2, 3] as const).map((z) => (
                          <button
                            key={z}
                            type="button"
                            onClick={() => setLoupeZoom(z)}
                            className={`rounded-md px-2 py-0.5 text-[10px] font-semibold ${
                              loupeZoom === z ? 'bg-orange-500 text-white' : 'text-zinc-600'
                            }`}
                          >
                            {z}x
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={openLightbox}
                      className="rounded-lg border border-zinc-300 bg-white px-2.5 py-1 font-medium text-zinc-700 hover:bg-zinc-50"
                    >
                      一键放大查看
                    </button>
                    <button
                      type="button"
                      onClick={openSaveModal}
                      className="rounded-lg bg-orange-600 px-2.5 py-1 font-semibold text-white hover:bg-orange-700"
                    >
                      保存到 PK 对比
                    </button>
                  </div>
                </div>

                <div className="flex justify-center overflow-visible rounded-xl border border-zinc-200 bg-white p-1">
                  <div
                    className="relative inline-block max-w-full"
                    onMouseLeave={() => setLoupeState(null)}
                  >
                    <img
                      src={resultImageUrl}
                      alt="试穿结果预览"
                      onClick={openLightbox}
                      onMouseMove={handlePreviewMouseMove}
                      className={`block max-h-[420px] w-auto max-w-full select-none object-contain ${
                        loupeEnabled ? 'cursor-crosshair' : 'cursor-zoom-in'
                      }`}
                    />
                    {loupeEnabled && loupeState
                      ? (() => {
                          const panelSize = 380;
                          const lensW = Math.min(loupeState.width, panelSize / loupeZoom);
                          const lensH = Math.min(loupeState.height, panelSize / loupeZoom);
                          const lensX = Math.min(
                            Math.max(0, loupeState.x - lensW / 2),
                            Math.max(0, loupeState.width - lensW),
                          );
                          const lensY = Math.min(
                            Math.max(0, loupeState.y - lensH / 2),
                            Math.max(0, loupeState.height - lensH),
                          );
                          return (
                            <>
                              {/* Taobao-style translucent selection lens on the original image */}
                              <div
                                aria-hidden="true"
                                className="pointer-events-none absolute border border-white/90 bg-white/30 shadow-sm"
                                style={{
                                  left: `${lensX}px`,
                                  top: `${lensY}px`,
                                  width: `${lensW}px`,
                                  height: `${lensH}px`,
                                }}
                              />
                              {/* Side-by-side crisp zoomed preview panel (floats left of right-column preview) */}
                              <div
                                aria-hidden="true"
                                className="pointer-events-none fixed left-4 top-20 z-40 hidden overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl md:block lg:absolute lg:left-auto lg:right-full lg:top-0 lg:mr-4"
                                style={{
                                  width: `${panelSize}px`,
                                  height: `${panelSize}px`,
                                  backgroundImage: `url("${resultImageUrl}")`,
                                  backgroundRepeat: 'no-repeat',
                                  backgroundSize: `${loupeState.width * loupeZoom}px ${loupeState.height * loupeZoom}px`,
                                  backgroundPosition: `${-lensX * loupeZoom}px ${-lensY * loupeZoom}px`,
                                }}
                              />
                            </>
                          );
                        })()
                      : null}
                  </div>
                </div>
                <p className="text-center text-[10px] text-zinc-400">
                  {loupeEnabled
                    ? '淘宝同款侧边放大镜已开启：移动半透明取景框，左侧大窗口实时高清放大细节'
                    : '点击图片可一键全屏放大，或开启「放大镜模式」体验淘宝同款侧边放大'}
                </p>
              </div>
            ) : (
              <div className="flex h-72 flex-col items-center justify-center rounded-xl border border-dashed border-zinc-300 bg-white p-6 text-center text-xs text-zinc-400">
                <p className="font-medium text-zinc-600">暂未生成试穿图</p>
                <p className="mt-1">上传单品并点击「生成试穿效果」即可在此预览。</p>
              </div>
            )}

            {resultMeta?.accessoryTip ? (
              <div className="rounded-lg border border-purple-200 bg-purple-50 px-3 py-2 text-[11px] text-purple-900">
                配饰提示：{resultMeta.accessoryTip}
              </div>
            ) : null}

            {saveSuccessNotice ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-900">
                <span>{saveSuccessNotice}</span>
                <Link href="/compare" className="font-semibold text-emerald-800 underline">
                  去跨平台 PK 对比板 →
                </Link>
              </div>
            ) : null}
          </div>

          <p className="mt-4 text-[11px] text-zinc-500">
            隐私红线：试穿成片仅保存在你当前浏览器本机 IndexedDB，服务端零落盘；刷新页面后仍可在下方历史记录中查看并复用缓存。
          </p>
        </div>
      </div>

      {/* Local History Gallery (IndexedDB, zero server storage) */}
      <div className="mt-8 border-t border-zinc-100 pt-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-zinc-900">本机历史试穿记录（仅存当前浏览器）</h3>
            <p className="text-[11px] text-zinc-500">
              点击任意历史成片可放大到预览区；再次提交相同搭配会直接命中此缓存，不再扣减额度。
            </p>
          </div>
          <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 text-[11px] font-medium text-zinc-600">
            共 {historyItems.length} 张
          </span>
        </div>

        {historyItems.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-200 bg-zinc-50/50 px-4 py-6 text-center text-xs text-zinc-400">
            暂无本机历史试穿成片，生成一次 AI 试穿后会自动归档到这里。
          </div>
        ) : (
          <div className="grid gap-3 grid-cols-2 sm:grid-cols-3 lg:grid-cols-4">
            {historyItems.map((item) => (
              <div
                key={item.key}
                className="group overflow-hidden rounded-xl border border-zinc-200 bg-white transition hover:border-orange-300"
              >
                <button
                  type="button"
                  onClick={() => handleSelectHistoryItem(item)}
                  className="block w-full bg-zinc-50 text-left"
                >
                  <img
                    src={item.imageUrl}
                    alt={item.slotSummary}
                    className="h-44 w-full object-contain p-1.5"
                  />
                </button>
                <div className="space-y-1 border-t border-zinc-100 p-2.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate text-[10px] font-semibold text-zinc-700">
                      {item.usedByok ? '个人 Key' : item.providerLabel}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleDeleteHistoryItem(item)}
                      className="shrink-0 text-[10px] text-zinc-400 hover:text-red-600"
                    >
                      删除
                    </button>
                  </div>
                  <div className="truncate text-[11px] text-zinc-600">{item.slotSummary}</div>
                  <div className="text-[10px] text-zinc-400">
                    {new Date(item.updatedAt).toLocaleString('zh-CN', {
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Fullscreen Lightbox Modal (One-click enlarge) */}
      {showLightbox && resultImageUrl ? (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-black/85 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="试穿成片放大查看"
          onClick={() => {
            setShowLightbox(false);
            setLightboxZoom(1);
          }}
        >
          <div
            className="mx-auto mb-3 flex w-full max-w-5xl items-center justify-between gap-3 rounded-xl bg-white/10 px-4 py-2 text-xs text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2">
              <span className="font-semibold">试穿成片高清放大</span>
              <div className="flex items-center gap-1 rounded-lg bg-black/30 p-0.5">
                {([1, 2, 3] as const).map((z) => (
                  <button
                    key={z}
                    type="button"
                    onClick={() => setLightboxZoom(z)}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                      lightboxZoom === z ? 'bg-white text-zinc-900' : 'text-white/80 hover:text-white'
                    }`}
                  >
                    {z}x
                  </button>
                ))}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowLightbox(false);
                setLightboxZoom(1);
              }}
              className="rounded-lg bg-white/20 px-3 py-1 font-semibold text-white hover:bg-white/30"
            >
              关闭 (Esc)
            </button>
          </div>

          <div
            className="flex flex-1 items-center justify-center overflow-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={resultImageUrl}
              alt="试穿成片放大预览"
              onClick={() => setLightboxZoom((z) => (z === 1 ? 2 : z === 2 ? 3 : 1))}
              className={`rounded-lg bg-white object-contain shadow-2xl transition-transform duration-150 ${
                lightboxZoom === 1 ? 'max-h-[82vh] max-w-[92vw] cursor-zoom-in' : 'cursor-zoom-out'
              }`}
              style={
                lightboxZoom === 1
                  ? undefined
                  : {
                      maxHeight: `${82 * lightboxZoom}vh`,
                      maxWidth: 'none',
                      height: `${82 * lightboxZoom}vh`,
                      width: 'auto',
                    }
              }
            />
          </div>
        </div>
      ) : null}

      {/* BYOK Dual-Choice Modal (ONLY shown when daily free quota is exhausted) */}
      {showQuotaModal ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="tryon-byok-modal-title"
        >
          <div className="w-full max-w-lg space-y-4 rounded-2xl bg-white p-6 shadow-xl">
            <div className="space-y-1">
              <h3 id="tryon-byok-modal-title" className="text-lg font-bold text-zinc-900">
                今日 {dailyFreeLimit} 次免费试穿已用完
              </h3>
              <p className="text-xs text-zinc-600">
                每天北京时间 00:00 自动恢复免费额度。你现在可以选择：
              </p>
            </div>

            {errorMessage ? (
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
              >
                {errorMessage}
              </div>
            ) : null}

            {/* Option 1: BYOK */}
            <div className="space-y-3 rounded-xl border border-zinc-200 bg-zinc-50 p-4">
              <div className="text-xs font-bold text-zinc-900">
                填入火山方舟试穿 API Key（按当前速度/画质档位计费）
              </div>
              <div className="rounded-lg bg-white p-2.5 text-[11px] leading-relaxed text-zinc-600">
                <div>
                  官方入口：
                  <a
                    href={currentGuide.consoleUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="font-semibold text-orange-700 underline"
                  >
                    {currentGuide.consoleUrl}
                  </a>
                </div>
                <div>步骤：{currentGuide.stepsSummary}</div>
                <div className="text-zinc-500">参考价：{currentGuide.priceNote}</div>
              </div>
              <input
                type="password"
                value={byokApiKey}
                onChange={(e) => setByokApiKey(e.target.value)}
                placeholder="粘贴你的试穿 API Key（仅当次内存转发，绝不落库）"
                className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-900"
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={isGenerating || !byokApiKey.trim()}
                  onClick={() =>
                    void submitTryOnRequest({ byokApiKey: byokApiKey.trim(), byokProvider })
                  }
                  className="flex-1 rounded-xl bg-zinc-900 py-2 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50"
                >
                  {isGenerating ? '正在用个人 Key 生成...' : '仅本次使用继续试穿'}
                </button>
                <button
                  type="button"
                  disabled={isGenerating || !byokApiKey.trim()}
                  onClick={() => {
                    const key = byokApiKey.trim();
                    const saved = saveUserByokKey(userId, 'tryon', byokProvider, key);
                    if (!saved.ok) {
                      setErrorMessage(saved.message);
                      return;
                    }
                    void submitTryOnRequest({ byokApiKey: key, byokProvider });
                  }}
                  className="flex-1 rounded-xl bg-orange-600 py-2 text-xs font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
                >
                  保存到本机并继续试穿
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-3 text-xs">
              <span className="text-zinc-600">
                想查看开通模型流程、如何充值余额或管理/删除已存密钥？
              </span>
              <Link
                href="/keys"
                onClick={() => setShowQuotaModal(false)}
                className="font-semibold text-orange-700 underline"
              >
                前往个人 API 密钥管理 →
              </Link>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setShowQuotaModal(false)}
                className="rounded-lg px-3 py-1.5 text-xs text-zinc-500 hover:bg-zinc-100"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Save to PK Compare Board Modal */}
      {showSaveModal && resultImageUrl ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-label="保存到跨平台 PK 对比板"
          onClick={() => setShowSaveModal(false)}
        >
          <div
            className="w-full max-w-md space-y-4 rounded-2xl border border-zinc-200 bg-white p-6 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h3 className="text-base font-bold text-zinc-900">保存到 PK / 试衣库</h3>
              <p className="mt-1 text-xs text-zinc-500">
                试穿成片仅保存在你当前浏览器本机 IndexedDB，服务端只记录平台、价格、分组与尺码摘要。
              </p>
            </div>

            <div className="space-y-3 text-xs">
              <label className="block space-y-1">
                <span className="font-semibold text-zinc-700">搭配标题 *</span>
                <input
                  type="text"
                  value={saveTitle}
                  onChange={(e) => setSaveTitle(e.target.value)}
                  maxLength={60}
                  placeholder="例如：淘宝复古直筒牛仔裤通勤套装"
                  className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-xs text-zinc-900"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="font-semibold text-zinc-700">购物平台</span>
                  <select
                    value={savePlatformTag}
                    onChange={(e) => setSavePlatformTag(e.target.value)}
                    className="w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-2 text-xs text-zinc-900"
                  >
                    {PLATFORM_TAG_OPTIONS.map((tag) => (
                      <option key={tag} value={tag}>
                        {tag}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="font-semibold text-zinc-700">价格（元，选填）</span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={savePriceCny}
                    onChange={(e) => setSavePriceCny(e.target.value)}
                    placeholder="例如：159"
                    className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-xs text-zinc-900"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="font-semibold text-zinc-700">PK 分组名（选填）</span>
                <input
                  type="text"
                  value={savePkGroupName}
                  onChange={(e) => setSavePkGroupName(e.target.value)}
                  maxLength={40}
                  placeholder="例如：春装通勤裤对比"
                  className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-xs text-zinc-900"
                />
              </label>
            </div>

            {saveError ? (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {saveError}
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowSaveModal(false)}
                className="rounded-lg border border-zinc-300 px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
              >
                取消
              </button>
              <button
                type="button"
                disabled={isSavingLook}
                onClick={() => void handleConfirmSaveLook()}
                className="rounded-lg bg-zinc-900 px-4 py-2 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-50"
              >
                {isSavingLook ? '保存中...' : '确认保存到试衣库'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {bgDoneNotice && !isGenerating && resultImageUrl ? (
        <button
          type="button"
          onClick={() => {
            setBgDoneNotice(false);
            previewSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }}
          className="fixed bottom-4 right-4 z-40 flex items-center gap-2 rounded-full border border-emerald-300 bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-lg transition hover:bg-emerald-700"
        >
          <span>试穿图已生成 · 点击查看 →</span>
        </button>
      ) : null}
      <ApiErrorDiagnosisModal
        open={showErrorModal && Boolean(errorMessage)}
        errorMessage={errorMessage ?? ''}
        diagnosis={errorDiagnosis}
        onClose={() => setShowErrorModal(false)}
      />
    </section>
  );
}
