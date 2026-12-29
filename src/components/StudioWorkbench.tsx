'use client';

import Link from 'next/link';
import { type ClipboardEvent, type DragEvent, useEffect, useMemo, useRef, useState } from 'react';
import { ApiErrorDiagnosisModal } from '@/components/ApiErrorDiagnosisModal';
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
  processLocalAvatarImage,
  processLocalGarmentScreenshot,
  processLocalWardrobeThumbnail,
} from '@/lib/image-privacy';
import { PLATFORM_TAG_OPTIONS, type SerializedTryOnLook } from '@/lib/looks-shared';
import type { SerializedWardrobeItem } from '@/lib/profile-shared';
import type { TryOnProviderKind, VlmProviderKind } from '@/lib/quota';
import type { TryOnSlotKey } from '@/lib/tryon-shared';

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
  // Left column: library items + tabs + daily wardrobe local thumbs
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
  const [isGenerating, setIsGenerating] = useState(false);
  const [dailyRemaining, setDailyRemaining] = useState(initialDailyRemaining);

  // Save to PK modal
  const [showSaveModal, setShowSaveModal] = useState(false);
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
  const [showScoreBreakdown, setShowScoreBreakdown] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [showSizeTable, setShowSizeTable] = useState(false);

  // Error modal
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorDiagnosis, setErrorDiagnosis] = useState<ErrorDiagnosisItem | null>(null);
  const [showErrorModal, setShowErrorModal] = useState(false);
  const [byokNotice, setByokNotice] = useState<string | null>(null);

  const userOverrodeAvatarRef = useRef(false);
  const equippedRef = useRef<Partial<Record<StudioSlotKey, LibraryGarment>>>({});
  equippedRef.current = equipped;
  const pendingRecallAnalysisIdRef = useRef<string | null>(initialAnalyses[0]?.id ?? null);
  const currentResultGarmentIdRef = useRef<string | null>(null);
  const tryOnReqSeqRef = useRef(0);
  const analyzeReqSeqRef = useRef(0);
  const dropFileSeqRef = useRef(0);
  const destroyedRef = useRef(false);
  const garmentToAnalysisMapRef = useRef<Record<string, string>>({});
  garmentToAnalysisMapRef.current = garmentToAnalysisMap;
  const analysesRef = useRef<SerializedGarmentAnalysis[]>(initialAnalyses);
  analysesRef.current = analyses;

  function invalidateInFlightInteractions() {
    tryOnReqSeqRef.current += 1;
    analyzeReqSeqRef.current += 1;
    dropFileSeqRef.current += 1;
    setIsGenerating(false);
    setAnalyzing(false);
  }

  // Load saved exclusive model / photo from IndexedDB
  useEffect(() => {
    let cancelled = false;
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
          if (event.data?.userId === userId && event.data.type === 'ACCOUNT_DESTROYED') {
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
    setErrorMessage(null);
    setErrorDiagnosis(null);
    setShowErrorModal(false);
    setByokNotice(null);
    setSaveNotice(null);

    if (!avatarDataUrl) {
      showDiagnosisError('请先在「身材与衣橱记忆」或完成首次引导上传/生成专属试衣形象。', null);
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
    const primaryAtRequest = getPrimaryEquippedItem(equipped);
    const snapshotEquippedList = [...equippedList];

    setIsGenerating(true);
    try {
      const res = await fetch('/api/tryon', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          avatarSource: 'L3_FULL_LOCAL',
          avatarImageDataUrl: avatarDataUrl,
          slots: apiSlots,
          ...(effectiveByokKey
            ? { byokApiKey: effectiveByokKey, byokProvider: effectiveByokProvider }
            : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
        resultImageDataUrl?: string;
        freeTryOnCreditsRemaining?: number;
      };

      if (typeof data.freeTryOnCreditsRemaining === 'number') {
        updateDailyRemaining(data.freeTryOnCreditsRemaining);
      }

      if (destroyedRef.current || reqSeq !== tryOnReqSeqRef.current) {
        return;
      }

      if (!res.ok || !data.ok || !data.resultImageDataUrl) {
        showDiagnosisError(
          data.message ?? '试穿生成失败，请稍后重试。',
          diagnoseTryOnError(data.error, res.status),
        );
        return;
      }

      setResultImageUrl(data.resultImageDataUrl);
      setShowOriginalAvatar(false);
      currentResultGarmentIdRef.current = primaryAtRequest?.id ?? null;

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
          providerLabel: defaultTryOnProvider,
          usedByok: Boolean(effectiveByokKey),
          slotSummary: snapshotEquippedList.map((e) => e.item.name).join(' · ').slice(0, 60),
        });
        if (destroyedRef.current || reqSeq !== tryOnReqSeqRef.current) return;
        setCurrentLocalKey(saved.key);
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
    } catch {
      if (reqSeq === tryOnReqSeqRef.current) {
        showDiagnosisError('网络异常，试穿生成未完成，请稍后重试。', diagnoseTryOnError('UPSTREAM_NETWORK_ERROR', 502));
      }
    } finally {
      if (reqSeq === tryOnReqSeqRef.current) {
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
      showDiagnosisError('请先从左侧拖拽至少 1 件衣服到中间槽位框，再进行尺码与穿搭体检。', null);
      return;
    }

    const trimmedPrice = analyzePriceInput.trim();
    let parsedPriceCny: number | null = null;
    if (trimmedPrice) {
      const numeric = Number(trimmedPrice);
      if (!Number.isFinite(numeric) || numeric <= 0 || numeric > 100000) {
        showDiagnosisError('请填写大于 0 且不超过 100000 的有效衣服价格（或留空）。', null);
        return;
      }
      parsedPriceCny = Math.round(numeric * 100) / 100;
    }

    const reqSeq = ++analyzeReqSeqRef.current;
    setAnalyzing(true);
    try {
      const savedVlm = getUserByokKeys(userId).vlm;
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          garmentImageDataUrl: targetGarment.imageDataUrl,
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
          data.message ?? '识衣体检未成功，请稍后重试。',
          diagnoseVlmError(data.error, res.status),
        );
        return;
      }

      const newAnalysisId = data.analysis.id;
      setAnalyses((prev) => [data.analysis!, ...prev.filter((a) => a.id !== newAnalysisId)]);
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
        showDiagnosisError('网络异常，识衣体检未完成。', diagnoseVlmError('UPSTREAM_NETWORK_ERROR', 502));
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
            providerLabel: defaultTryOnProvider,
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
      className="grid min-h-[760px] gap-4 rounded-3xl border border-zinc-200/90 bg-[#f6f3ee] p-4 outline-none sm:p-5 lg:min-h-[calc(100vh-125px)] lg:grid-cols-12"
    >
      {/* ==================== LEFT COLUMN: 单品库 ==================== */}
      <aside className="flex flex-col rounded-2xl border border-zinc-200 bg-white p-4 shadow-xs lg:col-span-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-zinc-900">我的待试单品</h2>
          <span className="text-[11px] text-zinc-400">{filteredItems.length} 件</span>
        </div>

        {/* Category Tabs */}
        <div className="mt-3 flex flex-wrap gap-1.5 border-b border-zinc-100 pb-3">
          {CATEGORY_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                activeTab === tab.key
                  ? 'bg-zinc-900 text-amber-50'
                  : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Upload + Paste actions */}
        <div className="mt-3 flex gap-2">
          <label className="flex-1 cursor-pointer rounded-xl bg-zinc-900 px-3 py-2 text-center text-[11px] font-semibold text-white transition hover:bg-zinc-800">
            {uploadingFiles ? '读取中...' : '批量上传相册/文件'}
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
            className="rounded-xl border border-orange-300 bg-orange-50 px-3 py-2 text-[11px] font-semibold text-orange-800 transition hover:bg-orange-100"
          >
            粘贴截图
          </button>
        </div>
        <p className="mt-1.5 text-[10px] text-zinc-400">
          支持直接 Ctrl+V 粘贴；拖动卡片到中间右侧槽位框（或点击快速上身）
        </p>

        {/* Draggable garment cards grid */}
        <div className="mt-3 grid max-h-[680px] flex-1 grid-cols-2 gap-2.5 overflow-y-auto pr-0.5">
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
                  className={`group relative overflow-hidden rounded-xl border border-zinc-200 bg-white transition ${
                    cardObj
                      ? 'cursor-grab hover:border-orange-400 active:cursor-grabbing'
                      : ''
                  }`}
                >
                  {imgUrl ? (
                    <div className="flex h-28 items-center justify-center bg-zinc-50 p-1">
                      <img
                        src={imgUrl}
                        alt={wItem.name}
                        draggable={false}
                        className="max-h-full w-auto max-w-full object-contain"
                      />
                    </div>
                  ) : (
                    <label className="flex h-28 cursor-pointer flex-col items-center justify-center gap-1 bg-zinc-50 px-2 text-center text-[10px] text-zinc-500 hover:bg-amber-50/50">
                      <span className="font-semibold text-orange-700">+ 上传图片</span>
                      <span className="text-[9px] text-zinc-400">仅存本机浏览器</span>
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
                  <div className="p-2">
                    <div className="truncate text-[11px] font-semibold text-zinc-800">
                      {wItem.name}
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-zinc-400">
                      <span>日常 · {wItem.color}</span>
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
            filteredItems.map((item) => (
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
                className="group relative cursor-grab overflow-hidden rounded-xl border border-zinc-200 bg-white transition hover:border-orange-400 active:cursor-grabbing"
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
                  className="absolute right-1 top-1 z-10 hidden h-5 w-5 items-center justify-center rounded-full bg-zinc-900/70 text-[10px] text-white group-hover:flex"
                >
                  ×
                </button>
                <div className="flex h-28 items-center justify-center bg-zinc-50 p-1">
                  <img
                    src={item.imageDataUrl}
                    alt={item.name}
                    draggable={false}
                    className="max-h-full w-auto max-w-full object-contain"
                  />
                </div>
                <div className="p-2">
                  <div className="truncate text-[11px] font-semibold text-zinc-800">{item.name}</div>
                  <div className="text-[10px] text-zinc-400">
                    {CATEGORY_TABS.find((t) => t.key === item.category)?.label}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </aside>

      {/* ==================== CENTER COLUMN: 试衣舞台 + 右侧竖排槽位 ==================== */}
      <div className="flex flex-col rounded-2xl border border-zinc-200 bg-white p-4 shadow-xs lg:col-span-5">
        {/* Top status pill */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <span className="rounded-full bg-zinc-900 px-3 py-1 text-[11px] font-semibold text-amber-50">
            {equippedList.length > 0
              ? `正在试穿 · 已选 ${equippedList.length} 件单品`
              : '默认展示 · 专属试衣形象'}
          </span>
          <div className="flex items-center gap-2 text-[11px]">
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 font-semibold text-amber-900">
              今日免费 {dailyRemaining}/{dailyFreeLimit}
            </span>
            <Link href="/profile" className="text-zinc-500 hover:text-zinc-900 hover:underline">
              改默认形象
            </Link>
          </div>
        </div>

        {/* Main stage + Right vertical dropzone slots (Figure 3 / 4) */}
        <div className="flex flex-1 gap-3">
          {/* Preview Canvas */}
          <div className="relative flex min-h-[620px] flex-1 items-center justify-center overflow-hidden rounded-2xl border border-zinc-200 bg-[#f2efea] p-3">
            {displayedStageUrl ? (
              <img
                src={displayedStageUrl}
                alt={resultImageUrl && !showOriginalAvatar ? '试穿成片效果' : '专属试衣形象'}
                className="max-h-[700px] w-auto max-w-full rounded-xl object-contain"
              />
            ) : (
              <div className="px-6 text-center text-xs text-zinc-500">
                <p className="font-semibold text-zinc-700">尚未设置专属试衣形象</p>
                <p className="mt-1 text-[11px] text-zinc-400">
                  前往「身材与衣橱记忆」上传个人全身照，或点下方临时上传
                </p>
              </div>
            )}

            {/* Quick toggle original / result */}
            {resultImageUrl ? (
              <div className="absolute right-2.5 top-2.5 flex rounded-full border border-zinc-200 bg-white/90 p-0.5 text-[10px] font-semibold shadow-xs">
                <button
                  type="button"
                  onClick={() => setShowOriginalAvatar(false)}
                  className={`rounded-full px-2.5 py-1 ${
                    !showOriginalAvatar ? 'bg-zinc-900 text-white' : 'text-zinc-600'
                  }`}
                >
                  试穿效果
                </button>
                <button
                  type="button"
                  onClick={() => setShowOriginalAvatar(true)}
                  className={`rounded-full px-2.5 py-1 ${
                    showOriginalAvatar ? 'bg-zinc-900 text-white' : 'text-zinc-600'
                  }`}
                >
                  原形象
                </button>
              </div>
            ) : null}

            {/* Bottom floating hint */}
            <div className="absolute bottom-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2 rounded-full bg-white/85 px-3 py-1.5 text-[10px] text-zinc-600 shadow-xs backdrop-blur-xs">
              <span className="truncate">拖拽左侧单品到右侧框内，再点下方按钮生成试穿</span>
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

          {/* Vertical Slot Boxes (Figure 4 style) */}
          <div className="flex w-20 shrink-0 flex-col justify-between gap-2 sm:w-22">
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
                  className={`relative flex flex-1 flex-col items-center justify-center rounded-xl border-2 p-1 text-center transition ${
                    isOver
                      ? 'border-orange-500 bg-orange-50 ring-2 ring-orange-200'
                      : item
                        ? 'border-zinc-900 bg-white shadow-xs'
                        : 'border-dashed border-zinc-300 bg-zinc-50 hover:border-zinc-400'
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
                        className="absolute -right-1.5 -top-1.5 z-10 flex h-4 w-4 items-center justify-center rounded-full bg-zinc-900 text-[9px] text-white"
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
          <button
            type="button"
            disabled={isGenerating}
            onClick={() => void handleGenerateTryOn()}
            className="flex-1 rounded-xl bg-zinc-900 py-2.5 text-xs font-semibold text-amber-50 transition hover:bg-zinc-800 disabled:opacity-50"
          >
            {isGenerating ? '正在合成试穿效果...' : '生成试穿效果'}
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
                        ? 'border-zinc-900 ring-2 ring-amber-200'
                        : 'border-zinc-200 hover:border-orange-400'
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
                      className="absolute right-0.5 top-0.5 z-10 flex h-4 w-4 items-center justify-center rounded-full bg-zinc-900/80 text-[10px] leading-none text-white shadow-xs transition hover:bg-red-600 disabled:opacity-50"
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

      {/* ==================== RIGHT COLUMN: YOUR LOOK 穿搭建议（Figure 5） ==================== */}
      <aside className="flex flex-col space-y-3 rounded-2xl border border-zinc-200 bg-white p-4 shadow-xs lg:col-span-4">
        <div className="flex items-center justify-between border-b border-zinc-100 pb-3">
          <div>
            <h2 className="text-sm font-bold tracking-wide text-zinc-900">YOUR LOOK · 穿搭建议</h2>
          </div>
          <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 text-[11px] font-bold text-zinc-700">
            完整度 {completenessPct}%
          </span>
        </div>

        {/* Optional garment params / size chart upload + price input */}
        <div className="rounded-xl border border-amber-200/80 bg-amber-50/40 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-amber-950">上传衣服参数 / 尺码表（可选）</span>
            <label className="cursor-pointer rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-50">
              {sizeChartDataUrls.length > 0
                ? `已传 ${sizeChartDataUrls.length} 张参数图`
                : '选择尺码表截图'}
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
          </div>
          <div className="mt-2.5 flex items-center gap-2 rounded-lg border border-amber-200 bg-white px-2.5 py-1.5">
            <label htmlFor="studio-analyze-price" className="shrink-0 text-[11px] font-semibold text-amber-950">
              衣服价格（¥）
            </label>
            <input
              id="studio-analyze-price"
              type="number"
              inputMode="decimal"
              min="1"
              max="100000"
              step="any"
              value={analyzePriceInput}
              onChange={(e) => setAnalyzePriceInput(e.target.value)}
              placeholder="建议填写以评估性价比（留空则按其余5项计分）"
              className="min-w-0 flex-1 bg-transparent text-[11px] text-zinc-900 placeholder:text-zinc-400 focus:outline-none"
            />
          </div>
          <button
            type="button"
            disabled={analyzing || equippedList.length === 0}
            onClick={() => void handleRunAnalyze()}
            className="mt-2.5 w-full rounded-lg bg-zinc-900 py-1.5 text-[11px] font-semibold text-white transition hover:bg-zinc-800 disabled:opacity-40"
          >
            {analyzing ? '正在分析尺码与个性化评分...' : '免费识衣体检'}
          </button>
        </div>

        {/* Structured Fit Report Cards (Figure 5) */}
        {activeAnalysis ? (
          <div className="max-h-[640px] flex-1 space-y-2.5 overflow-y-auto pr-0.5 text-xs">
            {unlinkedTryOnSelected ? (
              <div className="rounded-xl border border-dashed border-amber-300 bg-amber-50/50 p-4 text-center text-xs text-amber-900">
                <div className="font-semibold">当前单品/试穿图暂未关联穿搭体检记录</div>
                <p className="mt-1 text-[11px] text-amber-800">
                  为避免误展示其他衣服的穿搭建议，已清空旧报告。点击上方「免费识衣体检」即可为当前单品生成专属报告。
                </p>
              </div>
            ) : (
              <>
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
                <div className="text-[10px] font-semibold text-emerald-800">确定性尺码推荐</div>
                <div className="mt-1 text-2xl font-bold text-emerald-700">
                  {activeAnalysis.fitReport.recommendedSize ?? '—'}
                </div>
                <div className="mt-0.5 line-clamp-2 text-[10px] text-emerald-900/80">
                  {activeAnalysis.fitReport.summaryHeadline}
                </div>
              </div>

              <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3">
                <div className="flex items-center justify-between text-[10px] font-semibold text-zinc-600">
                  <span>个性化综合评分</span>
                  {activeAnalysis.fitReport.scoreBreakdown ? (
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                        activeAnalysis.fitReport.scoreBreakdown.decisionLabel === '值得入'
                          ? 'bg-emerald-100 text-emerald-800'
                          : activeAnalysis.fitReport.scoreBreakdown.decisionLabel === '建议斟酌'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-red-100 text-red-800'
                      }`}
                    >
                      {activeAnalysis.fitReport.scoreBreakdown.decisionLabel}
                    </span>
                  ) : (
                    <span>0~100</span>
                  )}
                </div>
                <div className="mt-1 text-2xl font-bold text-orange-600">
                  {activeAnalysis.wardrobeScore}
                  <span className="ml-0.5 text-xs font-normal text-zinc-500">分</span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200">
                  <div
                    className="h-full rounded-full bg-orange-500"
                    style={{ width: `${Math.min(100, Math.max(0, activeAnalysis.wardrobeScore))}%` }}
                  />
                </div>
              </div>
            </div>

            {activeAnalysis.fitReport.scoreBreakdown ? (
              <div className="rounded-xl border border-zinc-200 bg-white p-3">
                <button
                  type="button"
                  onClick={() => setShowScoreBreakdown((prev) => !prev)}
                  className="flex w-full items-center justify-between text-[11px] font-bold text-zinc-800"
                >
                  <span>
                    {activeAnalysis.fitReport.scoreBreakdown.items.length} 维权重明细与加减分理由
                  </span>
                  <span className="text-[10px] font-medium text-zinc-500">
                    {showScoreBreakdown ? '收起' : '展开'}
                  </span>
                </button>
                {activeAnalysis.fitReport.scoreBreakdown.priceOmitted ? (
                  <p className="mt-1 rounded-md bg-amber-50 px-2 py-1 text-[10px] text-amber-800">
                    本次未填价格，已将「价格/实用性」权重按比例分摊给其余 {Math.max(1, activeAnalysis.fitReport.scoreBreakdown.items.length - 1)} 项重算总分
                  </p>
                ) : null}
                {!activeAnalysis.fitReport.scoreBreakdown.isPersonalizedRanking ? (
                  <p className="mt-1 rounded-md bg-zinc-100 px-2 py-1 text-[10px] text-zinc-600">
                    当前使用默认权重排序 · 可前往「个人记忆库」自定义 6 维优先级与风格偏好
                  </p>
                ) : null}
                {showScoreBreakdown ? (
                  <div className="mt-2 space-y-2">
                    <div className="space-y-1.5">
                      {activeAnalysis.fitReport.scoreBreakdown.items.map((item) => (
                        <div key={item.key} className="space-y-0.5">
                          <div className="flex items-center justify-between text-[10px]">
                            <span className="font-medium text-zinc-800">
                              {item.rank}. {item.label}
                            </span>
                            <span className="text-zinc-500">
                              权重 {item.weightPct}% · <strong className="text-zinc-900">{item.score}</strong>分
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-100">
                            <div
                              className={`h-full rounded-full ${
                                item.weightPct === 0 ? 'bg-zinc-300' : 'bg-orange-400'
                              }`}
                              style={{ width: `${Math.min(100, Math.max(0, item.score))}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                    {activeAnalysis.fitReport.scoreBreakdown.prosSummary.length > 0 ? (
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 p-2">
                        <div className="text-[10px] font-bold text-emerald-900">加分点</div>
                        <ul className="mt-1 space-y-0.5 text-[10px] text-emerald-800">
                          {activeAnalysis.fitReport.scoreBreakdown.prosSummary.slice(0, 4).map((p, idx) => (
                            <li key={idx}>+ {p}</li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    {activeAnalysis.fitReport.scoreBreakdown.consSummary.length > 0 ? (
                      <div className="rounded-lg border border-rose-200 bg-rose-50/60 p-2">
                        <div className="text-[10px] font-bold text-rose-900">扣分点</div>
                        <ul className="mt-1 space-y-0.5 text-[10px] text-rose-800">
                          {activeAnalysis.fitReport.scoreBreakdown.consSummary.slice(0, 4).map((c, idx) => (
                            <li key={idx}>- {c}</li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {activeAnalysis.fitReport.proportionNote ? (
              <div className="rounded-xl border border-zinc-200 bg-white p-3">
                <div className="text-[10px] font-semibold text-zinc-500">真实身高比例预测</div>
                <p className="mt-1 text-[11px] leading-relaxed text-zinc-800">
                  {activeAnalysis.fitReport.proportionNote}
                </p>
              </div>
            ) : null}

            {activeAnalysis.fitReport.roastWarnings.length > 0 ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                <div className="text-[11px] font-bold text-amber-950">毒舌避雷劝退清单</div>
                <ul className="mt-1.5 space-y-1 text-[11px] text-amber-900">
                  {activeAnalysis.fitReport.roastWarnings.map((w, idx) => (
                    <li key={idx}>• {w}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            {activeAnalysis.fitReport.wardrobeMatchSuggestions &&
            activeAnalysis.fitReport.wardrobeMatchSuggestions.length > 0 ? (
              <div className="rounded-xl border border-zinc-200 bg-white p-3">
                <div className="text-[11px] font-bold text-zinc-800">现有衣橱一衣多搭建议</div>
                <ul className="mt-1.5 space-y-1 text-[11px] text-zinc-600">
                  {activeAnalysis.fitReport.wardrobeMatchSuggestions.map((s, idx) => (
                    <li key={idx}>• {s}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            {/* Compact fabric & size chart toggle */}
            {activeAnalysis.parsedSpecs.sizeChart.length > 0 ? (
              <div className="rounded-xl border border-zinc-200 bg-zinc-50/60 p-3">
                <button
                  type="button"
                  onClick={() => setShowSizeTable((prev) => !prev)}
                  className="flex w-full items-center justify-between text-[11px] font-semibold text-zinc-800"
                >
                  <span>结构化平铺尺码表（{activeAnalysis.parsedSpecs.sizeChart.length} 码）</span>
                  <span className="text-zinc-500">{showSizeTable ? '收起' : '展开'}</span>
                </button>
                {showSizeTable ? (
                  <div className="mt-2 overflow-x-auto">
                    <table className="w-full text-left text-[10px]">
                      <thead className="text-zinc-500">
                        <tr>
                          <th className="py-1 pr-2">尺码</th>
                          <th className="py-1 pr-2">衣长</th>
                          <th className="py-1 pr-2">胸围</th>
                          <th className="py-1">腰围</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-200 text-zinc-700">
                        {activeAnalysis.parsedSpecs.sizeChart.map((row) => (
                          <tr key={row.size}>
                            <td className="py-1 pr-2 font-bold">{row.size}</td>
                            <td className="py-1 pr-2">{row.garmentLengthCm ?? '—'}</td>
                            <td className="py-1 pr-2">{row.chestCm ?? '—'}</td>
                            <td className="py-1">{row.waistCm ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </div>
            ) : null}
              </>
            )}
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-zinc-200 bg-zinc-50 p-6 text-center text-xs text-zinc-400">
            <p className="font-medium text-zinc-600">还没有穿搭体检报告</p>
            <p className="mt-1 text-[11px]">
              从左侧拖拽衣服到槽位框，可选上传尺码表后点击「免费识衣体检」。
            </p>
          </div>
        )}
      </aside>

      {/* Save to PK modal */}
      {showSaveModal && resultImageUrl ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          onClick={() => setShowSaveModal(false)}
        >
          <div
            className="w-full max-w-md space-y-4 rounded-2xl border border-zinc-200 bg-white p-6 shadow-xl"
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
                className="rounded-lg bg-zinc-900 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
              >
                {savingLook ? '保存中...' : '确认保存'}
              </button>
            </div>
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
