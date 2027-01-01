'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ClipboardEvent, type DragEvent, useEffect, useMemo, useRef, useState } from 'react';
import { ApiErrorDiagnosisModal } from '@/components/ApiErrorDiagnosisModal';
import { OutfitPosterModal } from '@/components/OutfitPosterModal';
import type { SerializedGarmentAnalysis } from '@/lib/analyze';
import {
  type ErrorDiagnosisItem,
  diagnoseTryOnError,
  diagnoseVlmError,
  getUserByokKeys,
} from '@/lib/byok-store';
import {
  ACCOUNT_LIFECYCLE_CHANNEL,
  type AccountLifecycleMessage,
  type LocalResultRecord,
  deleteLocalGarmentThumb,
  deleteLocalTryOnResult,
  listLocalGarmentThumbs,
  listLocalTryOnResults,
  reconcileLocalAvatarWithPrivacyMode,
  saveLocalGarmentThumb,
  saveLocalTryOnResult,
} from '@/lib/idb-media';
import {
  compressImageDataUrlForTryOn,
  processLocalAvatarImage,
  processLocalGarmentScreenshot,
  processLocalWardrobeThumbnail,
} from '@/lib/image-privacy';
import { renderLocalFallbackPreviewDataUrl } from '@/lib/local-tryon-preview';
import { clearPosterCutoutCaches } from '@/lib/poster-cutout';
import { PLATFORM_TAG_OPTIONS, type SerializedTryOnLook } from '@/lib/looks-shared';
import type { SerializedWardrobeItem } from '@/lib/profile-shared';
import type { TryOnProviderKind, VlmProviderKind } from '@/lib/quota';
import {
  type TryOnSlotKey,
  type TryOnSpeedMode,
  type TryOnTimings,
  computeCompactDataUrlCacheKey,
  formatTryOnModelLabel,
  formatTryOnTimingsTooltip,
  getTryOnProgressStage,
} from '@/lib/tryon-shared';

export type StudioCategoryTab = 'all' | 'daily' | 'top' | 'bottom' | 'outerwear' | 'shoes' | 'accessory';
export type StudioSlotKey = 'top' | 'outerwear' | 'bottom' | 'shoes' | 'accessory';

const CATEGORY_TABS: ReadonlyArray<{ key: StudioCategoryTab; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'daily', label: '日常' },
  { key: 'top', label: '上装' },
  { key: 'bottom', label: '下装' },
  { key: 'outerwear', label: '外套' },
  { key: 'shoes', label: '鞋子' },
  { key: 'accessory', label: '配饰' },
];

const STUDIO_SLOTS: ReadonlyArray<{ key: StudioSlotKey; label: string; short: string }> = [
  { key: 'top', label: '上装', short: '上装' },
  { key: 'outerwear', label: '外套', short: '外套' },
  { key: 'bottom', label: '下装', short: '下装' },
  { key: 'shoes', label: '鞋子', short: '鞋子' },
  { key: 'accessory', label: '配饰', short: '配饰' },
];

interface LibraryGarment {
  id: string;
  category: Exclude<StudioCategoryTab, 'all' | 'daily'>;
  name: string;
  imageDataUrl: string;
  createdAt: number;
  isDailyWardrobe?: boolean;
}

interface StudioWorkbenchProps {
  userId: string;
  initialDailyRemaining: number;
  dailyFreeLimit: number;
  defaultTryOnProvider: TryOnProviderKind;
  activeVlmProvider: VlmProviderKind;
  initialAnalyses: SerializedGarmentAnalysis[];
  initialWardrobeItems?: SerializedWardrobeItem[];
  initialLooks?: SerializedTryOnLook[];
}

interface StoredStudioGarmentMeta {
  id: string;
  category: Exclude<StudioCategoryTab, 'all' | 'daily'>;
  name: string;
  createdAt: number;
}

function buildStudioGarmentsMetaKey(userId: string): string {
  return `fitcheck:${userId}:studio-garments`;
}

function buildAnalysisTryOnMapKey(userId: string): string {
  return `fitcheck:${userId}:studio-analysis-tryon`;
}

function buildTryOnToAnalysisMapKey(userId: string): string {
  return `fitcheck:${userId}:studio-tryon-to-analysis`;
}

function buildGarmentToAnalysisMapKey(userId: string): string {
  return `fitcheck:${userId}:studio-garment-to-analysis`;
}

function buildTryOnSnapshotMapKey(userId: string): string {
  return `fitcheck:${userId}:tryon-snapshot-map`;
}

interface TryOnEquippedSnapshot {
  slots: Partial<Record<StudioSlotKey, { id: string; category: LibraryGarment['category']; name: string }>>;
  prices: Record<string, string>;
  skipped: Record<string, boolean>;
}

function readTryOnSnapshotMap(userId: string): Record<string, TryOnEquippedSnapshot> {
  try {
    const raw = localStorage.getItem(buildTryOnSnapshotMapKey(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, TryOnEquippedSnapshot>)
      : {};
  } catch {
    return {};
  }
}

function writeTryOnSnapshotMap(
  userId: string,
  map: Record<string, TryOnEquippedSnapshot>,
): void {
  try {
    localStorage.setItem(buildTryOnSnapshotMapKey(userId), JSON.stringify(map));
  } catch {
    // Ignore storage quota errors.
  }
}

function readRecordMap(storageKey: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeRecordMap(storageKey: string, map: Record<string, string>): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors.
  }
}

function readStudioGarmentsMeta(userId: string): StoredStudioGarmentMeta[] {
  try {
    const raw = localStorage.getItem(buildStudioGarmentsMetaKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeStudioGarmentsMeta(userId: string, items: StoredStudioGarmentMeta[]): void {
  try {
    localStorage.setItem(buildStudioGarmentsMetaKey(userId), JSON.stringify(items));
  } catch {
    // Ignore storage quota errors.
  }
}

function readAnalysisTryOnMap(userId: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(buildAnalysisTryOnMapKey(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function writeAnalysisTryOnMap(userId: string, map: Record<string, string>): void {
  try {
    localStorage.setItem(buildAnalysisTryOnMapKey(userId), JSON.stringify(map));
  } catch {
    // Ignore storage quota errors.
  }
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

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return res.blob();
}

function mapStudioSlotToApiSlot(slot: StudioSlotKey): TryOnSlotKey {
  if (slot === 'shoes') return 'accessory';
  return slot;
}

function mapWardrobeCategoryToStudioSlot(cat: string): StudioSlotKey {
  if (cat === 'bottom') return 'bottom';
  if (cat === 'outerwear') return 'outerwear';
  if (cat === 'accessory') return 'accessory';
  return 'top';
}

const GENERIC_GARMENT_TITLES = new Set([
  '上装',
  '下装',
  '外套',
  '鞋子',
  '配饰',
  '单品',
  '日常',
  '拖入单品',
  '历史识衣单品',
  '未命名商品',
]);

function isSpecificGarmentTitle(title: string): boolean {
  const trimmed = title.trim();
  return trimmed.length >= 2 && !GENERIC_GARMENT_TITLES.has(trimmed);
}

function getPrimaryEquippedItem(
  slots: Partial<Record<StudioSlotKey, LibraryGarment>>,
): LibraryGarment | null {
  return (
    slots.top ??
    slots.outerwear ??
    slots.bottom ??
    slots.shoes ??
    slots.accessory ??
    null
  );
}

export function StudioWorkbench({
  userId,
  initialDailyRemaining,
  dailyFreeLimit,
  defaultTryOnProvider,
  activeVlmProvider,
  initialAnalyses,
  initialWardrobeItems = [],
  initialLooks = [],
}: StudioWorkbenchProps) {
  const router = useRouter();
  // Left column: library items + tabs + daily wardrobe local thumbs
  const [mobilePanel, setMobilePanel] = useState<'wardrobe' | 'stage' | 'report'>('stage');
  const [activeTab, setActiveTab] = useState<StudioCategoryTab>('top');
  const [libraryItems, setLibraryItems] = useState<LibraryGarment[]>([]);
  const [wardrobeThumbs, setWardrobeThumbs] = useState<Record<string, string>>({});
  const [localTryOnRecords, setLocalTryOnRecords] = useState<
    Array<{ rec: LocalResultRecord; dataUrl: string }>
  >([]);
  const [looks, setLooks] = useState<SerializedTryOnLook[]>(initialLooks);
  const [deletingTryOnKey, setDeletingTryOnKey] = useState<string | null>(null);
  const [analysisTryOnMap, setAnalysisTryOnMap] = useState<Record<string, string>>({});
  const [tryOnToAnalysisMap, setTryOnToAnalysisMap] = useState<Record<string, string>>({});
  const [garmentToAnalysisMap, setGarmentToAnalysisMap] = useState<Record<string, string>>({});
  const [draggingGarmentId, setDraggingGarmentId] = useState<string | null>(null);
  const [dragOverSlot, setDragOverSlot] = useState<StudioSlotKey | null>(null);
  const [uploadingFiles, setUploadingFiles] = useState(false);

  // Center column: avatar base + equipped slots + generated result
  const [avatarDataUrl, setAvatarDataUrl] = useState<string | null>(null);
  const [savedDefaultAvatarUrl, setSavedDefaultAvatarUrl] = useState<string | null>(null);
  const [equipped, setEquipped] = useState<Partial<Record<StudioSlotKey, LibraryGarment>>>({});
  const [resultImageUrl, setResultImageUrl] = useState<string | null>(null);
  const [showOriginalAvatar, setShowOriginalAvatar] = useState(false);
  const [currentLocalKey, setCurrentLocalKey] = useState<string | null>(null);
  const [speedMode, setSpeedMode] = useState<TryOnSpeedMode>('fast');
  const [isGenerating, setIsGenerating] = useState(false);
  const [generatingElapsedMs, setGeneratingElapsedMs] = useState(0);
  const [placeholderPreviewUrl, setPlaceholderPreviewUrl] = useState<string | null>(null);
  const [bgDoneNotice, setBgDoneNotice] = useState(false);
  const [dailyRemaining, setDailyRemaining] = useState(initialDailyRemaining);

  // Save to PK modal
  const [showSaveModal, setShowSaveModal] = useState(false);
  const [showPosterModal, setShowPosterModal] = useState(false);
  const [showZoomModal, setShowZoomModal] = useState(false);
  const [zoomScale, setZoomScale] = useState<1 | 1.5 | 2>(1);

  useEffect(() => {
    if (!showZoomModal) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowZoomModal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showZoomModal]);
  const [saveTitle, setSaveTitle] = useState('');
  const [savePlatform, setSavePlatform] = useState<string>('淘宝');
  const [savePrice, setSavePrice] = useState('');
  const [saveGroup, setSaveGroup] = useState('');
  const [savingLook, setSavingLook] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  // Right column: optional size-chart upload + analysis report
  const [analyses, setAnalyses] = useState<SerializedGarmentAnalysis[]>(initialAnalyses);
  const [selectedAnalysisId, setSelectedAnalysisId] = useState<string | null>(
    initialAnalyses[0]?.id ?? null,
  );
  const [unlinkedTryOnSelected, setUnlinkedTryOnSelected] = useState(false);
  const [sizeChartDataUrls, setSizeChartDataUrls] = useState<string[]>([]);
  const [analyzePriceInput, setAnalyzePriceInput] = useState('');
  const [slotPrices, setSlotPrices] = useState<Record<string, string>>({});
  const [skippedPriceIds, setSkippedPriceIds] = useState<Record<string, boolean>>({});
  const [tryOnSnapshotMap, setTryOnSnapshotMap] = useState<Record<string, TryOnEquippedSnapshot>>({});
  const [showDetailsPanel, setShowDetailsPanel] = useState(false);
  const [showMoreInfoPanel, setShowMoreInfoPanel] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);

  // Error modal
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorDiagnosis, setErrorDiagnosis] = useState<ErrorDiagnosisItem | null>(null);
  const [showErrorModal, setShowErrorModal] = useState(false);
  const [byokNotice, setByokNotice] = useState<string | null>(null);
  const [lastTryOnElapsedMs, setLastTryOnElapsedMs] = useState<number | null>(null);
  const [lastTryOnTimings, setLastTryOnTimings] = useState<TryOnTimings | null>(null);

  const mobilePanelRef = useRef<'wardrobe' | 'stage' | 'report'>('stage');
  mobilePanelRef.current = mobilePanel;
  const userOverrodeAvatarRef = useRef(false);
  const equippedRef = useRef<Partial<Record<StudioSlotKey, LibraryGarment>>>({});
  equippedRef.current = equipped;
  const pendingRecallAnalysisIdRef = useRef<string | null>(initialAnalyses[0]?.id ?? null);
  const currentResultGarmentIdRef = useRef<string | null>(null);
  const lastTryOnProviderLabelRef = useRef<string | null>(null);
  const tryOnReqSeqRef = useRef(0);
  const activeTryOnSeqRef = useRef<number | null>(null);
  const tryOnAbortControllerRef = useRef<AbortController | null>(null);
  const compressedTryOnCacheRef = useRef<Map<string, string>>(new Map());
  const compressedCacheEpochRef = useRef(0);
  const analyzeReqSeqRef = useRef(0);
  const dropFileSeqRef = useRef(0);
  const destroyedRef = useRef(false);
  const garmentToAnalysisMapRef = useRef<Record<string, string>>({});
  garmentToAnalysisMapRef.current = garmentToAnalysisMap;
  const analysesRef = useRef<SerializedGarmentAnalysis[]>(initialAnalyses);
  analysesRef.current = analyses;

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

  // Clear background completion badge when user jumps back to the stage panel.
  useEffect(() => {
    if (mobilePanel === 'stage' && bgDoneNotice) {
      setBgDoneNotice(false);
    }
  }, [mobilePanel, bgDoneNotice]);

  function invalidateInFlightInteractions() {
    tryOnReqSeqRef.current += 1;
    activeTryOnSeqRef.current = null;
    lastTryOnProviderLabelRef.current = null;
    tryOnAbortControllerRef.current?.abort();
    tryOnAbortControllerRef.current = null;
    analyzeReqSeqRef.current += 1;
    dropFileSeqRef.current += 1;
    setIsGenerating(false);
    setGeneratingElapsedMs(0);
    setPlaceholderPreviewUrl(null);
    setLastTryOnElapsedMs(null);
    setLastTryOnTimings(null);
    setBgDoneNotice(false);
    setAnalyzing(false);
  }

  // Load saved exclusive model / photo from IndexedDB
  useEffect(() => {
    let cancelled = false;
    lastTryOnProviderLabelRef.current = null;
    clearCompressedTryOnCache();
    setPlaceholderPreviewUrl(null);
    setGeneratingElapsedMs(0);
    setLastTryOnElapsedMs(null);
    setLastTryOnTimings(null);
    setBgDoneNotice(false);
    const loadAvatar = () => {
      void reconcileLocalAvatarWithPrivacyMode(userId, 'L3_FULL_LOCAL')
        .then(async ({ storedAvatar }) => {
          if (cancelled || !storedAvatar) return;
          const url = await blobToDataUrl(storedAvatar.blob);
          if (cancelled) return;
          setSavedDefaultAvatarUrl(url);
          if (!userOverrodeAvatarRef.current) {
            setAvatarDataUrl(url);
          }
        })
        .catch(() => {});
    };

    loadAvatar();
    setAnalysisTryOnMap(readAnalysisTryOnMap(userId));
    setTryOnToAnalysisMap(readRecordMap(buildTryOnToAnalysisMapKey(userId)));
    setGarmentToAnalysisMap(readRecordMap(buildGarmentToAnalysisMapKey(userId)));
    setTryOnSnapshotMap(readTryOnSnapshotMap(userId));

    // Hydrate daily wardrobe thumbs, persisted studio garments, AND previously analyzed garment thumbs from IndexedDB.
    void listLocalGarmentThumbs(userId)
      .then(async (records) => {
        const wMap: Record<string, string> = {};
        const studioBlobMap = new Map<string, string>();
        const analysisBlobMap = new Map<string, string>();
        for (const rec of records) {
          try {
            const url = await blobToDataUrl(rec.blob);
            if (rec.itemId.startsWith('analysis:')) {
              analysisBlobMap.set(rec.itemId.slice('analysis:'.length), url);
            } else if (rec.itemId.startsWith('studio:')) {
              studioBlobMap.set(rec.itemId.slice('studio:'.length), url);
            } else {
              wMap[rec.itemId] = url;
            }
          } catch {
            // Skip unreadable thumbnail.
          }
        }
        if (cancelled) return;
        setWardrobeThumbs(wMap);

        const metas = readStudioGarmentsMeta(userId);
        const hydratedStudio: LibraryGarment[] = [];
        for (const meta of metas) {
          const url = studioBlobMap.get(meta.id);
          if (!url) continue;
          hydratedStudio.push({
            id: meta.id,
            category: meta.category,
            name: meta.name,
            imageDataUrl: url,
            createdAt: meta.createdAt,
          });
        }

        // Also surface previously analyzed garments from IndexedDB (`analysis:<id>`) so users never have to re-upload them.
        const hydratedFromAnalyses: LibraryGarment[] = [];
        for (const a of initialAnalyses) {
          const url = analysisBlobMap.get(a.id);
          if (!url) continue;
          hydratedFromAnalyses.push({
            id: `analysis-${a.id}`,
            category: mapWardrobeCategoryToStudioSlot(a.category),
            name: (a.title || a.parsedSpecs?.garmentName || '历史识衣单品').slice(0, 24),
            imageDataUrl: url,
            createdAt: new Date(a.createdAt).getTime() || 0,
          });
        }

        if (hydratedStudio.length > 0 || hydratedFromAnalyses.length > 0) {
          setLibraryItems([...hydratedStudio, ...hydratedFromAnalyses]);
        }
      })
      .catch(() => {});

    // Hydrate local try-on result images so selecting a historical analysis auto-shows its matching try-on image.
    void listLocalTryOnResults(userId)
      .then(async (records) => {
        const loaded: Array<{ rec: LocalResultRecord; dataUrl: string }> = [];
        for (const rec of records) {
          try {
            const dataUrl = await blobToDataUrl(rec.blob);
            loaded.push({ rec, dataUrl });
          } catch {
            // Skip unreadable result blob.
          }
        }
        if (!cancelled) {
          setLocalTryOnRecords(loaded);
        }
      })
      .catch(() => {});
    const onUpdated = () => {
      userOverrodeAvatarRef.current = false;
      loadAvatar();
      setAnalysisTryOnMap(readAnalysisTryOnMap(userId));
      setTryOnToAnalysisMap(readRecordMap(buildTryOnToAnalysisMapKey(userId)));
      setGarmentToAnalysisMap(readRecordMap(buildGarmentToAnalysisMapKey(userId)));
    };
    window.addEventListener('fitcheck:avatar-updated', onUpdated);

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(ACCOUNT_LIFECYCLE_CHANNEL);
        channel.onmessage = (event: MessageEvent<AccountLifecycleMessage>) => {
          const msg = event.data;
          if (!msg || msg.userId !== userId) return;
          if (msg.type === 'PRIVACY_TIER_CHANGED') {
            clearPosterCutoutCaches();
            clearCompressedTryOnCache();
            lastTryOnProviderLabelRef.current = null;
            // Immediately invalidate in-flight requests so stale L3 results can never overwrite state after downgrade.
            tryOnReqSeqRef.current += 1;
            activeTryOnSeqRef.current = null;
            tryOnAbortControllerRef.current?.abort();
            tryOnAbortControllerRef.current = null;
            analyzeReqSeqRef.current += 1;
            dropFileSeqRef.current += 1;
            setIsGenerating(false);
            setGeneratingElapsedMs(0);
            setPlaceholderPreviewUrl(null);
            setLastTryOnElapsedMs(null);
            setLastTryOnTimings(null);
            setBgDoneNotice(false);
            setAnalyzing(false);
            if (msg.privacyMode !== 'L3_FULL_LOCAL') {
              userOverrodeAvatarRef.current = false;
              setAvatarDataUrl(null);
              setSavedDefaultAvatarUrl(null);
              setResultImageUrl(null);
            }
            void reconcileLocalAvatarWithPrivacyMode(userId, msg.privacyMode)
              .then((rec) => {
                if (destroyedRef.current) return;
                if (!rec.storedAvatar || rec.purgedIncompatiblePhoto || rec.purgedLegacyL2) {
                  userOverrodeAvatarRef.current = false;
                  setAvatarDataUrl(null);
                  setSavedDefaultAvatarUrl(null);
                  setResultImageUrl(null);
                }
              })
              .catch(() => {
                if (destroyedRef.current) return;
                userOverrodeAvatarRef.current = false;
                setAvatarDataUrl(null);
                setSavedDefaultAvatarUrl(null);
                setResultImageUrl(null);
              });
            return;
          }
          if (msg.type === 'ACCOUNT_DESTROYING' || msg.type === 'ACCOUNT_DESTROYED') {
            clearPosterCutoutCaches();
            clearCompressedTryOnCache();
            lastTryOnProviderLabelRef.current = null;
            activeTryOnSeqRef.current = null;
            tryOnAbortControllerRef.current?.abort();
            tryOnAbortControllerRef.current = null;
            setPlaceholderPreviewUrl(null);
            setGeneratingElapsedMs(0);
            setLastTryOnElapsedMs(null);
            setLastTryOnTimings(null);
            setBgDoneNotice(false);
          }
          if (msg.type === 'ACCOUNT_DESTROYED') {
            destroyedRef.current = true;
            userOverrodeAvatarRef.current = false;
            pendingRecallAnalysisIdRef.current = null;
            currentResultGarmentIdRef.current = null;
            tryOnReqSeqRef.current += 1;
            analyzeReqSeqRef.current += 1;
            dropFileSeqRef.current += 1;
            setIsGenerating(false);
            setAnalyzing(false);
            setUploadingFiles(false);
            setSavingLook(false);
            setSaveNotice(null);
            setAvatarDataUrl(null);
            setSavedDefaultAvatarUrl(null);
            setResultImageUrl(null);
            setCurrentLocalKey(null);
            setShowOriginalAvatar(false);
            setLibraryItems([]);
            setWardrobeThumbs({});
            setLocalTryOnRecords([]);
            setLooks([]);
            setDeletingTryOnKey(null);
            setEquipped({});
            setAnalyses([]);
            setSelectedAnalysisId(null);
            setUnlinkedTryOnSelected(false);
            setAnalysisTryOnMap({});
            setTryOnToAnalysisMap({});
            setGarmentToAnalysisMap({});
            setTryOnSnapshotMap({});
            setShowPosterModal(false);
            setShowZoomModal(false);
            setSlotPrices({});
            setSkippedPriceIds({});
            setSizeChartDataUrls([]);
            setAnalyzePriceInput('');
          }
        };
      } catch {
        channel = null;
      }
    }

    return () => {
      cancelled = true;
      tryOnAbortControllerRef.current?.abort();
      tryOnAbortControllerRef.current = null;
      window.removeEventListener('fitcheck:avatar-updated', onUpdated);
      channel?.close();
    };
  }, [userId]);

  const dailyWardrobeCards = useMemo<LibraryGarment[]>(() => {
    const out: LibraryGarment[] = [];
    for (const item of initialWardrobeItems) {
      const url = wardrobeThumbs[item.id];
      if (!url) continue;
      out.push({
        id: `daily-${item.id}`,
        category: mapWardrobeCategoryToStudioSlot(item.category),
        name: item.name,
        imageDataUrl: url,
        createdAt: 0,
        isDailyWardrobe: true,
      });
    }
    return out;
  }, [initialWardrobeItems, wardrobeThumbs]);

  const filteredItems = useMemo(() => {
    if (activeTab === 'daily') return dailyWardrobeCards;
    if (activeTab === 'all') return [...libraryItems, ...dailyWardrobeCards];
    return libraryItems.filter((item) => item.category === activeTab);
  }, [libraryItems, dailyWardrobeCards, activeTab]);

  const equippedList = useMemo(() => {
    return STUDIO_SLOTS.map((slot) => ({
      slot,
      item: equipped[slot.key] ?? null,
    })).filter((entry): entry is { slot: (typeof STUDIO_SLOTS)[number]; item: LibraryGarment } =>
      Boolean(entry.item),
    );
  }, [equipped]);

  const activeAnalysis = useMemo(() => {
    if (selectedAnalysisId) {
      const found = analyses.find((a) => a.id === selectedAnalysisId);
      if (found) return found;
    }
    return analyses[0] ?? null;
  }, [analyses, selectedAnalysisId]);

  const primaryEquippedId = getPrimaryEquippedItem(equipped)?.id ?? null;
  const lastPriceSyncKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const syncKey = `${primaryEquippedId ?? 'none'}|${unlinkedTryOnSelected ? 'unlinked' : (activeAnalysis?.id ?? 'none')}`;
    if (lastPriceSyncKeyRef.current === syncKey) return;
    lastPriceSyncKeyRef.current = syncKey;
    if (unlinkedTryOnSelected || !activeAnalysis) {
      setAnalyzePriceInput('');
      return;
    }
    setAnalyzePriceInput(
      typeof activeAnalysis.priceCny === 'number' && activeAnalysis.priceCny > 0
        ? String(activeAnalysis.priceCny)
        : '',
    );
  }, [primaryEquippedId, unlinkedTryOnSelected, activeAnalysis]);

  function resolveValidAnalysisIdForGarment(item: LibraryGarment | null): string | null {
    if (!item) return null;
    const candidate =
      garmentToAnalysisMap[item.id] ??
      (item.id.startsWith('analysis-') ? item.id.slice('analysis-'.length) : null);
    if (!candidate) return null;
    return analyses.some((a) => a.id === candidate) ? candidate : null;
  }

  function findTryOnRecordForAnalysis(analysisId: string) {
    const chosen = analyses.find((a) => a.id === analysisId);
    const titleNeedle = (chosen?.title || chosen?.parsedSpecs?.garmentName || '').trim();
    const byKey = new Map(localTryOnRecords.map((x) => [x.rec.key, x]));

    // 1. Match saved PK look linked to this analysisId
    const matchedLook = looks.find(
      (l) => l.linkedAnalyses.some((la) => la.id === analysisId) && byKey.has(l.localImageKey),
    );
    if (matchedLook) return byKey.get(matchedLook.localImageKey)!;

    // 2. Direct per-image `localImageKey -> analysisId` mapping (newest matching image wins)
    for (const entry of localTryOnRecords) {
      if (tryOnToAnalysisMap[entry.rec.key] === analysisId) {
        return entry;
      }
    }

    // 3. Legacy direct studio analysis -> localImageKey mapping
    const mappedKey = analysisTryOnMap[analysisId];
    if (mappedKey && byKey.has(mappedKey)) return byKey.get(mappedKey)!;

    // 4. Fallback match by specific title inside IndexedDB slotSummary (guards against short/generic names)
    if (isSpecificGarmentTitle(titleNeedle)) {
      const byTitle = localTryOnRecords.find((x) =>
        (x.rec.slotSummary ?? '').includes(titleNeedle),
      );
      if (byTitle) return byTitle;
    }
    return null;
  }

  function findAnalysisIdForTryOnRecord(rec: LocalResultRecord): string | null {
    // 1. Exact per-image binding (`localImageKey -> analysisId`), never overwritten by later generations!
    const directId = tryOnToAnalysisMap[rec.key];
    if (directId && analyses.some((a) => a.id === directId)) {
      return directId;
    }

    // 2. Reverse lookup in saved PK looks (`TryOnLook.localImageKey`)
    const matchedLook = looks.find(
      (l) => l.localImageKey === rec.key && l.linkedAnalyses.length > 0,
    );
    if (matchedLook) {
      return matchedLook.linkedAnalyses[0].id;
    }

    // 3. Legacy reverse lookup in studio `analysisId -> localImageKey` map
    for (const [analysisId, key] of Object.entries(analysisTryOnMap)) {
      if (key === rec.key && analyses.some((a) => a.id === analysisId)) {
        return analysisId;
      }
    }

    // 4. Fallback match by specific title contained in `slotSummary`
    const summary = (rec.slotSummary ?? '').trim();
    if (summary) {
      const byTitle = analyses.find((a) => {
        const needle = (a.title || a.parsedSpecs?.garmentName || '').trim();
        return isSpecificGarmentTitle(needle) && summary.includes(needle);
      });
      if (byTitle) return byTitle.id;
    }

    return null;
  }

  // Only auto-recall when explicitly waiting for a specific analysis ID (initial load or selecting an analyzed garment).
  // Never overwrite a freshly generated image or a user-clicked unlinked thumbnail!
  useEffect(() => {
    const targetId = pendingRecallAnalysisIdRef.current;
    if (!targetId || unlinkedTryOnSelected || localTryOnRecords.length === 0) return;
    if (activeAnalysis?.id !== targetId) return;
    const hit = findTryOnRecordForAnalysis(targetId);
    if (hit) {
      setResultImageUrl(hit.dataUrl);
      setCurrentLocalKey(hit.rec.key);
      setShowOriginalAvatar(false);
      pendingRecallAnalysisIdRef.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAnalysis?.id, unlinkedTryOnSelected, localTryOnRecords, analysisTryOnMap, tryOnToAnalysisMap]);

  const completenessPct = Math.round((equippedList.length / STUDIO_SLOTS.length) * 100);
  const displayedStageUrl = showOriginalAvatar ? avatarDataUrl : resultImageUrl ?? avatarDataUrl;

  function updateDailyRemaining(val: number) {
    setDailyRemaining(val);
    window.dispatchEvent(new CustomEvent('fitcheck:quota-updated', { detail: { remaining: val } }));
  }

  function showDiagnosisError(msg: string, diagnosis: ErrorDiagnosisItem | null) {
    setErrorMessage(msg);
    setErrorDiagnosis(diagnosis);
    setShowErrorModal(true);
  }

  async function ingestGarmentFiles(files: File[], targetCategory?: Exclude<StudioCategoryTab, 'all' | 'daily'>) {
    const imageFiles = files.filter((f) => f.type.startsWith('image/'));
    if (imageFiles.length === 0) return;

    const category: Exclude<StudioCategoryTab, 'all' | 'daily'> =
      targetCategory ?? (activeTab === 'all' || activeTab === 'daily' ? 'top' : activeTab);

    setUploadingFiles(true);
    try {
      const added: LibraryGarment[] = [];
      for (const file of imageFiles) {
        if (destroyedRef.current) return;
        const processed = await processLocalGarmentScreenshot(file);
        if (destroyedRef.current) return;
        const rawName = file.name.replace(/\.[^.]+$/, '').trim();
        const isGeneric = /^(image|pasted-screenshot|blob)$/i.test(rawName);
        const newId = `g-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const name = isGeneric
          ? `${CATEGORY_TABS.find((t) => t.key === category)?.label ?? '单品'}`
          : rawName.slice(0, 24);
        const createdAt = Date.now();

        // Persist image blob in browser IndexedDB (zero cloud storage).
        try {
          const blob = await dataUrlToBlob(processed.dataUrl);
          if (destroyedRef.current) return;
          await saveLocalGarmentThumb(userId, `studio:${newId}`, blob);
        } catch {
          if (destroyedRef.current) return;
          // Keep in memory even if IDB quota is full.
        }
        if (destroyedRef.current) return;

        added.push({
          id: newId,
          category,
          name,
          imageDataUrl: processed.dataUrl,
          createdAt,
        });
      }
      if (destroyedRef.current) return;
      setLibraryItems((prev) => {
        const next = [...added, ...prev];
        writeStudioGarmentsMeta(
          userId,
          next
            .filter((item) => !item.id.startsWith('analysis-'))
            .map((item) => ({
              id: item.id,
              category: item.category,
              name: item.name,
              createdAt: item.createdAt,
            })),
        );
        return next;
      });
    } catch {
      showDiagnosisError('部分单品图片读取或压缩失败，请检查文件格式（JPG/PNG/WebP）。', null);
    } finally {
      setUploadingFiles(false);
    }
  }

  async function handlePasteButton() {
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.read) {
        showDiagnosisError('当前浏览器不支持按钮读取剪贴板，请直接按 Ctrl+V 粘贴截图。', null);
        return;
      }
      const items = await navigator.clipboard.read();
      const files: File[] = [];
      for (const clipItem of items) {
        const imgType = clipItem.types.find((t) => t.startsWith('image/'));
        if (imgType) {
          const blob = await clipItem.getType(imgType);
          files.push(new File([blob], 'pasted-screenshot.png', { type: imgType }));
        }
      }
      if (files.length === 0) {
        showDiagnosisError('剪贴板里没有检测到图片，请先截图后再粘贴。', null);
        return;
      }
      await ingestGarmentFiles(files);
    } catch {
      showDiagnosisError('读取剪贴板失败，请直接按 Ctrl+V 粘贴截图。', null);
    }
  }

  function handleGlobalPaste(e: ClipboardEvent) {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      void ingestGarmentFiles(files);
    }
  }

  function syncRightPanelToEquipped(nextEquipped: Partial<Record<StudioSlotKey, LibraryGarment>>) {
    // Switching/removing equipped garments invalidates any in-flight try-on, analyze, or file-drop completion.
    invalidateInFlightInteractions();
    const primary = getPrimaryEquippedItem(nextEquipped);
    if (!primary) {
      pendingRecallAnalysisIdRef.current = null;
      currentResultGarmentIdRef.current = null;
      setUnlinkedTryOnSelected(true);
      setResultImageUrl(null);
      setCurrentLocalKey(null);
      setShowOriginalAvatar(false);
      return;
    }

    const realId = resolveValidAnalysisIdForGarment(primary);
    if (realId) {
      setUnlinkedTryOnSelected(false);
      setSelectedAnalysisId(realId);
      const hit = findTryOnRecordForAnalysis(realId);
      if (hit) {
        pendingRecallAnalysisIdRef.current = null;
        currentResultGarmentIdRef.current = primary.id;
        setResultImageUrl(hit.dataUrl);
        setCurrentLocalKey(hit.rec.key);
        setShowOriginalAvatar(false);
      } else {
        pendingRecallAnalysisIdRef.current = realId;
        currentResultGarmentIdRef.current = null;
        setResultImageUrl(null);
        setCurrentLocalKey(null);
        setShowOriginalAvatar(false);
      }
    } else {
      pendingRecallAnalysisIdRef.current = null;
      setUnlinkedTryOnSelected(true);
      if (currentResultGarmentIdRef.current !== primary.id) {
        currentResultGarmentIdRef.current = null;
        setResultImageUrl(null);
        setCurrentLocalKey(null);
        setShowOriginalAvatar(false);
      }
    }
  }

  function handleDropOnSlot(slotKey: StudioSlotKey, e: DragEvent) {
    e.preventDefault();
    setDragOverSlot(null);

    const draggedId = e.dataTransfer.getData('text/fitcheck-garment-id') || draggingGarmentId;
    if (draggedId) {
      const found =
        libraryItems.find((item) => item.id === draggedId) ??
        dailyWardrobeCards.find((item) => item.id === draggedId);
      if (found) {
        const nextEquipped = { ...equipped, [slotKey]: found };
        setEquipped(nextEquipped);
        syncRightPanelToEquipped(nextEquipped);
        setDraggingGarmentId(null);
        return;
      }
    }

    const droppedFiles = Array.from(e.dataTransfer.files ?? []).filter((f) =>
      f.type.startsWith('image/'),
    );
    if (droppedFiles.length > 0) {
      const seq = ++dropFileSeqRef.current;
      void (async () => {
        try {
          const processed = await processLocalGarmentScreenshot(droppedFiles[0]);
          if (destroyedRef.current || seq !== dropFileSeqRef.current) return;
          const newId = `g-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          const rawName = droppedFiles[0].name.replace(/\.[^.]+$/, '').slice(0, 24).trim();
          const newItem: LibraryGarment = {
            id: newId,
            category: slotKey,
            name: rawName || '拖入单品',
            imageDataUrl: processed.dataUrl,
            createdAt: Date.now(),
          };
          try {
            const blob = await dataUrlToBlob(processed.dataUrl);
            if (destroyedRef.current || seq !== dropFileSeqRef.current) return;
            await saveLocalGarmentThumb(userId, `studio:${newId}`, blob);
          } catch {
            if (destroyedRef.current) return;
            // Ignore IDB write errors when account is active.
          }
          if (destroyedRef.current || seq !== dropFileSeqRef.current) return;
          setLibraryItems((prev) => {
            const next = [newItem, ...prev];
            writeStudioGarmentsMeta(
              userId,
              next
                .filter((it) => !it.id.startsWith('analysis-'))
                .map((it) => ({
                  id: it.id,
                  category: it.category,
                  name: it.name,
                  createdAt: it.createdAt,
                })),
            );
            return next;
          });
          const nextEquipped = { ...equippedRef.current, [slotKey]: newItem };
          setEquipped(nextEquipped);
          syncRightPanelToEquipped(nextEquipped);
        } catch {
          if (destroyedRef.current || seq !== dropFileSeqRef.current) return;
          showDiagnosisError('拖入图片读取失败，请确认是有效的 JPG/PNG/WebP 图片且大小不超过限制。', null);
        }
      })();
    }
  }

  async function handleTempAvatarUpload(file: File | undefined) {
    if (!file) return;
    invalidateInFlightInteractions();
    try {
      const processed = await processLocalAvatarImage(file, { mode: 'L3_FULL_LOCAL' });
      if (destroyedRef.current) return;
      const url = await blobToDataUrl(processed.blob);
      if (destroyedRef.current) return;
      userOverrodeAvatarRef.current = true;
      setAvatarDataUrl(url);
      setResultImageUrl(null);
      setCurrentLocalKey(null);
      currentResultGarmentIdRef.current = null;
      setShowOriginalAvatar(false);
    } catch {
      showDiagnosisError('试衣形象图片读取失败，请换一张 JPG/PNG/WebP 图片重试。', null);
    }
  }

  async function handleGenerateTryOn() {
    const requestEpoch = compressedCacheEpochRef.current;
    setErrorMessage(null);
    setErrorDiagnosis(null);
    setShowErrorModal(false);
    setByokNotice(null);
    setSaveNotice(null);

    if (!avatarDataUrl) {
      showDiagnosisError('请先在「身材与衣橱记忆」或完成首次引导上传你的个人全身照。', null);
      return;
    }
    if (equippedList.length === 0) {
      showDiagnosisError('请先从左侧单品库拖拽至少 1 件衣服到右侧槽位框中，再点击生成。', null);
      return;
    }

    let effectiveByokKey: string | undefined;
    let effectiveByokProvider: 'volcengine' | undefined;

    if (dailyRemaining <= 0) {
      let confirmedRemaining: number | null = null;
      try {
        const qRes = await fetch('/api/quota', { cache: 'no-store' });
        if (qRes.ok) {
          const qData = (await qRes.json()) as { quota?: { dailyFreeTryOnRemaining?: number } };
          if (typeof qData?.quota?.dailyFreeTryOnRemaining === 'number') {
            confirmedRemaining = qData.quota.dailyFreeTryOnRemaining;
            updateDailyRemaining(confirmedRemaining);
          }
        }
      } catch {
        confirmedRemaining = null;
      }

      if (destroyedRef.current || requestEpoch !== compressedCacheEpochRef.current) {
        return;
      }

      if (confirmedRemaining === null) {
        showDiagnosisError('暂时无法确认今日免费试穿额度，为防误扣个人 Key 已暂停提交。', null);
        return;
      }

      if (confirmedRemaining <= 0) {
        const savedTryOn = getUserByokKeys(userId).tryon;
        if (!savedTryOn) {
          showDiagnosisError(
            `今日免费 ${dailyFreeLimit} 次额度已用完，请前往「个人 API 密钥」配置火山方舟 Key 后继续。`,
            diagnoseTryOnError('DAILY_FREE_TRYON_CREDITS_EXHAUSTED', 402),
          );
          return;
        }
        effectiveByokKey = savedTryOn.apiKey;
        effectiveByokProvider = 'volcengine';
        setByokNotice(
          `今日免费 ${dailyFreeLimit} 次已用完，正在自动使用你本机保存的个人火山方舟 Key 计费。`,
        );
      }
    }

    // Build API slots (map `shoes` into `accessory` cleanly while keeping existing API contract)
    const apiSlots: Record<TryOnSlotKey, { label: string; imageDataUrl: string } | null> = {
      top: null,
      bottom: null,
      outerwear: null,
      accessory: null,
    };
    const accessoryLabels: string[] = [];
    for (const { slot, item } of equippedList) {
      const apiKey = mapStudioSlotToApiSlot(slot.key);
      if (apiKey === 'accessory') {
        accessoryLabels.push(item.name);
        if (!apiSlots.accessory) {
          apiSlots.accessory = { label: item.name, imageDataUrl: item.imageDataUrl };
        } else {
          apiSlots.accessory.label = accessoryLabels.join(' + ');
        }
      } else {
        apiSlots[apiKey] = { label: item.name, imageDataUrl: item.imageDataUrl };
      }
    }

    const reqSeq = ++tryOnReqSeqRef.current;
    activeTryOnSeqRef.current = reqSeq;
    tryOnAbortControllerRef.current?.abort();
    const controller = new AbortController();
    tryOnAbortControllerRef.current = controller;
    const primaryAtRequest = getPrimaryEquippedItem(equipped);
    const snapshotEquippedList = [...equippedList];
    const requestedSpeedMode = speedMode;

    setBgDoneNotice(false);
    setGeneratingElapsedMs(0);
    setLastTryOnElapsedMs(null);
    setLastTryOnTimings(null);
    lastTryOnProviderLabelRef.current = null;
    setPlaceholderPreviewUrl(null);
    setIsGenerating(true);

    // Kick off instant local Canvas composition preview (zero network cost, zero quota cost).
    void renderLocalFallbackPreviewDataUrl({
      avatarSource: 'L3_FULL_LOCAL',
      presetAvatarId: 'female-standard-m',
      avatarImageDataUrl: avatarDataUrl,
      activeSlots: snapshotEquippedList.map(({ slot, item }) => ({
        slot: mapStudioSlotToApiSlot(slot.key),
        label: item.name,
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
        // Non-fatal: continue with current stage image + progress overlay.
      });

    try {
      // Try-on input slimming: compress avatar + active slot images concurrently; never mutate state or IndexedDB originals.
      const slotKeys = ['top', 'bottom', 'outerwear', 'accessory'] as const;
      const [compressedAvatar, ...compressedSlotImages] = await Promise.all([
        getCompressedTryOnDataUrl(avatarDataUrl, requestEpoch),
        ...slotKeys.map((slotKey) => {
          const entry = apiSlots[slotKey];
          return entry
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
      const compressedSlots: Record<TryOnSlotKey, { label: string; imageDataUrl: string } | null> = {
        top: null,
        bottom: null,
        outerwear: null,
        accessory: null,
      };
      slotKeys.forEach((slotKey, idx) => {
        const entry = apiSlots[slotKey];
        const compressedImg = compressedSlotImages[idx];
        if (!entry || !compressedImg) return;
        compressedSlots[slotKey] = {
          label: entry.label,
          imageDataUrl: compressedImg,
        };
      });
      if (destroyedRef.current || controller.signal.aborted || reqSeq !== tryOnReqSeqRef.current) {
        return;
      }

      const res = await fetch('/api/tryon', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          avatarSource: 'L3_FULL_LOCAL',
          avatarImageDataUrl: compressedAvatar,
          slots: compressedSlots,
          speedMode: requestedSpeedMode,
          ...(effectiveByokKey
            ? { byokApiKey: effectiveByokKey, byokProvider: effectiveByokProvider }
            : {}),
        }),
        signal: controller.signal,
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
        resultImageDataUrl?: string;
        provider?: TryOnProviderKind;
        model?: string;
        elapsedMs?: number;
        timings?: TryOnTimings;
        freeTryOnCreditsRemaining?: number;
      };

      if (typeof data.freeTryOnCreditsRemaining === 'number') {
        updateDailyRemaining(data.freeTryOnCreditsRemaining);
      }

      if (destroyedRef.current || controller.signal.aborted || reqSeq !== tryOnReqSeqRef.current) {
        return;
      }

      if (!res.ok || !data.ok || !data.resultImageDataUrl) {
        setPlaceholderPreviewUrl(null);
        showDiagnosisError(
          data.message ?? '试穿生成失败，请稍后重试。',
          diagnoseTryOnError(data.error, res.status, data.message),
        );
        return;
      }

      setPlaceholderPreviewUrl(null);
      setResultImageUrl(data.resultImageDataUrl);
      router.refresh();
      const resolvedProviderLabel = formatTryOnModelLabel(
        data.provider ?? defaultTryOnProvider,
        data.model,
      );
      lastTryOnProviderLabelRef.current = resolvedProviderLabel;
      setLastTryOnElapsedMs(typeof data.elapsedMs === 'number' ? data.elapsedMs : null);
      setLastTryOnTimings(data.timings ?? null);
      setShowOriginalAvatar(false);
      currentResultGarmentIdRef.current = primaryAtRequest?.id ?? null;
      if (mobilePanelRef.current !== 'stage') {
        setBgDoneNotice(true);
      }

      // Read latest analysis binding in case analyze finished for the same garment while try-on was in flight.
      const latestCandidate = primaryAtRequest
        ? garmentToAnalysisMapRef.current[primaryAtRequest.id] ??
          (primaryAtRequest.id.startsWith('analysis-')
            ? primaryAtRequest.id.slice('analysis-'.length)
            : null)
        : null;
      const inferredAnalysisId =
        latestCandidate && analysesRef.current.some((a) => a.id === latestCandidate)
          ? latestCandidate
          : null;

      try {
        const blob = await dataUrlToBlob(data.resultImageDataUrl);
        if (destroyedRef.current || reqSeq !== tryOnReqSeqRef.current) return;
        const saved = await saveLocalTryOnResult(userId, {
          signature: `studio-${Date.now()}`,
          blob,
          providerLabel: resolvedProviderLabel,
          usedByok: Boolean(effectiveByokKey),
          slotSummary: snapshotEquippedList.map((e) => e.item.name).join(' · ').slice(0, 60),
        });
        if (destroyedRef.current || reqSeq !== tryOnReqSeqRef.current) return;
        setCurrentLocalKey(saved.key);
        const snapshotRecord: TryOnEquippedSnapshot = {
          slots: Object.fromEntries(
            snapshotEquippedList.map(({ slot, item }) => [
              slot.key,
              { id: item.id, category: item.category, name: item.name },
            ]),
          ),
          prices: Object.fromEntries(
            snapshotEquippedList
              .filter(({ item }) => !skippedPriceIds[item.id] && (slotPrices[item.id] ?? '').trim())
              .map(({ item }) => [item.id, (slotPrices[item.id] ?? '').trim()]),
          ),
          skipped: Object.fromEntries(
            snapshotEquippedList
              .filter(({ item }) => Boolean(skippedPriceIds[item.id]))
              .map(({ item }) => [item.id, true]),
          ),
        };
        setTryOnSnapshotMap((prev) => {
          const next = { ...prev, [saved.key]: snapshotRecord };
          writeTryOnSnapshotMap(userId, next);
          return next;
        });
        setLocalTryOnRecords((prev) => [
          { rec: saved, dataUrl: data.resultImageDataUrl! },
          ...prev.filter((x) => x.rec.key !== saved.key),
        ]);
        if (inferredAnalysisId) {
          setTryOnToAnalysisMap((prev) => {
            const next = { ...prev, [saved.key]: inferredAnalysisId };
            writeRecordMap(buildTryOnToAnalysisMapKey(userId), next);
            return next;
          });
          setAnalysisTryOnMap((prev) => {
            const next = { ...prev, [inferredAnalysisId]: saved.key };
            writeAnalysisTryOnMap(userId, next);
            return next;
          });
          pendingRecallAnalysisIdRef.current = null;
          setSelectedAnalysisId(inferredAnalysisId);
          setUnlinkedTryOnSelected(false);
        } else {
          // New garment has not been analyzed yet: clear stale right-hand report instead of showing another garment's text!
          pendingRecallAnalysisIdRef.current = null;
          setUnlinkedTryOnSelected(true);
        }
      } catch {
        setCurrentLocalKey(null);
      }
    } catch (err) {
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        controller.signal.aborted
      ) {
        return;
      }
      if (reqSeq === tryOnReqSeqRef.current) {
        setPlaceholderPreviewUrl(null);
        showDiagnosisError('网络异常，试穿生成未完成，请稍后重试。', diagnoseTryOnError('UPSTREAM_NETWORK_ERROR', 502));
      }
    } finally {
      if (activeTryOnSeqRef.current === reqSeq) {
        activeTryOnSeqRef.current = null;
      }
      if (tryOnAbortControllerRef.current === controller) {
        tryOnAbortControllerRef.current = null;
      }
      if (reqSeq === tryOnReqSeqRef.current) {
        setPlaceholderPreviewUrl(null);
        setIsGenerating(false);
      }
    }
  }

  async function handleSizeChartUpload(files: File[]) {
    const imgs = files.filter((f) => f.type.startsWith('image/')).slice(0, 4);
    if (imgs.length === 0) return;
    try {
      const urls: string[] = [];
      for (const f of imgs) {
        const processed = await processLocalGarmentScreenshot(f);
        urls.push(processed.dataUrl);
      }
      setSizeChartDataUrls(urls);
    } catch {
      showDiagnosisError('尺码表图片读取失败，请换一张 JPG/PNG/WebP 图片重试。', null);
    }
  }

  async function handleRunAnalyze() {
    const targetGarment = getPrimaryEquippedItem(equipped);
    if (!targetGarment) {
      showDiagnosisError('请先从左侧拖拽至少 1 件衣服到中间槽位框，再进行穿搭测评。', null);
      return;
    }

    const itemPriceEntries = equippedList
      .map(({ item }) => {
        if (skippedPriceIds[item.id]) return null;
        const raw = (slotPrices[item.id] ?? '').trim();
        if (!raw) return null;
        const num = Number(raw);
        if (!Number.isFinite(num) || num <= 0 || num > 100000) return Number.NaN;
        return Math.round(num * 100) / 100;
      });
    if (itemPriceEntries.some((v) => Number.isNaN(v))) {
      showDiagnosisError('请填写大于 0 且不超过 100000 的有效单品价格（或点击「跳过」）。', null);
      return;
    }
    const validPrices = itemPriceEntries.filter((v): v is number => typeof v === 'number');
    let parsedPriceCny: number | null =
      validPrices.length > 0
        ? Math.round(validPrices.reduce((sum, v) => sum + v, 0) * 100) / 100
        : null;
    if (parsedPriceCny === null && analyzePriceInput.trim()) {
      const numeric = Number(analyzePriceInput.trim());
      if (Number.isFinite(numeric) && numeric > 0 && numeric <= 100000) {
        parsedPriceCny = Math.round(numeric * 100) / 100;
      }
    }

    const extraOutfitUrls = equippedList
      .map((entry) => entry.item)
      .filter((item) => item.id !== targetGarment.id)
      .slice(0, 3)
      .map((item) => item.imageDataUrl);

    const reqSeq = ++analyzeReqSeqRef.current;
    setAnalyzing(true);
    try {
      const savedVlm = getUserByokKeys(userId).vlm;
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          garmentImageDataUrl: targetGarment.imageDataUrl,
          ...(extraOutfitUrls.length > 0 ? { outfitImageDataUrls: extraOutfitUrls } : {}),
          sizeChartImageDataUrl: sizeChartDataUrls[0] ?? null,
          sizeChartImageDataUrls: sizeChartDataUrls,
          priceCny: parsedPriceCny,
          ...(savedVlm
            ? { byokApiKey: savedVlm.apiKey, byokProvider: savedVlm.provider }
            : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
        analysis?: SerializedGarmentAnalysis;
      };
      if (destroyedRef.current || reqSeq !== analyzeReqSeqRef.current) return;

      if (!res.ok || !data.analysis) {
        showDiagnosisError(
          data.message ?? '穿搭测评未成功，请稍后重试。',
          diagnoseVlmError(data.error, res.status),
        );
        return;
      }

      const newAnalysisId = data.analysis.id;
      setAnalyses((prev) => [data.analysis!, ...prev.filter((a) => a.id !== newAnalysisId)]);
      router.refresh();
      pendingRecallAnalysisIdRef.current = null;
      setSelectedAnalysisId(newAnalysisId);
      setUnlinkedTryOnSelected(false);
      setSizeChartDataUrls([]);
      setAnalyzePriceInput(data.analysis.priceCny !== null ? String(data.analysis.priceCny) : '');

      // Always bind garmentId -> analysisId (clustering by garment).
      setGarmentToAnalysisMap((prev) => {
        const next = { ...prev, [targetGarment.id]: newAnalysisId };
        writeRecordMap(buildGarmentToAnalysisMapKey(userId), next);
        return next;
      });
      // Only bind currentLocalKey -> analysisId when the previewed try-on image actually belongs to targetGarment!
      if (
        currentLocalKey &&
        !showOriginalAvatar &&
        currentResultGarmentIdRef.current === targetGarment.id
      ) {
        setTryOnToAnalysisMap((prev) => {
          const next = { ...prev, [currentLocalKey]: newAnalysisId };
          writeRecordMap(buildTryOnToAnalysisMapKey(userId), next);
          return next;
        });
        setAnalysisTryOnMap((prev) => {
          const next = { ...prev, [newAnalysisId]: currentLocalKey };
          writeAnalysisTryOnMap(userId, next);
          return next;
        });
      }
    } catch {
      if (reqSeq === analyzeReqSeqRef.current) {
        showDiagnosisError('网络异常，穿搭测评未完成。', diagnoseVlmError('UPSTREAM_NETWORK_ERROR', 502));
      }
    } finally {
      if (reqSeq === analyzeReqSeqRef.current) {
        setAnalyzing(false);
      }
    }
  }

  async function handleConfirmSaveLook() {
    if (!resultImageUrl || destroyedRef.current) return;
    setSavingLook(true);
    try {
      const primaryAtSave = getPrimaryEquippedItem(equipped);
      const imageMatchesEquipped = Boolean(
        primaryAtSave && currentResultGarmentIdRef.current === primaryAtSave.id,
      );

      let localKey = currentLocalKey;
      const slotsSummary: Record<string, { label: string; analysisId: string | null }> = {};

      if (imageMatchesEquipped) {
        // Current previewed image belongs directly to the equipped slots.
        if (!localKey) {
          const blob = await dataUrlToBlob(resultImageUrl);
          if (destroyedRef.current) return;
          const saved = await saveLocalTryOnResult(userId, {
            signature: `studio-${Date.now()}`,
            blob,
            providerLabel:
              lastTryOnProviderLabelRef.current ?? formatTryOnModelLabel(defaultTryOnProvider),
            slotSummary: saveTitle.trim() || '试穿搭配',
          });
          if (destroyedRef.current) return;
          localKey = saved.key;
          setCurrentLocalKey(saved.key);
          setLocalTryOnRecords((prev) => [
            { rec: saved, dataUrl: resultImageUrl },
            ...prev.filter((x) => x.rec.key !== saved.key),
          ]);
        }
        for (const { slot, item } of equippedList) {
          const apiKey = mapStudioSlotToApiSlot(slot.key);
          slotsSummary[apiKey] = {
            label: item.name.slice(0, 60),
            analysisId: resolveValidAnalysisIdForGarment(item),
          };
        }
      } else {
        // Viewing a historical try-on image that does not match the currently equipped slots:
        // Never duplicate the blob or bind it to the wrong equipped garment!
        if (!localKey) {
          showDiagnosisError('当前展示图片与右侧槽位单品不匹配，请先点击「生成试穿效果」或点选下方历史试穿图后再保存。', null);
          return;
        }
        const matchedRec = localTryOnRecords.find((x) => x.rec.key === localKey)?.rec;
        const linkedAnalysisId = matchedRec ? findAnalysisIdForTryOnRecord(matchedRec) : null;
        slotsSummary.top = {
          label: (matchedRec?.slotSummary || saveTitle.trim() || '历史试穿搭配').slice(0, 60),
          analysisId: linkedAnalysisId,
        };
      }

      const res = await fetch('/api/looks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: saveTitle.trim() || '我的试穿搭配',
          localImageKey: localKey,
          slots: slotsSummary,
          platformTag: savePlatform || null,
          priceCny: savePrice.trim() ? Number(savePrice.trim()) : null,
          pkGroupName: saveGroup.trim() || null,
        }),
      });
      if (destroyedRef.current) return;
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        look?: SerializedTryOnLook;
      };
      if (!res.ok || !data.ok) {
        showDiagnosisError(data.message ?? '保存到试衣库失败。', null);
        return;
      }
      if (data.look) {
        const savedLook = data.look;
        setLooks((prev) => [savedLook, ...prev.filter((l) => l.id !== savedLook.id)]);
      }
      router.refresh();
      setShowSaveModal(false);
      setSavePrice('');
      setSaveGroup('');
      setSaveNotice('已保存到跨平台 PK 对比板！');
    } catch {
      showDiagnosisError('保存失败，请检查存储权限或网络。', null);
    } finally {
      setSavingLook(false);
    }
  }

  async function handleDeleteHistoryTryOn(rec: LocalResultRecord) {
    if (destroyedRef.current || deletingTryOnKey) return;
    setDeletingTryOnKey(rec.key);
    try {
      // 1. Remove any matching saved PK looks on the server first.
      const matchingLooks = looks.filter((l) => l.localImageKey === rec.key);
      const deletedLookIds: string[] = [];
      for (const look of matchingLooks) {
        const res = await fetch(`/api/looks/${encodeURIComponent(look.id)}`, {
          method: 'DELETE',
        });
        if (destroyedRef.current) return;
        if (!res.ok && res.status !== 404) {
          const errData = (await res.json().catch(() => ({}))) as { message?: string };
          showDiagnosisError(errData.message ?? '删除对应试穿记录失败，请稍后重试。', null);
          return;
        }
        deletedLookIds.push(look.id);
      }

      // 2. Delete the local try-on image blob from IndexedDB.
      await deleteLocalTryOnResult(userId, rec.key);
      if (destroyedRef.current) return;

      // 3. Remove from UI lists and clear stale analysis mappings.
      if (deletedLookIds.length > 0) {
        const idSet = new Set(deletedLookIds);
        setLooks((prev) => prev.filter((l) => !idSet.has(l.id)));
        router.refresh();
      }
      setLocalTryOnRecords((prev) => prev.filter((x) => x.rec.key !== rec.key));

      setTryOnToAnalysisMap((prev) => {
        if (!(rec.key in prev)) return prev;
        const next = { ...prev };
        delete next[rec.key];
        writeRecordMap(buildTryOnToAnalysisMapKey(userId), next);
        return next;
      });
      setAnalysisTryOnMap((prev) => {
        let changed = false;
        const next: Record<string, string> = {};
        for (const [analysisId, mappedKey] of Object.entries(prev)) {
          if (mappedKey === rec.key) {
            changed = true;
          } else {
            next[analysisId] = mappedKey;
          }
        }
        if (changed) writeAnalysisTryOnMap(userId, next);
        return changed ? next : prev;
      });

      // 4. If the deleted image was currently displayed on stage, clear it cleanly.
      if (currentLocalKey === rec.key) {
        invalidateInFlightInteractions();
        pendingRecallAnalysisIdRef.current = null;
        currentResultGarmentIdRef.current = null;
        setResultImageUrl(null);
        setCurrentLocalKey(null);
        setShowOriginalAvatar(false);
        setUnlinkedTryOnSelected(true);
      }
    } catch {
      if (!destroyedRef.current) {
        showDiagnosisError('删除试穿图失败，请检查网络或浏览器存储权限。', null);
      }
    } finally {
      if (!destroyedRef.current) {
        setDeletingTryOnKey(null);
      }
    }
  }

  return (
    <section
      tabIndex={-1}
      onPaste={handleGlobalPaste}
      className="grid min-h-[600px] gap-3 rounded-2xl border border-zinc-200/90 bg-[#f6f3ee] p-3 outline-none sm:gap-4 sm:rounded-3xl sm:p-5 lg:min-h-[calc(100vh-125px)] lg:grid-cols-12"
    >
      {/* Mobile-only 3-panel switcher */}
      <div
        role="tablist"
        aria-label="工作台面板切换"
        className="grid grid-cols-3 gap-1.5 rounded-2xl border border-zinc-200 bg-white/95 p-1.5 shadow-xs lg:hidden"
      >
        {(
          [
            {
              key: 'wardrobe' as const,
              label: '选衣上传',
              badge: filteredItems.length > 0 ? `${filteredItems.length}` : null,
              badgeClass: 'bg-zinc-200 text-zinc-700',
            },
            {
              key: 'stage' as const,
              label: '试穿舞台',
              badge: equippedList.length > 0 ? `${equippedList.length}` : null,
              badgeClass: 'bg-[#5c7da8] text-white',
            },
            {
              key: 'report' as const,
              label: '穿搭测评',
              badge: null,
              badgeClass: 'bg-emerald-100 text-emerald-800',
            },
          ] as const
        ).map((tab) => {
          const isActive = mobilePanel === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setMobilePanel(tab.key)}
              className={`flex min-h-[40px] items-center justify-center gap-1 rounded-xl px-2 py-2 text-xs font-semibold transition ${
                isActive
                  ? 'bg-[#5c7da8] text-white shadow-xs'
                  : 'text-zinc-600 hover:bg-zinc-100'
              }`}
            >
              <span>{tab.label}</span>
              {tab.badge ? (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                    isActive ? 'bg-white/25 text-white' : tab.badgeClass
                  }`}
                >
                  {tab.badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Non-blocking background generation floating pill */}
      {isGenerating ? (
        <button
          type="button"
          onClick={() => setMobilePanel('stage')}
          className="fixed bottom-4 right-4 z-40 flex items-center gap-2 rounded-full border border-[#c9d7ea] bg-zinc-900/90 px-4 py-2 text-xs font-semibold text-white shadow-lg backdrop-blur-xs transition hover:bg-zinc-800"
        >
          <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" aria-hidden="true" />
          <span className="tabular-nums">
            试穿渲染中 · {(generatingElapsedMs / 1000).toFixed(1)}s
          </span>
        </button>
      ) : bgDoneNotice && mobilePanel !== 'stage' ? (
        <button
          type="button"
          onClick={() => {
            setBgDoneNotice(false);
            setMobilePanel('stage');
          }}
          className="fixed bottom-4 right-4 z-40 flex items-center gap-2 rounded-full border border-emerald-300 bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-lg transition hover:bg-emerald-700"
        >
          <span>试穿图已生成 · 点击查看 →</span>
        </button>
      ) : null}

      {/* ==================== LEFT COLUMN: 单品库 ==================== */}
      <aside
        className={`${
          mobilePanel === 'wardrobe' ? 'flex' : 'hidden'
        } flex-col rounded-2xl border border-zinc-200 bg-white p-3.5 shadow-xs sm:p-4 lg:col-span-3 lg:flex`}
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-zinc-900">我的待试单品</h2>
          <span className="text-sm text-zinc-400">{filteredItems.length} 件</span>
        </div>

        {/* Category Tabs */}
        <div className="mt-3 flex flex-wrap gap-1.5 border-b border-zinc-100 pb-3">
          {CATEGORY_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`rounded-full px-3 py-1 text-sm font-medium transition ${
                activeTab === tab.key
                  ? 'bg-[#5c7da8] text-white shadow-xs'
                  : 'bg-[#f1f4f9] text-zinc-600 hover:bg-[#e5ecf5]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Upload + Paste actions */}
        <div className="mt-3 flex gap-2">
          <label className="min-h-[42px] flex flex-1 cursor-pointer items-center justify-center rounded-xl bg-[#5c7da8] px-3 py-2 text-center text-xs font-semibold text-white shadow-xs transition hover:bg-[#4b6a94] sm:text-sm">
            <span className="sm:hidden">{uploadingFiles ? '读取中...' : '相册选截屏 / 拍图上传'}</span>
            <span className="hidden sm:inline">{uploadingFiles ? '读取中...' : '批量上传相册/文件'}</span>
            <input
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp"
              className="sr-only"
              onChange={(e) => {
                const list = Array.from(e.target.files ?? []);
                e.target.value = '';
                void ingestGarmentFiles(list);
              }}
            />
          </label>
          <button
            type="button"
            onClick={() => void handlePasteButton()}
            className="min-h-[42px] shrink-0 rounded-xl border border-orange-300 bg-orange-50 px-3 py-2 text-xs font-semibold text-orange-800 transition hover:bg-orange-100 sm:px-3.5 sm:text-sm"
          >
            粘贴截图
          </button>
        </div>
        <p className="mt-2 text-xs text-zinc-500">
          <span className="hidden sm:inline">
            支持直接 Ctrl+V 粘贴；拖动卡片到中间右侧槽位框（或点击快速上身）
          </span>
          <span className="sm:hidden">点选相册截屏或拍图上传，点击卡片即可快速上身</span>
        </p>

        {/* Draggable garment cards grid */}
        <div className="mt-3 grid max-h-[760px] grid-cols-2 content-start auto-rows-max gap-3 overflow-y-auto pr-0.5">
          {activeTab === 'daily' && initialWardrobeItems.length === 0 ? (
            <div className="col-span-2 flex flex-col items-center justify-center rounded-xl border border-dashed border-zinc-200 bg-zinc-50 px-3 py-10 text-center text-[11px] text-zinc-400">
              <span>尚未录入常穿衣橱</span>
              <Link href="/profile" className="mt-1.5 font-semibold text-orange-700 underline">
                去「身材与衣橱记忆」添加 →
              </Link>
            </div>
          ) : activeTab === 'daily' ? (
            initialWardrobeItems.map((wItem) => {
              const imgUrl = wardrobeThumbs[wItem.id];
              const slotCat = mapWardrobeCategoryToStudioSlot(wItem.category);
              const cardObj: LibraryGarment | null = imgUrl
                ? {
                    id: `daily-${wItem.id}`,
                    category: slotCat,
                    name: wItem.name,
                    imageDataUrl: imgUrl,
                    createdAt: 0,
                    isDailyWardrobe: true,
                  }
                : null;
              return (
                <div
                  key={wItem.id}
                  draggable={Boolean(cardObj)}
                  onDragStart={(e) => {
                    if (!cardObj) return;
                    setDraggingGarmentId(cardObj.id);
                    e.dataTransfer.setData('text/fitcheck-garment-id', cardObj.id);
                  }}
                  onDragEnd={() => {
                    setDraggingGarmentId(null);
                    setDragOverSlot(null);
                  }}
                  onClick={() => {
                    if (cardObj) {
                      const nextEquipped = { ...equipped, [cardObj.category]: cardObj };
                      setEquipped(nextEquipped);
                      syncRightPanelToEquipped(nextEquipped);
                    }
                  }}
                  className={`group relative overflow-hidden rounded-xl border border-zinc-200/80 bg-white transition ${
                    cardObj
                      ? 'cursor-grab hover:border-zinc-400 active:cursor-grabbing'
                      : ''
                  }`}
                >
                  {imgUrl ? (
                    <div className="flex aspect-[4/5] w-full items-center justify-center bg-white p-2.5">
                      <img
                        src={imgUrl}
                        alt={wItem.name}
                        draggable={false}
                        className="h-full w-full object-contain"
                      />
                    </div>
                  ) : (
                    <label className="flex aspect-[4/5] w-full cursor-pointer flex-col items-center justify-center gap-1 bg-zinc-50/70 px-2 text-center text-[11px] text-zinc-500 hover:bg-amber-50/50">
                      <span className="font-semibold text-orange-700">+ 上传图片</span>
                      <span className="text-[10px] text-zinc-400">仅存本机浏览器</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = '';
                          if (!file) return;
                          void (async () => {
                            try {
                              const processed = await processLocalWardrobeThumbnail(file);
                              const saved = await saveLocalGarmentThumb(
                                userId,
                                wItem.id,
                                processed.blob,
                              );
                              const url = await blobToDataUrl(saved.blob);
                              setWardrobeThumbs((prev) => ({ ...prev, [wItem.id]: url }));
                            } catch {
                              showDiagnosisError('上传日常单品图片失败，请换一张 JPG/PNG/WebP 图片重试。', null);
                            }
                          })();
                        }}
                      />
                    </label>
                  )}
                  <div className="px-2.5 pb-3 pt-1.5">
                    <div className="flex items-end justify-between gap-1.5">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[11px] font-medium tracking-wide text-zinc-400">
                          日常 · {wItem.color}
                        </div>
                        <div className="mt-0.5 truncate text-sm font-medium leading-snug text-zinc-900">
                          {wItem.name}
                        </div>
                      </div>
                      {cardObj ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const nextEquipped = { ...equipped, [cardObj.category]: cardObj };
                            setEquipped(nextEquipped);
                            syncRightPanelToEquipped(nextEquipped);
                            setMobilePanel('stage');
                          }}
                          className={`lg:hidden shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                            equipped[cardObj.category]?.id === cardObj.id
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-[#5c7da8] text-white shadow-xs active:bg-[#4b6a94]'
                          }`}
                        >
                          {equipped[cardObj.category]?.id === cardObj.id ? '已上身' : '试穿'}
                        </button>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })
          ) : filteredItems.length === 0 ? (
            <div className="col-span-2 flex flex-col items-center justify-center rounded-xl border border-dashed border-zinc-200 bg-zinc-50 px-3 py-10 text-center text-[11px] text-zinc-400">
              <span>当前分类暂无单品</span>
              <span className="mt-1">上传或 Ctrl+V 粘贴商品截图</span>
            </div>
          ) : (
            filteredItems.map((item) => {
              const isSkipped = Boolean(skippedPriceIds[item.id]);
              const rawSlotPrice = slotPrices[item.id];
              const parsedSlotPrice = rawSlotPrice !== undefined ? Number(rawSlotPrice) : NaN;
              const linkedAnalysisId = item.id.startsWith('analysis-')
                ? item.id.slice('analysis-'.length)
                : garmentToAnalysisMap[item.id];
              const linkedAnalysis = linkedAnalysisId
                ? analyses.find((a) => a.id === linkedAnalysisId)
                : undefined;
              const linkedPrice =
                !isSkipped &&
                typeof linkedAnalysis?.priceCny === 'number' &&
                linkedAnalysis.priceCny > 0
                  ? linkedAnalysis.priceCny
                  : null;
              const knownPriceYuan = isSkipped
                ? null
                : Number.isFinite(parsedSlotPrice) && parsedSlotPrice > 0
                  ? parsedSlotPrice
                  : linkedPrice;

              return (
              <div
                key={item.id}
                draggable
                onDragStart={(e) => {
                  setDraggingGarmentId(item.id);
                  e.dataTransfer.setData('text/fitcheck-garment-id', item.id);
                }}
                onDragEnd={() => {
                  setDraggingGarmentId(null);
                  setDragOverSlot(null);
                }}
                onClick={() => {
                  const nextEquipped = { ...equipped, [item.category]: item };
                  setEquipped(nextEquipped);
                  syncRightPanelToEquipped(nextEquipped);
                }}
                className="group relative cursor-grab overflow-hidden rounded-xl border border-zinc-200/80 bg-white transition hover:border-zinc-400 active:cursor-grabbing"
              >
                <button
                  type="button"
                  aria-label="删除单品"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (item.id.startsWith('analysis-')) {
                      void deleteLocalGarmentThumb(
                        userId,
                        `analysis:${item.id.slice('analysis-'.length)}`,
                      ).catch(() => {});
                    } else {
                      void deleteLocalGarmentThumb(userId, `studio:${item.id}`).catch(() => {});
                    }
                    setLibraryItems((prev) => {
                      const next = prev.filter((x) => x.id !== item.id);
                      writeStudioGarmentsMeta(
                        userId,
                        next
                          .filter((it) => !it.id.startsWith('analysis-'))
                          .map((it) => ({
                            id: it.id,
                            category: it.category,
                            name: it.name,
                            createdAt: it.createdAt,
                          })),
                      );
                      return next;
                    });
                    const nextEquipped = { ...equipped };
                    let removedEquipped = false;
                    for (const key of Object.keys(nextEquipped) as StudioSlotKey[]) {
                      if (nextEquipped[key]?.id === item.id) {
                        delete nextEquipped[key];
                        removedEquipped = true;
                      }
                    }
                    if (removedEquipped) {
                      setEquipped(nextEquipped);
                      syncRightPanelToEquipped(nextEquipped);
                    }
                  }}
                  className="absolute right-1 top-1 z-10 flex h-6 w-6 items-center justify-center rounded-full bg-zinc-900/75 text-xs text-white sm:hidden sm:h-5 sm:w-5 sm:text-[10px] sm:group-hover:flex"
                >
                  ×
                </button>
                <div className="flex aspect-[4/5] w-full items-center justify-center bg-white p-2.5">
                  <img
                    src={item.imageDataUrl}
                    alt={item.name}
                    draggable={false}
                    className="h-full w-full object-contain"
                  />
                </div>
                <div className="px-2.5 pb-3 pt-1.5">
                  <div className="flex items-end justify-between gap-1.5">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[11px] font-medium tracking-wide text-zinc-400">
                        {CATEGORY_TABS.find((t) => t.key === item.category)?.label}
                      </div>
                      <div className="mt-0.5 truncate text-sm font-medium leading-snug text-zinc-900">
                        {item.name}
                      </div>
                      {knownPriceYuan !== null ? (
                        <div className="mt-1 text-sm font-bold tabular-nums text-zinc-900">
                          ¥{knownPriceYuan}
                        </div>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        const nextEquipped = { ...equipped, [item.category]: item };
                        setEquipped(nextEquipped);
                        syncRightPanelToEquipped(nextEquipped);
                        setMobilePanel('stage');
                      }}
                      className={`lg:hidden shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                        equipped[item.category]?.id === item.id
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-[#5c7da8] text-white shadow-xs active:bg-[#4b6a94]'
                      }`}
                    >
                      {equipped[item.category]?.id === item.id ? '已上身' : '试穿'}
                    </button>
                  </div>
                </div>
              </div>
              );
            })
          )}
        </div>
      </aside>

      {/* ==================== CENTER COLUMN: 试衣舞台 + 右侧竖排槽位 ==================== */}
      <div
        className={`${
          mobilePanel === 'stage' ? 'flex' : 'hidden'
        } flex-col rounded-2xl border border-zinc-200 bg-white p-3.5 shadow-xs sm:p-4 lg:col-span-5 lg:flex`}
      >
        {/* Top status pill */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="rounded-full border border-[#c9d7ea] bg-[#edf2f9] px-3 py-1 text-[11px] font-semibold text-[#3b5577]">
            {isGenerating
              ? `试穿渲染中 · ${(generatingElapsedMs / 1000).toFixed(1)}s`
              : equippedList.length > 0
                ? `正在试穿 · 已选 ${equippedList.length} 件单品`
                : '默认展示 · 专属试衣形象'}
          </span>
          <div className="flex items-center gap-2 text-[11px]">
            {lastTryOnElapsedMs !== null && !isGenerating ? (
              <span
                title={lastTryOnTimings ? formatTryOnTimingsTooltip(lastTryOnTimings) : undefined}
                className={`rounded-full bg-zinc-100 px-2.5 py-0.5 tabular-nums font-medium text-zinc-600 ${
                  lastTryOnTimings ? 'cursor-help' : ''
                }`}
              >
                本次耗时 {(lastTryOnElapsedMs / 1000).toFixed(1)}s
              </span>
            ) : null}
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 font-semibold text-amber-900">
              今日免费 {dailyRemaining}/{dailyFreeLimit}
            </span>
            <Link href="/profile" className="text-zinc-500 hover:text-zinc-900 hover:underline">
              改默认形象
            </Link>
          </div>
        </div>

        {/* Main stage + Left quick toolbar (MIRRA style) + Right vertical dropzone slots */}
        <div className="flex flex-1 flex-col gap-2.5 sm:flex-row sm:gap-3">
          {/* Left vertical icon toolbar (horizontal row below canvas on mobile) */}
          <div
            className="order-2 flex w-full shrink-0 flex-row items-center justify-center gap-2.5 sm:order-1 sm:w-11 sm:flex-col sm:justify-center"
            aria-label="图像快捷工具栏"
          >
            <button
              type="button"
              disabled={!displayedStageUrl}
              onClick={() => {
                setZoomScale(1);
                setShowZoomModal(true);
              }}
              title="放大查看穿搭图"
              aria-label="放大查看穿搭图"
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-600 shadow-xs transition hover:border-[#8fa9c9] hover:bg-[#edf2f9] hover:text-[#3b5577] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-5 w-5"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7" />
                <line x1="20" y1="20" x2="16.2" y2="16.2" />
                <line x1="11" y1="8" x2="11" y2="14" />
                <line x1="8" y1="11" x2="14" y2="11" />
              </svg>
            </button>

            <button
              type="button"
              disabled={!displayedStageUrl}
              onClick={() => setShowPosterModal(true)}
              title="导出穿搭海报"
              aria-label="导出穿搭海报"
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-600 shadow-xs transition hover:border-[#8fa9c9] hover:bg-[#edf2f9] hover:text-[#3b5577] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-5 w-5"
                aria-hidden="true"
              >
                <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
                <circle cx="12" cy="13" r="4" />
              </svg>
            </button>
          </div>

          {/* Preview Canvas */}
          <div className="order-1 relative flex min-h-[360px] flex-1 items-center justify-center overflow-hidden rounded-2xl border border-zinc-200 bg-[#f2efea] p-3 sm:order-2 sm:min-h-[540px] lg:min-h-[620px]">
            {isGenerating && placeholderPreviewUrl ? (
              <img
                src={placeholderPreviewUrl}
                alt="AI 渲染中 · 本地构图预览"
                className="max-h-[460px] w-auto max-w-full rounded-xl object-contain opacity-85 transition-opacity duration-300 sm:max-h-[700px]"
              />
            ) : displayedStageUrl ? (
              <img
                src={displayedStageUrl}
                alt={resultImageUrl && !showOriginalAvatar ? '试穿成片效果' : '专属试衣形象'}
                className="max-h-[460px] w-auto max-w-full rounded-xl object-contain transition-opacity duration-300 sm:max-h-[700px]"
              />
            ) : (
              <div className="px-6 text-center text-xs text-zinc-500">
                <p className="font-semibold text-zinc-700">尚未设置专属试衣形象</p>
                <p className="mt-1 text-[11px] text-zinc-400">
                  前往「身材与衣橱记忆」上传个人全身照，或点下方临时上传
                </p>
              </div>
            )}

            {/* Frosted shimmer/scan overlay + 3-stage progress bar while AI try-on is running */}
            {isGenerating
              ? (() => {
                  const stage = getTryOnProgressStage(generatingElapsedMs);
                  return (
                    <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center bg-white/35 px-4 backdrop-blur-[1.5px]">
                      <div className="w-full max-w-[280px] space-y-2.5 rounded-2xl border border-white/80 bg-white/90 p-3.5 shadow-lg backdrop-blur-xs">
                        <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-zinc-900">
                          <span className="flex items-center gap-1.5">
                            <span
                              className="h-2 w-2 animate-pulse rounded-full bg-[#5c7da8]"
                              aria-hidden="true"
                            />
                            AI 渲染中 · 本地构图预览
                          </span>
                          <span className="tabular-nums text-zinc-500">
                            {(generatingElapsedMs / 1000).toFixed(1)}s
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-200/80">
                          <div
                            className="h-full rounded-full bg-[#5c7da8] transition-all duration-150"
                            style={{ width: `${stage.percent}%` }}
                          />
                        </div>
                        <div className="text-[11px] font-medium text-zinc-600">{stage.label}</div>
                      </div>
                    </div>
                  );
                })()
              : null}

            {/* Quick toggle original / result */}
            {resultImageUrl ? (
              <div className="absolute right-2.5 top-2.5 flex rounded-full border border-zinc-200 bg-white/90 p-0.5 text-[10px] font-semibold shadow-xs">
                <button
                  type="button"
                  onClick={() => setShowOriginalAvatar(false)}
                  className={`rounded-full px-2.5 py-1 ${
                    !showOriginalAvatar ? 'bg-[#5c7da8] text-white' : 'text-zinc-600'
                  }`}
                >
                  试穿效果
                </button>
                <button
                  type="button"
                  onClick={() => setShowOriginalAvatar(true)}
                  className={`rounded-full px-2.5 py-1 ${
                    showOriginalAvatar ? 'bg-[#5c7da8] text-white' : 'text-zinc-600'
                  }`}
                >
                  原形象
                </button>
              </div>
            ) : null}

            {/* Bottom floating hint */}
            <div className="absolute bottom-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2 rounded-full bg-white/85 px-3 py-1.5 text-[10px] text-zinc-600 shadow-xs backdrop-blur-xs">
              <span className="hidden truncate sm:inline">拖拽左侧单品到右侧框内，再点下方按钮生成试穿</span>
              <span className="truncate sm:hidden">点选单品上身，再点下方生成试穿</span>
              <label className="shrink-0 cursor-pointer font-semibold text-orange-700 hover:underline">
                临时换人
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="sr-only"
                  onChange={(e) => void handleTempAvatarUpload(e.target.files?.[0])}
                />
              </label>
            </div>
          </div>

          {/* Vertical Slot Boxes (4-column horizontal grid on mobile < sm) */}
          <div className="order-3 grid grid-cols-4 gap-2 sm:flex sm:w-20 sm:shrink-0 sm:flex-col sm:justify-between">
            {STUDIO_SLOTS.map((slot) => {
              const item = equipped[slot.key];
              const isOver = dragOverSlot === slot.key;
              return (
                <div
                  key={slot.key}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverSlot(slot.key);
                  }}
                  onDragLeave={() => setDragOverSlot(null)}
                  onDrop={(e) => handleDropOnSlot(slot.key, e)}
                  className={`relative flex min-h-[68px] flex-col items-center justify-center rounded-xl border-2 p-1 text-center transition sm:min-h-0 sm:flex-1 ${
                    isOver
                      ? 'border-orange-500 bg-orange-50 ring-2 ring-orange-200'
                      : item
                        ? 'border-[#5c7da8] bg-white shadow-xs'
                        : 'border-dashed border-zinc-300 bg-zinc-50 hover:border-[#8fa9c9]'
                  }`}
                >
                  {item ? (
                    <>
                      <button
                        type="button"
                        aria-label={`移除${slot.label}`}
                        onClick={() => {
                          const nextEquipped = { ...equipped };
                          delete nextEquipped[slot.key];
                          setEquipped(nextEquipped);
                          syncRightPanelToEquipped(nextEquipped);
                        }}
                        className="absolute -right-1.5 -top-1.5 z-10 flex h-4 w-4 items-center justify-center rounded-full bg-[#5c7da8] text-[9px] text-white shadow-xs hover:bg-[#4b6a94]"
                      >
                        ×
                      </button>
                      <img
                        src={item.imageDataUrl}
                        alt={item.name}
                        className="h-12 w-full object-contain"
                      />
                      <span className="mt-0.5 text-[10px] font-semibold text-zinc-700">
                        {slot.short}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="text-sm font-light text-zinc-400">+</span>
                      <span className="text-[10px] font-medium text-zinc-500">{slot.short}</span>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {byokNotice ? (
          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
            {byokNotice}
          </div>
        ) : null}

        {saveNotice ? (
          <div className="mt-3 flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-900">
            <span>{saveNotice}</span>
            <Link href="/compare" className="font-semibold underline">
              去 PK 对比板 →
            </Link>
          </div>
        ) : null}

        {/* Bottom primary actions */}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <div
            role="radiogroup"
            aria-label="试穿速度与画质模式"
            className="inline-flex shrink-0 items-center rounded-xl border border-zinc-200 bg-zinc-100/90 p-0.5 text-[11px]"
          >
            <button
              type="button"
              role="radio"
              aria-checked={speedMode === 'fast'}
              disabled={isGenerating}
              title="优先极速模型"
              onClick={() => setSpeedMode('fast')}
              className={`rounded-lg px-2.5 py-1.5 font-semibold transition disabled:cursor-not-allowed disabled:opacity-60 ${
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
              className={`rounded-lg px-2.5 py-1.5 font-semibold transition disabled:cursor-not-allowed disabled:opacity-60 ${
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
            onClick={() => void handleGenerateTryOn()}
            className="flex-1 rounded-xl bg-[#5c7da8] py-2.5 text-xs font-semibold text-white shadow-xs transition hover:bg-[#4b6a94] disabled:opacity-50"
          >
            {isGenerating
              ? `渲染中 ${(generatingElapsedMs / 1000).toFixed(1)}s...`
              : '生成试穿效果'}
          </button>
          {resultImageUrl ? (
            <button
              type="button"
              onClick={() => {
                setSaveTitle(equippedList.map((e) => e.item.name).join(' + ').slice(0, 60));
                setShowSaveModal(true);
              }}
              className="rounded-xl border border-orange-300 bg-orange-50 px-4 py-2.5 text-xs font-semibold text-orange-800 hover:bg-orange-100"
            >
              保存到 PK 对比
            </button>
          ) : null}
          {savedDefaultAvatarUrl && avatarDataUrl !== savedDefaultAvatarUrl ? (
            <button
              type="button"
              onClick={() => {
                userOverrodeAvatarRef.current = false;
                setAvatarDataUrl(savedDefaultAvatarUrl);
              }}
              className="rounded-xl border border-zinc-300 bg-white px-3 py-2.5 text-xs text-zinc-700 hover:bg-zinc-50"
            >
              恢复默认
            </button>
          ) : null}
        </div>

        {/* Persisted local try-on thumbnail strip — every generated image stays right here for instant 1-click preview */}
        {localTryOnRecords.length > 0 ? (
          <div className="mt-3 border-t border-zinc-100 pt-2.5">
            <div className="mb-1.5 flex items-center justify-between text-[11px]">
              <span className="font-semibold text-zinc-700">
                已保存的历史试穿图
              </span>
              <span className="text-zinc-400">共 {localTryOnRecords.length} 张 · 点击秒开</span>
            </div>
            <div className="flex gap-2 overflow-x-auto pb-1 pt-1">
              {localTryOnRecords.map(({ rec, dataUrl }) => {
                const isActive = currentLocalKey === rec.key && !showOriginalAvatar;
                const isDeletingThis = deletingTryOnKey === rec.key;
                return (
                  <div
                    key={rec.key}
                    className={`group relative h-20 w-16 shrink-0 rounded-lg border-2 bg-zinc-50 transition ${
                      isActive
                        ? 'border-[#5c7da8] ring-2 ring-[#c9d7ea]'
                        : 'border-zinc-200 hover:border-[#8fa9c9]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        invalidateInFlightInteractions();
                        setResultImageUrl(dataUrl);
                        setCurrentLocalKey(rec.key);
                        setShowOriginalAvatar(false);
                        currentResultGarmentIdRef.current = null;
                        // Restore slots & per-slot prices linked with this clicked try-on image.
                        const savedSnap = tryOnSnapshotMap[rec.key];
                        if (savedSnap) {
                          const lookup = new Map<string, LibraryGarment>();
                          for (const g of libraryItems) lookup.set(g.id, g);
                          for (const g of dailyWardrobeCards) lookup.set(g.id, g);
                          const restoredEquipped: Partial<Record<StudioSlotKey, LibraryGarment>> = {};
                          for (const slotDef of STUDIO_SLOTS) {
                            const meta = savedSnap.slots[slotDef.key];
                            if (!meta) continue;
                            const found = lookup.get(meta.id);
                            if (found) {
                              restoredEquipped[slotDef.key] = found;
                            }
                          }
                          setEquipped(restoredEquipped);
                          setSlotPrices({ ...savedSnap.prices });
                          setSkippedPriceIds({ ...savedSnap.skipped });
                        } else {
                          // Legacy history image created before snapshot tracking: clear stale slots/prices.
                          setEquipped({});
                          setSlotPrices({});
                          setSkippedPriceIds({});
                        }
                        // Sync right-hand YOUR LOOK panel to the analysis linked with this clicked try-on image.
                        const linkedId = findAnalysisIdForTryOnRecord(rec);
                        if (linkedId) {
                          pendingRecallAnalysisIdRef.current = null;
                          setUnlinkedTryOnSelected(false);
                          setSelectedAnalysisId(linkedId);
                        } else {
                          pendingRecallAnalysisIdRef.current = null;
                          setUnlinkedTryOnSelected(true);
                        }
                      }}
                      title={rec.slotSummary || '历史试穿图'}
                      className="h-full w-full overflow-hidden rounded-[6px]"
                    >
                      <img
                        src={dataUrl}
                        alt={rec.slotSummary || '历史试穿图'}
                        className="h-full w-full object-contain"
                      />
                    </button>
                    <button
                      type="button"
                      aria-label="删除试穿图及对应数据"
                      title="删除试穿图及对应数据"
                      disabled={Boolean(deletingTryOnKey)}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteHistoryTryOn(rec);
                      }}
                      className="absolute right-0.5 top-0.5 z-10 flex h-5 w-5 items-center justify-center rounded-full bg-zinc-900/80 text-xs leading-none text-white shadow-xs transition hover:bg-red-600 disabled:opacity-50 sm:h-4 sm:w-4 sm:text-[10px]"
                    >
                      {isDeletingThis ? '…' : '×'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>

      {/* ==================== RIGHT COLUMN: YOUR LOOK (Clean Editorial Style) ==================== */}
      <aside
        className={`${
          mobilePanel === 'report' ? 'flex' : 'hidden'
        } flex-col rounded-2xl border border-zinc-200/80 bg-white p-4 sm:p-5 lg:col-span-4 lg:flex`}
      >
        {(() => {
          const totalEnteredPrice = equippedList.reduce((sum, { item }) => {
            if (skippedPriceIds[item.id]) return sum;
            const raw = (slotPrices[item.id] ?? '').trim();
            const num = Number(raw);
            return raw && Number.isFinite(num) && num > 0 ? sum + num : sum;
          }, 0);
          const displayPrice =
            totalEnteredPrice > 0
              ? Math.round(totalEnteredPrice * 100) / 100
              : !unlinkedTryOnSelected && activeAnalysis?.priceCny
                ? activeAnalysis.priceCny
                : null;
          const missingSlotLabels = STUDIO_SLOTS.filter((s) => !equipped[s.key]).map((s) => s.label);
          const filledSegments = Math.min(4, Math.max(0, Math.round((completenessPct / 100) * 4)));
          const breakdownItems = activeAnalysis?.fitReport.scoreBreakdown?.items ?? [];
          const findScore = (k: string) => breakdownItems.find((item) => item.key === k)?.score ?? null;
          const stylePct = findScore('style');
          const fitPct = findScore('fit');
          const fabricPct = findScore('fabric');
          const warmthPct = findScore('warmth');
          const fabricWarmthPct =
            fabricPct !== null && warmthPct !== null
              ? Math.round((fabricPct + warmthPct) / 2)
              : (fabricPct ?? warmthPct);
          const sizeRecommended = activeAnalysis?.fitReport.recommendedSize;
          const sizeRisky =
            sizeRecommended === '无合适尺码' || (fitPct !== null && fitPct < 65);
          const sizeDisplayPct =
            sizeRecommended && sizeRecommended !== '无合适尺码' ? 100 : fitPct;

          const coreIndicators: Array<{
            key: string;
            label: string;
            sub: string;
            valueText: string;
            ok: boolean;
          }> = [];
          if (activeAnalysis && !unlinkedTryOnSelected) {
            coreIndicators.push({
              key: 'size',
              label: '符合你的尺码',
              sub: sizeRecommended ? `推荐 ${sizeRecommended}` : '基于版型估算',
              valueText: sizeDisplayPct !== null ? `${sizeDisplayPct}%` : '—',
              ok: !sizeRisky,
            });
            if (stylePct !== null) {
              coreIndicators.push({
                key: 'style',
                label: '契合你的风格',
                sub: '',
                valueText: `${stylePct}%`,
                ok: stylePct >= 65,
              });
            }
            if (fitPct !== null) {
              coreIndicators.push({
                key: 'fit',
                label: '修饰你的身形',
                sub: '',
                valueText: `${fitPct}%`,
                ok: fitPct >= 65,
              });
            }
            if (fabricWarmthPct !== null) {
              coreIndicators.push({
                key: 'fabric',
                label: '面料与保暖',
                sub: '',
                valueText: `${fabricWarmthPct}%`,
                ok: fabricWarmthPct >= 65,
              });
            }
          }

          const roastCount = activeAnalysis?.fitReport.roastWarnings.length ?? 0;

          return (
            <>
              {/* 1. Header: YOUR LOOK + total price */}
              <div className="flex items-baseline justify-between pb-4">
                <h2 className="text-sm font-bold uppercase tracking-[0.14em] text-zinc-900">
                  YOUR LOOK
                </h2>
                <span
                  className={`tabular-nums text-lg ${
                    displayPrice ? 'font-bold text-zinc-900' : 'font-normal text-zinc-400'
                  }`}
                >
                  {displayPrice ? `¥${displayPrice}` : '待填价格'}
                </span>
              </div>

              {/* 2. Equipped Items List with per-item price input or skip */}
              {equippedList.length > 0 ? (
                <ul className="divide-y divide-zinc-100 border-t border-zinc-100">
                  {equippedList.map(({ slot, item }) => {
                    const isSkipped = Boolean(skippedPriceIds[item.id]);
                    const rawVal = slotPrices[item.id] ?? '';
                    return (
                      <li key={slot.key} className="flex items-start gap-3 py-3.5">
                        <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-zinc-50 p-1">
                          <img
                            src={item.imageDataUrl}
                            alt={item.name}
                            className="h-full w-full object-contain"
                          />
                        </div>
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-sm font-medium text-zinc-500">{slot.label}</div>
                              <div className="truncate text-base font-semibold text-zinc-900">
                                {item.name}
                              </div>
                            </div>
                            <button
                              type="button"
                              aria-label={`移除${slot.label}`}
                              onClick={() => {
                                const nextEquipped = { ...equipped };
                                delete nextEquipped[slot.key];
                                setEquipped(nextEquipped);
                                syncRightPanelToEquipped(nextEquipped);
                              }}
                              className="shrink-0 p-1 text-base leading-none text-zinc-400 transition hover:text-zinc-900"
                            >
                              ×
                            </button>
                          </div>

                          {/* Per-slot price input or skip toggle */}
                          <div className="flex items-center gap-2">
                            {isSkipped ? (
                              <>
                                <span className="text-xs text-zinc-400">价格已跳过</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const nextSkipped = { ...skippedPriceIds };
                                    delete nextSkipped[item.id];
                                    setSkippedPriceIds(nextSkipped);
                                    if (currentLocalKey && tryOnSnapshotMap[currentLocalKey]) {
                                      const updated = {
                                        ...tryOnSnapshotMap,
                                        [currentLocalKey]: {
                                          ...tryOnSnapshotMap[currentLocalKey]!,
                                          skipped: nextSkipped,
                                        },
                                      };
                                      setTryOnSnapshotMap(updated);
                                      writeTryOnSnapshotMap(userId, updated);
                                    }
                                  }}
                                  className="text-xs font-medium text-zinc-600 underline underline-offset-2 hover:text-zinc-900"
                                >
                                  填写
                                </button>
                              </>
                            ) : (
                              <>
                                <div className="flex w-28 items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-50/70 px-2 py-1 focus-within:border-zinc-500">
                                  <span className="text-xs text-zinc-500">¥</span>
                                  <input
                                    type="number"
                                    inputMode="decimal"
                                    min="1"
                                    max="100000"
                                    step="any"
                                    aria-label={`${slot.label}价格`}
                                    value={rawVal}
                                    onChange={(e) => {
                                      const nextVal = e.target.value;
                                      const nextPrices = { ...slotPrices, [item.id]: nextVal };
                                      setSlotPrices(nextPrices);
                                      if (currentLocalKey && tryOnSnapshotMap[currentLocalKey]) {
                                        const updated = {
                                          ...tryOnSnapshotMap,
                                          [currentLocalKey]: {
                                            ...tryOnSnapshotMap[currentLocalKey]!,
                                            prices: nextPrices,
                                          },
                                        };
                                        setTryOnSnapshotMap(updated);
                                        writeTryOnSnapshotMap(userId, updated);
                                      }
                                    }}
                                    placeholder="填写价格"
                                    className="min-w-0 flex-1 bg-transparent tabular-nums text-base text-zinc-900 placeholder:text-zinc-400 focus:outline-none"
                                  />
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const nextSkipped = { ...skippedPriceIds, [item.id]: true };
                                    const nextPrices = { ...slotPrices };
                                    delete nextPrices[item.id];
                                    setSkippedPriceIds(nextSkipped);
                                    setSlotPrices(nextPrices);
                                    if (currentLocalKey && tryOnSnapshotMap[currentLocalKey]) {
                                      const updated = {
                                        ...tryOnSnapshotMap,
                                        [currentLocalKey]: {
                                          ...tryOnSnapshotMap[currentLocalKey]!,
                                          prices: nextPrices,
                                          skipped: nextSkipped,
                                        },
                                      };
                                      setTryOnSnapshotMap(updated);
                                      writeTryOnSnapshotMap(userId, updated);
                                    }
                                  }}
                                  className="text-sm font-medium text-zinc-500 transition hover:text-zinc-900"
                                >
                                  跳过
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="border-t border-zinc-100 py-5 text-center text-xs text-zinc-400">
                  从左侧拖入单品开始搭配
                </div>
              )}

              {/* 3. Minimalist 4-segment Completeness Bar */}
              <div className="border-t border-zinc-100 py-4">
                <div className="flex items-center justify-between text-base">
                  <span className="font-medium text-zinc-700">搭配完整度</span>
                  <span className="tabular-nums font-medium text-zinc-500">{completenessPct}%</span>
                </div>
                <div className="mt-2.5 grid grid-cols-4 gap-1.5" aria-hidden="true">
                  {[0, 1, 2, 3].map((segIdx) => (
                    <span
                      key={segIdx}
                      className={`h-[3px] w-full rounded-full ${
                        segIdx < filledSegments ? 'bg-[#5c7da8]' : 'bg-zinc-200'
                      }`}
                    />
                  ))}
                </div>
                <p className="mt-2 text-sm text-zinc-500">
                  {missingSlotLabels.length > 0
                    ? `还差 ${missingSlotLabels.slice(0, 2).join(' / ')}，补齐可看整套效果`
                    : '整套搭配已就绪'}
                </p>
              </div>

              {/* 4. Clean Action Bar */}
              <div className="flex items-center gap-2.5 border-t border-zinc-100 py-4">
                <label className="shrink-0 cursor-pointer rounded-full border border-[#c9d7ea] bg-white px-4 py-2 text-base font-medium text-[#3b5577] transition hover:border-[#5c7da8] hover:bg-[#f5f8fc]">
                  {sizeChartDataUrls.length > 0
                    ? `已传尺码图(${sizeChartDataUrls.length})`
                    : '传尺码表'}
                  <input
                    type="file"
                    multiple
                    accept="image/jpeg,image/png,image/webp"
                    className="sr-only"
                    onChange={(e) => {
                      const files = Array.from(e.target.files ?? []);
                      e.target.value = '';
                      void handleSizeChartUpload(files);
                    }}
                  />
                </label>
                <button
                  type="button"
                  disabled={analyzing || equippedList.length === 0}
                  onClick={() => void handleRunAnalyze()}
                  className="flex-1 rounded-full bg-[#5c7da8] py-2.5 text-base font-semibold text-white shadow-xs transition hover:bg-[#4b6a94] disabled:cursor-not-allowed disabled:bg-[#c6d3e4] disabled:text-white/95"
                >
                  {analyzing ? '正在分析...' : '穿搭测评'}
                </button>
              </div>

              {/* 5. STYLE & FIT Core Verdict (Large, Clean, Zero Clutter) */}
              {activeAnalysis ? (
                unlinkedTryOnSelected ? (
                  <div className="border-t border-zinc-100 py-6 text-center text-sm text-zinc-500">
                    <p className="font-medium text-zinc-800">当前单品暂无穿搭测评</p>
                    <p className="mt-1 text-xs text-zinc-400">
                      点击上方「穿搭测评」即可生成
                    </p>
                  </div>
                ) : (
                  <div className="border-t border-zinc-100 pt-5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold uppercase tracking-[0.16em] text-zinc-400">
                        STYLE &amp; FIT
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="tabular-nums text-3xl font-bold leading-none tracking-tight text-zinc-900">
                          {activeAnalysis.wardrobeScore}
                          <span className="ml-0.5 text-sm font-normal text-zinc-400">分</span>
                        </span>
                        {activeAnalysis.fitReport.scoreBreakdown?.decisionLabel ? (
                          <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 text-xs font-medium text-zinc-700">
                            {activeAnalysis.fitReport.scoreBreakdown.decisionLabel}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    {/* Editorial pull-quote verdict */}
                    {activeAnalysis.fitReport.directorVerdict || activeAnalysis.fitReport.upgradeTip ? (
                      <div className="mt-4 space-y-1.5 border-l-2 border-[#7f9cc4] pl-3.5">
                        {activeAnalysis.fitReport.directorVerdict ? (
                          <p className="text-[15px] font-medium leading-relaxed text-zinc-900">
                            {activeAnalysis.fitReport.directorVerdict}
                          </p>
                        ) : null}
                        {activeAnalysis.fitReport.upgradeTip ? (
                          <p className="text-sm leading-relaxed text-zinc-500">
                            <span className="font-medium text-zinc-700">建议 · </span>
                            {activeAnalysis.fitReport.upgradeTip}
                          </p>
                        ) : null}
                      </div>
                    ) : null}

                    {activeAnalysis.fitReport.directorDegraded ? (
                      <p className="mt-2.5 text-xs text-zinc-400">
                        总监点评本次超时，已展示基础规则评分。
                      </p>
                    ) : null}

                    {/* 4 clean, airy core rows */}
                    <ul className="mt-5 space-y-3.5">
                      {coreIndicators.map((row) => (
                        <li key={row.key} className="flex items-center justify-between gap-2 text-base">
                          <div className="flex min-w-0 items-center gap-2.5">
                            {row.ok ? (
                              <span
                                aria-hidden="true"
                                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#5c7da8] text-[11px] font-bold text-white"
                              >
                                ✓
                              </span>
                            ) : (
                              <span
                                aria-hidden="true"
                                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-zinc-400 text-xs font-bold text-zinc-600"
                              >
                                !
                              </span>
                            )}
                            <span className="truncate font-medium text-zinc-900">{row.label}</span>
                            {row.sub ? (
                              <span className="shrink-0 text-sm text-zinc-400">{row.sub}</span>
                            ) : null}
                          </div>
                          <span className="tabular-nums shrink-0 text-base font-semibold text-zinc-900">
                            {row.valueText}
                          </span>
                        </li>
                      ))}
                    </ul>

                    {/* Only 2 calm, refined accordions */}
                    <div className="mt-5 divide-y divide-zinc-100 border-t border-zinc-100">
                      <div>
                        <button
                          type="button"
                          onClick={() => setShowDetailsPanel((prev) => !prev)}
                          className="flex w-full items-center justify-between py-3.5 text-left text-[15px] font-semibold text-zinc-900 hover:text-zinc-600"
                        >
                          <span className="flex items-center gap-2">
                            <span>避雷与加减分</span>
                            {roastCount > 0 ? (
                              <span className="rounded-full bg-zinc-100 px-2 py-0.5 tabular-nums text-xs font-medium text-zinc-500">
                                {roastCount}
                              </span>
                            ) : null}
                          </span>
                          <span className="text-base font-normal text-zinc-400">
                            {showDetailsPanel ? '−' : '+'}
                          </span>
                        </button>
                        {showDetailsPanel ? (
                          <div className="space-y-3.5 pb-4 text-sm leading-relaxed text-zinc-700">
                            {activeAnalysis.fitReport.roastWarnings.length > 0 ? (
                              <ul className="space-y-1.5">
                                {activeAnalysis.fitReport.roastWarnings.map((w, idx) => (
                                  <li key={idx} className="flex items-start gap-2 text-zinc-800">
                                    <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-400" />
                                    <span>{w}</span>
                                  </li>
                                ))}
                              </ul>
                            ) : null}
                            {activeAnalysis.fitReport.scoreBreakdown?.prosSummary.length ? (
                              <div className="space-y-1.5">
                                {activeAnalysis.fitReport.scoreBreakdown.prosSummary
                                  .slice(0, 3)
                                  .map((p, idx) => (
                                    <div key={idx} className="flex items-start gap-2 text-zinc-700">
                                      <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                                      <span>{p.replace(/^\[([^\]]+)\]\s*/, '$1 · ')}</span>
                                    </div>
                                  ))}
                              </div>
                            ) : null}
                            {activeAnalysis.fitReport.scoreBreakdown?.consSummary.length ? (
                              <div className="space-y-1.5">
                                {activeAnalysis.fitReport.scoreBreakdown.consSummary
                                  .slice(0, 3)
                                  .map((c, idx) => (
                                    <div key={idx} className="flex items-start gap-2 text-zinc-600">
                                      <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-rose-400" />
                                      <span>{c.replace(/^\[([^\]]+)\]\s*/, '$1 · ')}</span>
                                    </div>
                                  ))}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      {(activeAnalysis.fitReport.wardrobeMatchSuggestions?.length ||
                        activeAnalysis.fitReport.proportionNote ||
                        activeAnalysis.parsedSpecs.sizeChart.length > 0) ? (
                        <div>
                          <button
                            type="button"
                            onClick={() => setShowMoreInfoPanel((prev) => !prev)}
                            className="flex w-full items-center justify-between py-3.5 text-left text-[15px] font-semibold text-zinc-900 hover:text-zinc-600"
                          >
                            <span>搭配建议与尺码表</span>
                            <span className="text-base font-normal text-zinc-400">
                              {showMoreInfoPanel ? '−' : '+'}
                            </span>
                          </button>
                          {showMoreInfoPanel ? (
                            <div className="space-y-3 pb-4 text-sm leading-relaxed text-zinc-600">
                              {activeAnalysis.fitReport.proportionNote ? (
                                <p className="text-zinc-700">{activeAnalysis.fitReport.proportionNote}</p>
                              ) : null}
                              {activeAnalysis.fitReport.wardrobeMatchSuggestions?.length ? (
                                <ul className="space-y-1.5">
                                  {activeAnalysis.fitReport.wardrobeMatchSuggestions.map((s, idx) => (
                                    <li key={idx} className="flex items-start gap-2 text-zinc-700">
                                      <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-300" />
                                      <span>{s}</span>
                                    </li>
                                  ))}
                                </ul>
                              ) : null}
                              {activeAnalysis.parsedSpecs.sizeChart.length > 0 ? (
                                <div className="overflow-x-auto pt-1">
                                  <table className="w-full text-left tabular-nums text-sm">
                                    <thead className="text-zinc-400">
                                      <tr>
                                        <th className="py-1.5 pr-3 font-medium">尺码</th>
                                        <th className="py-1.5 pr-3 font-medium">衣长</th>
                                        <th className="py-1.5 pr-3 font-medium">胸围</th>
                                        <th className="py-1.5 font-medium">腰围</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-zinc-100 text-zinc-700">
                                      {activeAnalysis.parsedSpecs.sizeChart.map((row) => (
                                        <tr key={row.size}>
                                          <td className="py-1.5 pr-3 font-semibold text-zinc-900">
                                            {row.size}
                                          </td>
                                          <td className="py-1.5 pr-3">{row.garmentLengthCm ?? '—'}</td>
                                          <td className="py-1.5 pr-3">{row.chestCm ?? '—'}</td>
                                          <td className="py-1.5">{row.waistCm ?? '—'}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </div>
                )
              ) : (
                <div className="border-t border-zinc-100 py-8 text-center text-sm text-zinc-400">
                  <p className="font-medium text-zinc-500">还没有穿搭测评</p>
                  <p className="mt-1 text-xs">从左侧拖入衣服后，点击「穿搭测评」。</p>
                </div>
              )}
            </>
          );
        })()}
      </aside>

      {/* Save to PK modal */}
      {showSaveModal && resultImageUrl ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 backdrop-blur-xs sm:p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setShowSaveModal(false)}
        >
          <div
            className="max-h-[92dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-4 shadow-xl sm:p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-bold text-zinc-900">保存到跨平台 PK 对比板</h3>
            <div className="space-y-3 text-xs">
              <label className="block space-y-1">
                <span className="font-semibold text-zinc-700">搭配标题 *</span>
                <input
                  type="text"
                  value={saveTitle}
                  onChange={(e) => setSaveTitle(e.target.value)}
                  className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-xs"
                />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="font-semibold text-zinc-700">平台</span>
                  <select
                    value={savePlatform}
                    onChange={(e) => setSavePlatform(e.target.value)}
                    className="w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-2 text-xs"
                  >
                    {PLATFORM_TAG_OPTIONS.map((tag) => (
                      <option key={tag} value={tag}>
                        {tag}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="font-semibold text-zinc-700">价格（元）</span>
                  <input
                    type="number"
                    value={savePrice}
                    onChange={(e) => setSavePrice(e.target.value)}
                    placeholder="选填"
                    className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-xs"
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="font-semibold text-zinc-700">PK 分组名</span>
                <input
                  type="text"
                  value={saveGroup}
                  onChange={(e) => setSaveGroup(e.target.value)}
                  placeholder="选填"
                  className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-xs"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowSaveModal(false)}
                className="rounded-lg border border-zinc-300 px-3.5 py-2 text-xs"
              >
                取消
              </button>
              <button
                type="button"
                disabled={savingLook}
                onClick={() => void handleConfirmSaveLook()}
                className="rounded-lg bg-[#5c7da8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#4b6a94] disabled:opacity-50"
              >
                {savingLook ? '保存中...' : '确认保存'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <OutfitPosterModal
        open={showPosterModal}
        onClose={() => setShowPosterModal(false)}
        userId={userId}
        personImageUrl={displayedStageUrl}
        defaultLookLabel={`LOOK ${String(Math.max(1, localTryOnRecords.length)).padStart(2, '0')}`}
        outfitKey={(() => {
          if (equippedList.length > 0) {
            return equippedList.map(({ slot, item }) => `${slot.key}:${item.id}`).join('|');
          }
          const savedSnap = currentLocalKey ? tryOnSnapshotMap[currentLocalKey] : undefined;
          if (!savedSnap) return currentLocalKey ? `snap:${currentLocalKey}` : 'empty';
          const snapKey = STUDIO_SLOTS.flatMap((slot) =>
            savedSnap.slots[slot.key] ? [`${slot.key}:${savedSnap.slots[slot.key]!.id}`] : [],
          ).join('|');
          return snapKey || (currentLocalKey ? `snap:${currentLocalKey}` : 'empty');
        })()}
        items={(() => {
          const resolveItemPrice = (
            itemId: string,
            priceMap: Record<string, string>,
            skippedMap: Record<string, boolean>,
          ): number | null => {
            if (skippedMap[itemId]) return null;
            const rawPrice = priceMap[itemId];
            const parsed = rawPrice !== undefined ? Number(rawPrice) : NaN;
            if (Number.isFinite(parsed) && parsed > 0) return parsed;
            const linkedAnalysisId = itemId.startsWith('analysis-')
              ? itemId.slice('analysis-'.length)
              : garmentToAnalysisMap[itemId];
            const linkedAnalysis = linkedAnalysisId
              ? analyses.find((a) => a.id === linkedAnalysisId)
              : undefined;
            return typeof linkedAnalysis?.priceCny === 'number' && linkedAnalysis.priceCny > 0
              ? linkedAnalysis.priceCny
              : null;
          };

          if (equippedList.length > 0) {
            return equippedList.map(({ slot, item }) => ({
              slotLabel: slot.short,
              name: item.name,
              priceYuan: resolveItemPrice(item.id, slotPrices, skippedPriceIds),
              imageUrl: item.imageDataUrl,
            }));
          }
          const savedSnap = currentLocalKey ? tryOnSnapshotMap[currentLocalKey] : undefined;
          if (!savedSnap) return [];
          const allGarments = [...libraryItems, ...dailyWardrobeCards];
          return STUDIO_SLOTS.flatMap((slot) => {
            const snapItem = savedSnap.slots[slot.key];
            if (!snapItem) return [];
            const liveGarment = allGarments.find((g) => g.id === snapItem.id);
            return [
              {
                slotLabel: slot.short,
                name: liveGarment?.name ?? snapItem.name,
                priceYuan: resolveItemPrice(snapItem.id, savedSnap.prices, savedSnap.skipped),
                imageUrl: liveGarment?.imageDataUrl ?? null,
              },
            ];
          });
        })()}
      />

      {showZoomModal && displayedStageUrl ? (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-black/85 p-3 backdrop-blur-xs sm:p-5"
          role="dialog"
          aria-modal="true"
          aria-label="放大查看穿搭图"
          onClick={() => setShowZoomModal(false)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setShowZoomModal(false);
          }}
        >
          <div
            className="mx-auto mb-3 flex w-full max-w-5xl flex-wrap items-center justify-between gap-2"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-1.5 rounded-full bg-white/15 p-1 text-xs font-medium text-white backdrop-blur-xs">
              {([1, 1.5, 2] as const).map((level) => (
                <button
                  key={level}
                  type="button"
                  onClick={() => setZoomScale(level)}
                  className={`rounded-full px-3 py-1 transition ${
                    zoomScale === level ? 'bg-[#5c7da8] text-white' : 'text-white/80 hover:text-white'
                  }`}
                >
                  {level}×
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              {resultImageUrl ? (
                <div className="flex items-center gap-0.5 rounded-full bg-white/15 p-1 text-xs font-medium text-white backdrop-blur-xs">
                  <button
                    type="button"
                    onClick={() => setShowOriginalAvatar(false)}
                    className={`rounded-full px-3 py-1 transition ${
                      !showOriginalAvatar ? 'bg-[#5c7da8] text-white' : 'text-white/80 hover:text-white'
                    }`}
                  >
                    试穿效果
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowOriginalAvatar(true)}
                    className={`rounded-full px-3 py-1 transition ${
                      showOriginalAvatar ? 'bg-[#5c7da8] text-white' : 'text-white/80 hover:text-white'
                    }`}
                  >
                    原形象
                  </button>
                </div>
              ) : null}

              <button
                type="button"
                autoFocus
                onClick={() => setShowZoomModal(false)}
                aria-label="关闭大图预览"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-white/20 text-lg text-white transition hover:bg-white/30"
              >
                ×
              </button>
            </div>
          </div>

          <div
            className="flex flex-1 items-center justify-center overflow-auto"
            onClick={() => setShowZoomModal(false)}
          >
            <img
              src={displayedStageUrl}
              alt={resultImageUrl && !showOriginalAvatar ? '试穿成片大图' : '专属试衣形象大图'}
              onClick={(e) => {
                e.stopPropagation();
                setZoomScale((prev) => (prev === 1 ? 1.5 : prev === 1.5 ? 2 : 1));
              }}
              style={
                zoomScale === 1
                  ? undefined
                  : { width: `${zoomScale * 100}%`, maxWidth: 'none', maxHeight: 'none' }
              }
              className={`cursor-zoom-in rounded-2xl object-contain shadow-2xl transition-all duration-200 ${
                zoomScale === 1 ? 'max-h-[82vh] w-auto max-w-full' : 'h-auto shrink-0'
              }`}
            />
          </div>
        </div>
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
