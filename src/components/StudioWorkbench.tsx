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
  reconcileLocalAvatarWithPrivacyMode,
  saveLocalTryOnResult,
} from '@/lib/idb-media';
import {
  processLocalAvatarImage,
  processLocalGarmentScreenshot,
} from '@/lib/image-privacy';
import { PLATFORM_TAG_OPTIONS } from '@/lib/looks-shared';
import type { TryOnProviderKind, VlmProviderKind } from '@/lib/quota';
import type { TryOnSlotKey } from '@/lib/tryon-shared';

export type StudioCategoryTab = 'all' | 'top' | 'bottom' | 'outerwear' | 'shoes' | 'accessory';
export type StudioSlotKey = 'top' | 'outerwear' | 'bottom' | 'shoes' | 'accessory';

const CATEGORY_TABS: ReadonlyArray<{ key: StudioCategoryTab; label: string }> = [
  { key: 'all', label: '全部' },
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
  category: Exclude<StudioCategoryTab, 'all'>;
  name: string;
  imageDataUrl: string;
  createdAt: number;
}

interface StudioWorkbenchProps {
  userId: string;
  initialDailyRemaining: number;
  dailyFreeLimit: number;
  defaultTryOnProvider: TryOnProviderKind;
  activeVlmProvider: VlmProviderKind;
  initialAnalyses: SerializedGarmentAnalysis[];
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

export function StudioWorkbench({
  userId,
  initialDailyRemaining,
  dailyFreeLimit,
  defaultTryOnProvider,
  activeVlmProvider,
  initialAnalyses,
}: StudioWorkbenchProps) {
  // Left column: library items + tabs
  const [activeTab, setActiveTab] = useState<StudioCategoryTab>('top');
  const [libraryItems, setLibraryItems] = useState<LibraryGarment[]>([]);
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
  const [sizeChartDataUrls, setSizeChartDataUrls] = useState<string[]>([]);
  const [analyzing, setAnalyzing] = useState(false);
  const [showSizeTable, setShowSizeTable] = useState(false);

  // Error modal
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorDiagnosis, setErrorDiagnosis] = useState<ErrorDiagnosisItem | null>(null);
  const [showErrorModal, setShowErrorModal] = useState(false);
  const [byokNotice, setByokNotice] = useState<string | null>(null);

  const userOverrodeAvatarRef = useRef(false);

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
    const onUpdated = () => {
      userOverrodeAvatarRef.current = false;
      loadAvatar();
    };
    window.addEventListener('fitcheck:avatar-updated', onUpdated);

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(ACCOUNT_LIFECYCLE_CHANNEL);
        channel.onmessage = (event: MessageEvent<AccountLifecycleMessage>) => {
          if (event.data?.userId === userId && event.data.type === 'ACCOUNT_DESTROYED') {
            setAvatarDataUrl(null);
            setSavedDefaultAvatarUrl(null);
            setResultImageUrl(null);
            setLibraryItems([]);
            setEquipped({});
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

  const filteredItems = useMemo(() => {
    if (activeTab === 'all') return libraryItems;
    return libraryItems.filter((item) => item.category === activeTab);
  }, [libraryItems, activeTab]);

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

  async function ingestGarmentFiles(files: File[], targetCategory?: Exclude<StudioCategoryTab, 'all'>) {
    const imageFiles = files.filter((f) => f.type.startsWith('image/'));
    if (imageFiles.length === 0) return;

    const category: Exclude<StudioCategoryTab, 'all'> =
      targetCategory ?? (activeTab === 'all' ? 'top' : activeTab);

    setUploadingFiles(true);
    try {
      const added: LibraryGarment[] = [];
      for (const file of imageFiles) {
        const processed = await processLocalGarmentScreenshot(file);
        const rawName = file.name.replace(/\.[^.]+$/, '').trim();
        const isGeneric = /^(image|pasted-screenshot|blob)$/i.test(rawName);
        added.push({
          id: `g-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          category,
          name: isGeneric ? `${CATEGORY_TABS.find((t) => t.key === category)?.label ?? '单品'}` : rawName.slice(0, 24),
          imageDataUrl: processed.dataUrl,
          createdAt: Date.now(),
        });
      }
      setLibraryItems((prev) => [...added, ...prev]);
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

  function handleDropOnSlot(slotKey: StudioSlotKey, e: DragEvent) {
    e.preventDefault();
    setDragOverSlot(null);

    const draggedId = e.dataTransfer.getData('text/fitcheck-garment-id') || draggingGarmentId;
    if (draggedId) {
      const found = libraryItems.find((item) => item.id === draggedId);
      if (found) {
        setEquipped((prev) => ({ ...prev, [slotKey]: found }));
        setDraggingGarmentId(null);
        return;
      }
    }

    const droppedFiles = Array.from(e.dataTransfer.files ?? []).filter((f) =>
      f.type.startsWith('image/'),
    );
    if (droppedFiles.length > 0) {
      void (async () => {
        const processed = await processLocalGarmentScreenshot(droppedFiles[0]);
        const newItem: LibraryGarment = {
          id: `g-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          category: slotKey,
          name: droppedFiles[0].name.replace(/\.[^.]+$/, '').slice(0, 24) || '拖入单品',
          imageDataUrl: processed.dataUrl,
          createdAt: Date.now(),
        };
        setLibraryItems((prev) => [newItem, ...prev]);
        setEquipped((prev) => ({ ...prev, [slotKey]: newItem }));
      })();
    }
  }

  async function handleTempAvatarUpload(file: File | undefined) {
    if (!file) return;
    try {
      const processed = await processLocalAvatarImage(file, { mode: 'L3_FULL_LOCAL' });
      const url = await blobToDataUrl(processed.blob);
      userOverrodeAvatarRef.current = true;
      setAvatarDataUrl(url);
      setResultImageUrl(null);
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

      if (!res.ok || !data.ok || !data.resultImageDataUrl) {
        showDiagnosisError(
          data.message ?? '试穿生成失败，请稍后重试。',
          diagnoseTryOnError(data.error, res.status),
        );
        return;
      }

      setResultImageUrl(data.resultImageDataUrl);
      setShowOriginalAvatar(false);
      if (typeof data.freeTryOnCreditsRemaining === 'number') {
        updateDailyRemaining(data.freeTryOnCreditsRemaining);
      }

      // Persist result blob to IndexedDB locally
      try {
        const blob = await dataUrlToBlob(data.resultImageDataUrl);
        const saved = await saveLocalTryOnResult(userId, {
          signature: `studio-${Date.now()}`,
          blob,
          providerLabel: defaultTryOnProvider,
          usedByok: Boolean(effectiveByokKey),
          slotSummary: equippedList.map((e) => e.item.name).join(' · ').slice(0, 60),
        });
        setCurrentLocalKey(saved.key);
      } catch {
        setCurrentLocalKey(null);
      }
    } catch {
      showDiagnosisError('网络异常，试穿生成未完成，请稍后重试。', diagnoseTryOnError('UPSTREAM_NETWORK_ERROR', 502));
    } finally {
      setIsGenerating(false);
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
    const targetGarment =
      equipped.top ?? equipped.outerwear ?? equipped.bottom ?? equippedList[0]?.item;
    if (!targetGarment) {
      showDiagnosisError('请先从左侧拖拽至少 1 件衣服到中间槽位框，再进行尺码与穿搭体检。', null);
      return;
    }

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
      if (!res.ok || !data.analysis) {
        showDiagnosisError(
          data.message ?? '识衣体检未成功，请稍后重试。',
          diagnoseVlmError(data.error, res.status),
        );
        return;
      }

      setAnalyses((prev) => [data.analysis!, ...prev.filter((a) => a.id !== data.analysis!.id)]);
      setSelectedAnalysisId(data.analysis.id);
      setSizeChartDataUrls([]);
    } catch {
      showDiagnosisError('网络异常，识衣体检未完成。', diagnoseVlmError('UPSTREAM_NETWORK_ERROR', 502));
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleConfirmSaveLook() {
    if (!resultImageUrl) return;
    setSavingLook(true);
    try {
      let localKey = currentLocalKey;
      if (!localKey) {
        const blob = await dataUrlToBlob(resultImageUrl);
        const saved = await saveLocalTryOnResult(userId, {
          signature: `studio-${Date.now()}`,
          blob,
          providerLabel: defaultTryOnProvider,
          slotSummary: saveTitle.trim() || '试穿搭配',
        });
        localKey = saved.key;
        setCurrentLocalKey(saved.key);
      }

      const slotsSummary: Record<string, { label: string; analysisId: string | null }> = {};
      for (const { slot, item } of equippedList) {
        const apiKey = mapStudioSlotToApiSlot(slot.key);
        slotsSummary[apiKey] = {
          label: item.name.slice(0, 60),
          analysisId: activeAnalysis?.id ?? null,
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
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string };
      if (!res.ok || !data.ok) {
        showDiagnosisError(data.message ?? '保存到试衣库失败。', null);
        return;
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

  return (
    <section
      tabIndex={-1}
      onPaste={handleGlobalPaste}
      className="grid gap-4 rounded-3xl border border-zinc-200/90 bg-[#f6f3ee] p-3 outline-none sm:p-4 lg:grid-cols-12"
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
        <div className="mt-3 grid max-h-[520px] flex-1 grid-cols-2 gap-2.5 overflow-y-auto pr-0.5">
          {filteredItems.length === 0 ? (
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
                onClick={() => setEquipped((prev) => ({ ...prev, [item.category]: item }))}
                className="group relative cursor-grab overflow-hidden rounded-xl border border-zinc-200 bg-white transition hover:border-orange-400 active:cursor-grabbing"
              >
                <button
                  type="button"
                  aria-label="删除单品"
                  onClick={(e) => {
                    e.stopPropagation();
                    setLibraryItems((prev) => prev.filter((x) => x.id !== item.id));
                    setEquipped((prev) => {
                      const next = { ...prev };
                      for (const key of Object.keys(next) as StudioSlotKey[]) {
                        if (next[key]?.id === item.id) delete next[key];
                      }
                      return next;
                    });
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
          <div className="relative flex min-h-[460px] flex-1 items-center justify-center overflow-hidden rounded-2xl border border-zinc-200 bg-[#f2efea] p-2">
            {displayedStageUrl ? (
              <img
                src={displayedStageUrl}
                alt={resultImageUrl && !showOriginalAvatar ? '试穿成片效果' : '专属试衣形象'}
                className="max-h-[500px] w-auto max-w-full rounded-xl object-contain"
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
                        onClick={() =>
                          setEquipped((prev) => {
                            const next = { ...prev };
                            delete next[slot.key];
                            return next;
                          })
                        }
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
      </div>

      {/* ==================== RIGHT COLUMN: YOUR LOOK 穿搭建议（Figure 5） ==================== */}
      <aside className="flex flex-col space-y-3 rounded-2xl border border-zinc-200 bg-white p-4 shadow-xs lg:col-span-4">
        <div className="flex items-center justify-between border-b border-zinc-100 pb-3">
          <div>
            <h2 className="text-sm font-bold tracking-wide text-zinc-900">YOUR LOOK · 穿搭建议</h2>
            <p className="text-[11px] text-zinc-400">
              识衣通道：{activeVlmProvider}（¥0 免费不扣试穿次数）
            </p>
          </div>
          <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 text-[11px] font-bold text-zinc-700">
            完整度 {completenessPct}%
          </span>
        </div>

        {/* Optional garment params / size chart upload */}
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
          <button
            type="button"
            disabled={analyzing || equippedList.length === 0}
            onClick={() => void handleRunAnalyze()}
            className="mt-2.5 w-full rounded-lg bg-zinc-900 py-1.5 text-[11px] font-semibold text-white transition hover:bg-zinc-800 disabled:opacity-40"
          >
            {analyzing ? '正在分析尺码与雷区...' : '免费识衣体检（生成右侧建议）'}
          </button>
        </div>

        {/* Structured Fit Report Cards (Figure 5) */}
        {activeAnalysis ? (
          <div className="max-h-[480px] flex-1 space-y-2.5 overflow-y-auto pr-0.5 text-xs">
            {/* Switch between historical analyses */}
            {analyses.length > 1 ? (
              <select
                value={activeAnalysis.id}
                onChange={(e) => setSelectedAnalysisId(e.target.value)}
                className="w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-[11px] text-zinc-700"
              >
                {analyses.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.title || a.parsedSpecs?.garmentName || '未命名商品'}
                  </option>
                ))}
              </select>
            ) : null}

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
                  <span>衣橱百搭分</span>
                  <span>0~100</span>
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
