'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { ByokKeyManagerCard } from '@/components/ByokKeyManagerCard';
import {
  ACCOUNT_LIFECYCLE_CHANNEL,
  type AccountLifecycleMessage,
  closeAllActiveLocalMediaConnections,
  deleteLocalAvatar,
  deleteLocalGarmentThumb,
  executePrivacyTierTransition,
  executeVerifiedAccountDestroy,
  getLocalAvatar,
  isAvatarIncompatibleWithPrivacyMode,
  listLocalGarmentThumbs,
  reconcileLocalAvatarWithPrivacyMode,
  saveLocalAvatar,
  saveLocalGarmentThumb,
  setLocalDestroyingBarrier,
} from '@/lib/idb-media';
import {
  type FaceMaskStrategy,
  processLocalAvatarImage,
  processLocalWardrobeThumbnail,
} from '@/lib/image-privacy';
import {
  DEFAULT_PRESET_AVATAR_ID,
  PRESET_AVATARS,
  getPresetAvatarById,
  recommendPresetAvatarId,
} from '@/lib/preset-avatars';
import {
  BODY_SHAPE_OPTIONS,
  DESTROY_CONFIRM_PHRASE,
  type PrivacyMode,
  SKIN_TONE_OPTIONS,
  type SerializedBodyProfile,
  type SerializedWardrobeItem,
  type UserMemorySnapshot,
  WARDROBE_CATEGORIES,
  WARDROBE_CATEGORY_LABELS,
  type WardrobeCategory,
} from '@/lib/profile-shared';

interface ProfileMemoryClientProps {
  initialSnapshot: UserMemorySnapshot;
  initialDailyCredits?: number | null;
}

interface QuickWardrobeTemplate {
  name: string;
  category: WardrobeCategory;
  color: string;
  fitStyle: string;
  season: string;
}

const QUICK_WARDROBE_TEMPLATES: readonly QuickWardrobeTemplate[] = [
  {
    name: '浅蓝高腰直筒牛仔裤',
    category: 'bottom',
    color: '浅蓝色',
    fitStyle: '高腰直筒修腿',
    season: '四季常穿',
  },
  {
    name: '纯白重磅正肩短袖T恤',
    category: 'top',
    color: '白色',
    fitStyle: '正肩微宽松',
    season: '春夏',
  },
  {
    name: '黑色垂感高腰西装阔腿裤',
    category: 'bottom',
    color: '黑色',
    fitStyle: '高腰阔腿垂坠',
    season: '四季常穿',
  },
  {
    name: '卡其色经典双排扣中长风衣',
    category: 'outerwear',
    color: '卡其色',
    fitStyle: 'H型廓形过膝',
    season: '春秋',
  },
  {
    name: '米杏色软糯V领针织开衫',
    category: 'outerwear',
    color: '米杏色',
    fitStyle: '合身短款',
    season: '春秋',
  },
  {
    name: '深灰复古厚底老爹运动鞋',
    category: 'accessory',
    color: '深灰色',
    fitStyle: '休闲增高百搭',
    season: '四季常穿',
  },
];

const SUGGESTED_LIKED_TAGS = ['高腰显腿长', '正肩利落', '纯棉亲肤', '垂感抗皱', '极简通勤'];
const SUGGESTED_AVOID_TAGS = [
  '避雷落肩泡泡袖显壮',
  '避雷高涤纶易起球闷汗',
  '避雷超长款压个子',
  '避雷低腰显腿短',
  '避雷荧光色显黑',
];

type MeasurementFieldKey = 'heightCm' | 'weightKg' | 'chestCm' | 'waistCm' | 'hipCm' | 'shoulderCm';

const MEASUREMENT_RULES: Record<
  MeasurementFieldKey,
  { label: string; min: number; max: number; required: boolean }
> = {
  heightCm: { label: '身高(cm)', min: 120, max: 230, required: true },
  weightKg: { label: '体重(kg)', min: 25, max: 250, required: true },
  chestCm: { label: '胸围(cm)', min: 50, max: 180, required: false },
  waistCm: { label: '腰围(cm)', min: 40, max: 180, required: false },
  hipCm: { label: '臀围(cm)', min: 50, max: 190, required: false },
  shoulderCm: { label: '肩宽(cm)', min: 25, max: 75, required: false },
};

function validateMeasurementField(key: MeasurementFieldKey, raw: string): string | null {
  const rule = MEASUREMENT_RULES[key];
  const trimmed = raw.trim();
  if (!trimmed) {
    return rule.required ? `请填写${rule.label}` : null;
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < rule.min || num > rule.max) {
    return `${rule.label}需在 ${rule.min} ~ ${rule.max} 之间`;
  }
  return null;
}

function formatNullableNumber(val: number | null | undefined): string {
  return val !== null && val !== undefined ? String(val) : '';
}

function profileToMeasurementStrings(
  profile: SerializedBodyProfile | null,
): Record<MeasurementFieldKey, string> {
  return {
    heightCm: profile ? String(profile.heightCm) : '',
    weightKg: profile ? String(profile.weightKg) : '',
    chestCm: formatNullableNumber(profile?.chestCm),
    waistCm: formatNullableNumber(profile?.waistCm),
    hipCm: formatNullableNumber(profile?.hipCm),
    shoulderCm: formatNullableNumber(profile?.shoulderCm),
  };
}

function formatAvatarPrivacyBadge(meta: LocalAvatarUiMeta): string {
  if (meta.mode !== 'L2_BLUR_FACE') {
    return '本机隔离原图';
  }
  const ratioPct = Math.round((meta.headMaskRatio ?? 0.24) * 100);
  if (meta.maskStrategy === 'face-detector+top-band') {
    return `已遮挡 ${meta.detectedFaceCount ?? 1} 处面部 + 顶部 ${ratioPct}% 全宽带`;
  }
  if (meta.maskStrategy === 'face-detector') {
    return `已自动遮挡 ${meta.detectedFaceCount ?? 1} 处面部`;
  }
  return `已遮挡顶部 ${ratioPct}% 全宽安全带`;
}

interface LocalAvatarUiMeta {
  mode: 'L2_BLUR_FACE' | 'L3_FULL_LOCAL';
  width: number;
  height: number;
  sizeKb: number;
  headMaskRatio?: number;
  overlayTopBand?: boolean;
  maskStrategy?: FaceMaskStrategy;
  detectedFaceCount?: number;
  updatedAt: string;
}

interface StagedL2AvatarDraft {
  blob: Blob;
  previewUrl: string;
  meta: LocalAvatarUiMeta;
}

export function ProfileMemoryClient({
  initialSnapshot,
  initialDailyCredits = null,
}: ProfileMemoryClientProps) {
  const router = useRouter();
  const uid = useId();

  const initialManualPreset =
    initialSnapshot.bodyProfile?.presetAvatarLocked === true
      ? initialSnapshot.bodyProfile.presetAvatarId
      : null;

  // Privacy & Avatar states
  const [privacyMode, setPrivacyMode] = useState<PrivacyMode>(initialSnapshot.privacyMode);
  const [manualPresetAvatarId, setManualPresetAvatarId] = useState<string | null>(
    initialManualPreset,
  );
  const [headMaskRatio, setHeadMaskRatio] = useState<number>(0.24);
  const [overlayTopBand, setOverlayTopBand] = useState<boolean>(true);
  const [stagedL2Draft, setStagedL2Draft] = useState<StagedL2AvatarDraft | null>(null);
  const [localAvatarPreviewUrl, setLocalAvatarPreviewUrl] = useState<string | null>(null);
  const [localAvatarMeta, setLocalAvatarMeta] = useState<LocalAvatarUiMeta | null>(null);
  const [privacySyncing, setPrivacySyncing] = useState(false);
  const [avatarProcessing, setAvatarProcessing] = useState(false);
  const [previewRecomputing, setPreviewRecomputing] = useState(false);
  const [privacyStatusMsg, setPrivacyStatusMsg] = useState<string | null>(null);
  const [privacyErrorMsg, setPrivacyErrorMsg] = useState<string | null>(null);

  // BodyProfile & StyleMemory states
  const [measurements, setMeasurements] = useState<Record<MeasurementFieldKey, string>>(() =>
    profileToMeasurementStrings(initialSnapshot.bodyProfile),
  );
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<MeasurementFieldKey, string>>>({});
  const [bodyShape, setBodyShape] = useState<string>(initialSnapshot.bodyProfile?.bodyShape ?? '');
  const [skinTone, setSkinTone] = useState<string>(initialSnapshot.bodyProfile?.skinTone ?? '');
  const [likedTags, setLikedTags] = useState<string[]>(
    initialSnapshot.bodyProfile?.styleMemory.liked ?? [],
  );
  const [avoidTags, setAvoidTags] = useState<string[]>(
    initialSnapshot.bodyProfile?.styleMemory.avoid ?? [],
  );
  const [newLikedInput, setNewLikedInput] = useState('');
  const [newAvoidInput, setNewAvoidInput] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileBanner, setProfileBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null,
  );

  // Wardrobe states
  const [wardrobeItems, setWardrobeItems] = useState<SerializedWardrobeItem[]>(
    initialSnapshot.wardrobeItems,
  );
  const [wardrobeThumbUrls, setWardrobeThumbUrls] = useState<Record<string, string>>({});
  const [wName, setWName] = useState('');
  const [wCategory, setWCategory] = useState<WardrobeCategory>('bottom');
  const [wColor, setWColor] = useState('');
  const [wFitStyle, setWFitStyle] = useState('');
  const [wSeason, setWSeason] = useState('四季常穿');
  const [pendingThumbBlob, setPendingThumbBlob] = useState<Blob | null>(null);
  const [pendingThumbPreview, setPendingThumbPreview] = useState<string | null>(null);
  const [addingWardrobe, setAddingWardrobe] = useState(false);
  const [deletingItemId, setDeletingItemId] = useState<string | null>(null);
  const [wardrobeBanner, setWardrobeBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null,
  );

  // Destroy modal states
  const destroyDialogRef = useRef<HTMLDialogElement | null>(null);
  const [destroyConfirmInput, setDestroyConfirmInput] = useState('');
  const [destroying, setDestroying] = useState(false);
  const [destroyError, setDestroyError] = useState<string | null>(null);

  // Synchronous guards, sequence counters, and ObjectURL cleanup registries
  const unmountedRef = useRef(false);
  const destroyingRef = useRef(false);
  const privacySyncingRef = useRef(false);
  const savingProfileRef = useRef(false);
  const addingWardrobeRef = useRef(false);
  const deletingItemRef = useRef(false);
  const mediaOpSeqRef = useRef(0);
  const currentPrivacyModeRef = useRef<PrivacyMode>(initialSnapshot.privacyMode);

  const inputRefs = useRef<Partial<Record<MeasurementFieldKey, HTMLInputElement | null>>>({});
  const avatarUrlRef = useRef<string | null>(null);
  const stagedL2UrlRef = useRef<string | null>(null);
  const stagedL2RawFileRef = useRef<Blob | null>(null);
  const previewDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localAvatarMetaRef = useRef<LocalAvatarUiMeta | null>(null);
  const thumbUrlsRef = useRef<Record<string, string>>({});
  const pendingThumbUrlRef = useRef<string | null>(null);

  function clearPreviewDebounceTimer() {
    if (previewDebounceTimerRef.current !== null) {
      clearTimeout(previewDebounceTimerRef.current);
      previewDebounceTimerRef.current = null;
    }
  }

  function releaseStagedL2DraftMemory() {
    clearPreviewDebounceTimer();
    stagedL2RawFileRef.current = null;
    if (stagedL2UrlRef.current) {
      URL.revokeObjectURL(stagedL2UrlRef.current);
      stagedL2UrlRef.current = null;
    }
  }

  function releaseAllPreviewObjectUrls() {
    releaseStagedL2DraftMemory();
    if (avatarUrlRef.current) {
      URL.revokeObjectURL(avatarUrlRef.current);
      avatarUrlRef.current = null;
    }
    for (const url of Object.values(thumbUrlsRef.current)) {
      URL.revokeObjectURL(url);
    }
    thumbUrlsRef.current = {};
    if (pendingThumbUrlRef.current) {
      URL.revokeObjectURL(pendingThumbUrlRef.current);
      pendingThumbUrlRef.current = null;
    }
  }

  useEffect(() => {
    unmountedRef.current = false;

    async function hydrateLocalMedia() {
      try {
        try {
          const reconciled = await reconcileLocalAvatarWithPrivacyMode(
            initialSnapshot.userId,
            currentPrivacyModeRef.current,
          );
          if (!unmountedRef.current && !destroyingRef.current) {
            if (reconciled.purgedLegacyL2) {
              setPrivacyStatusMsg('已清理旧格式遮脸缓存，请重新选择照片生成新版可叠加全宽遮罩图');
            }
            const storedAvatar = reconciled.storedAvatar;
            if (storedAvatar) {
              const objUrl = URL.createObjectURL(storedAvatar.blob);
              if (avatarUrlRef.current) URL.revokeObjectURL(avatarUrlRef.current);
              avatarUrlRef.current = objUrl;
              const hydratedMeta: LocalAvatarUiMeta = {
                mode: storedAvatar.mode,
                width: storedAvatar.width,
                height: storedAvatar.height,
                sizeKb: Math.max(1, Math.round(storedAvatar.blob.size / 1024)),
                headMaskRatio: storedAvatar.headMaskRatio,
                overlayTopBand: storedAvatar.overlayTopBand,
                maskStrategy: storedAvatar.maskStrategy,
                detectedFaceCount: storedAvatar.detectedFaceCount,
                updatedAt: storedAvatar.updatedAt,
              };
              localAvatarMetaRef.current = hydratedMeta;
              setLocalAvatarPreviewUrl(objUrl);
              setLocalAvatarMeta(hydratedMeta);
              if (storedAvatar.headMaskRatio) {
                setHeadMaskRatio(storedAvatar.headMaskRatio);
              }
              if (storedAvatar.overlayTopBand !== undefined) {
                setOverlayTopBand(storedAvatar.overlayTopBand);
              }
            }
          }
        } catch {
          if (!unmountedRef.current) {
            setPrivacyErrorMsg(
              '检测到本机残留与当前隐私档位不兼容的旧照片且暂时被占用无法自动清理，请关闭其他标签页后刷新或手动清除',
            );
          }
        }

        const storedThumbs = await listLocalGarmentThumbs(initialSnapshot.userId);
        if (!unmountedRef.current && !destroyingRef.current && storedThumbs.length > 0) {
          const nextMap: Record<string, string> = {};
          for (const rec of storedThumbs) {
            if (rec.itemId.startsWith('analysis:')) continue;
            nextMap[rec.itemId] = URL.createObjectURL(rec.blob);
          }
          for (const oldUrl of Object.values(thumbUrlsRef.current)) {
            URL.revokeObjectURL(oldUrl);
          }
          thumbUrlsRef.current = nextMap;
          setWardrobeThumbUrls(nextMap);
        }
      } catch {
        // IndexedDB may be unavailable in strict private browsing; degrade gracefully.
      }
    }

    void hydrateLocalMedia();

    // Multi-tab lifecycle sync: activate/release module-level write barrier & ObjectURLs across tabs.
    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(ACCOUNT_LIFECYCLE_CHANNEL);
        channel.onmessage = (event: MessageEvent<AccountLifecycleMessage>) => {
          const msg = event.data;
          if (!msg || msg.userId !== initialSnapshot.userId) return;
          if (msg.type === 'ACCOUNT_DESTROYING') {
            setLocalDestroyingBarrier(initialSnapshot.userId, true);
            destroyingRef.current = true;
            setDestroying(true);
            mediaOpSeqRef.current += 1;
            closeAllActiveLocalMediaConnections();
            releaseAllPreviewObjectUrls();
            setStagedL2Draft(null);
            localAvatarMetaRef.current = null;
            setLocalAvatarPreviewUrl(null);
            setLocalAvatarMeta(null);
            setWardrobeThumbUrls({});
            setPendingThumbBlob(null);
            setPendingThumbPreview(null);
          } else if (msg.type === 'ACCOUNT_DESTROY_ABORTED') {
            setLocalDestroyingBarrier(initialSnapshot.userId, false);
            destroyingRef.current = false;
            setDestroying(false);
          } else if (msg.type === 'ACCOUNT_DESTROYED') {
            router.push('/auth?destroyed=1');
            router.refresh();
          } else if (msg.type === 'PRIVACY_TIER_CHANGED') {
            currentPrivacyModeRef.current = msg.privacyMode;
            setPrivacyMode(msg.privacyMode);
            releaseStagedL2DraftMemory();
            setStagedL2Draft(null);
            const currentMeta = localAvatarMetaRef.current;
            if (currentMeta && isAvatarIncompatibleWithPrivacyMode(currentMeta, msg.privacyMode)) {
              if (avatarUrlRef.current) {
                URL.revokeObjectURL(avatarUrlRef.current);
                avatarUrlRef.current = null;
              }
              localAvatarMetaRef.current = null;
              setLocalAvatarPreviewUrl(null);
              setLocalAvatarMeta(null);
            }
          }
        };
      } catch {
        channel = null;
      }
    }

    return () => {
      unmountedRef.current = true;
      mediaOpSeqRef.current += 1;
      channel?.close();
      releaseAllPreviewObjectUrls();
    };
  }, [initialSnapshot.userId, router]);

  const parsedHeight = Number(measurements.heightCm);
  const parsedWeight = Number(measurements.weightKg);
  const recommendedAvatarId =
    Number.isFinite(parsedHeight) &&
    parsedHeight >= 120 &&
    parsedHeight <= 230 &&
    Number.isFinite(parsedWeight) &&
    parsedWeight >= 25 &&
    parsedWeight <= 250
      ? recommendPresetAvatarId({
          heightCm: parsedHeight,
          weightKg: parsedWeight,
          bodyShape,
        })
      : DEFAULT_PRESET_AVATAR_ID;

  const effectivePresetAvatarId = manualPresetAvatarId ?? recommendedAvatarId;
  const activePresetAvatar = getPresetAvatarById(effectivePresetAvatarId);
  const isProfileOrPrivacyBusy =
    privacySyncing || savingProfile || avatarProcessing || previewRecomputing || destroying;
  const isSliderDisabled = privacySyncing || savingProfile || avatarProcessing || destroying;

  function clearAvatarPreviewState() {
    releaseStagedL2DraftMemory();
    setStagedL2Draft(null);
    if (avatarUrlRef.current) {
      URL.revokeObjectURL(avatarUrlRef.current);
      avatarUrlRef.current = null;
    }
    localAvatarMetaRef.current = null;
    setLocalAvatarPreviewUrl(null);
    setLocalAvatarMeta(null);
  }

  /**
   * Delegates privacy tier & preset avatar transition to `executePrivacyTierTransition`,
   * which runs independently of React component unmounting so navigating away mid-request
   * NEVER skips deleting higher-exposure L3 local photos, and completion is only announced
   * AFTER physical removal is verified.
   */
  async function handleSelectPrivacyTier(
    nextMode: PrivacyMode,
    explicitPresetId?: string | null,
  ) {
    if (
      destroyingRef.current ||
      privacySyncingRef.current ||
      savingProfileRef.current ||
      avatarProcessing
    ) {
      return;
    }

    const prevMode = currentPrivacyModeRef.current;
    const prevManualPreset = manualPresetAvatarId;
    const hasExplicitPresetChange = explicitPresetId !== undefined;

    // Immediately drop any unsaved L2 raw source file in memory when changing privacy settings.
    mediaOpSeqRef.current += 1;
    releaseStagedL2DraftMemory();
    setStagedL2Draft(null);

    privacySyncingRef.current = true;
    setPrivacySyncing(true);
    setPrivacyErrorMsg(null);
    setPrivacyStatusMsg('正在同步隐私设置并核验本机照片...');

    try {
      const outcome = await executePrivacyTierTransition({
        userId: initialSnapshot.userId,
        prevMode,
        nextMode,
        prevManualPresetId: prevManualPreset,
        explicitPresetId,
      });

      currentPrivacyModeRef.current = outcome.privacyMode;
      if (unmountedRef.current) {
        return;
      }

      setPrivacyMode(outcome.privacyMode);

      if (!outcome.ok) {
        setPrivacyErrorMsg(outcome.errorMessage);
        setPrivacyStatusMsg(null);
        return;
      }

      if (outcome.purgedIncompatiblePhoto) {
        clearAvatarPreviewState();
      }

      if (hasExplicitPresetChange) {
        if (outcome.presetPersisted) {
          setManualPresetAvatarId(
            outcome.presetAvatarLocked ? (outcome.presetAvatarId ?? null) : null,
          );
        } else {
          setManualPresetAvatarId(explicitPresetId ?? null);
        }
      }

      let statusNote = '隐私设置已保存生效';
      if (outcome.purgedIncompatiblePhoto) {
        statusNote +=
          nextMode === 'L1_PRESET'
            ? '（已核验清空本机旧照片，保持 L1 零照片状态）'
            : '（已核验清除旧的 L3 未遮脸照片，请重新选图生成 L2 本地遮脸照）';
      } else if (hasExplicitPresetChange && !outcome.presetPersisted) {
        statusNote = '隐私档位已生效；素体偏好将在下方填写身高体重并保存建档时一并写入档案';
      } else if (hasExplicitPresetChange && explicitPresetId === null && outcome.presetPersisted) {
        statusNote = '已恢复按身材参数自动匹配推荐素体';
      }

      setPrivacyStatusMsg(statusNote);
      router.refresh();
    } finally {
      privacySyncingRef.current = false;
      if (!unmountedRef.current) {
        setPrivacySyncing(false);
      }
    }
  }

  async function buildStagedL2Preview(
    rawBlob: Blob,
    targetRatio: number,
    targetOverlayTopBand: boolean,
    isSliderAdjustment = false,
  ) {
    const opSeq = ++mediaOpSeqRef.current;
    if (isSliderAdjustment) {
      setPreviewRecomputing(true);
    } else {
      setAvatarProcessing(true);
    }
    setPrivacyErrorMsg(null);
    if (!isSliderAdjustment) {
      setPrivacyStatusMsg(null);
    }

    try {
      const processed = await processLocalAvatarImage(rawBlob, {
        mode: 'L2_BLUR_FACE',
        maxDimension: 1280,
        headMaskRatio: targetRatio,
        overlayTopBand: targetOverlayTopBand,
      });

      if (unmountedRef.current || destroyingRef.current || opSeq !== mediaOpSeqRef.current) {
        return;
      }

      if (stagedL2UrlRef.current) {
        URL.revokeObjectURL(stagedL2UrlRef.current);
      }
      const previewUrl = URL.createObjectURL(processed.blob);
      stagedL2UrlRef.current = previewUrl;
      const sizeKb = Math.max(1, Math.round(processed.blob.size / 1024));
      const draftMeta: LocalAvatarUiMeta = {
        mode: 'L2_BLUR_FACE',
        width: processed.width,
        height: processed.height,
        sizeKb,
        headMaskRatio: targetRatio,
        overlayTopBand: targetOverlayTopBand,
        maskStrategy: processed.maskStrategy,
        detectedFaceCount: processed.detectedFaceCount,
        updatedAt: new Date().toISOString(),
      };
      setStagedL2Draft({
        blob: processed.blob,
        previewUrl,
        meta: draftMeta,
      });
      setPrivacyStatusMsg(
        '已在内存生成遮脸效果预览（尚未写入本机存储）——可拖动滑块实时调整范围，确认完全遮住面部后点击「确认遮挡效果并存入本机」',
      );
    } catch (err) {
      if (unmountedRef.current) return;
      releaseStagedL2DraftMemory();
      setStagedL2Draft(null);
      setPrivacyErrorMsg(err instanceof Error ? err.message : '本地处理全身照失败');
    } finally {
      if (!unmountedRef.current && opSeq === mediaOpSeqRef.current) {
        setPreviewRecomputing(false);
        setAvatarProcessing(false);
      } else if (!unmountedRef.current && !isSliderAdjustment) {
        setAvatarProcessing(false);
      }
    }
  }

  function scheduleStagedL2PreviewRecompute(nextRatio: number, nextOverlayTopBand: boolean) {
    const rawFile = stagedL2RawFileRef.current;
    if (!rawFile) return;
    clearPreviewDebounceTimer();
    setPreviewRecomputing(true);
    previewDebounceTimerRef.current = setTimeout(() => {
      previewDebounceTimerRef.current = null;
      if (stagedL2RawFileRef.current && !unmountedRef.current && !destroyingRef.current) {
        void buildStagedL2Preview(
          stagedL2RawFileRef.current,
          nextRatio,
          nextOverlayTopBand,
          true,
        );
      }
    }, 90);
  }

  async function handleConfirmSaveStagedL2Avatar() {
    if (
      !stagedL2Draft ||
      destroyingRef.current ||
      privacySyncingRef.current ||
      avatarProcessing ||
      currentPrivacyModeRef.current !== 'L2_BLUR_FACE'
    ) {
      return;
    }

    const draftToSave = stagedL2Draft;
    const opSeq = ++mediaOpSeqRef.current;
    setAvatarProcessing(true);
    setPrivacyErrorMsg(null);

    try {
      const saved = await saveLocalAvatar(initialSnapshot.userId, {
        mode: 'L2_BLUR_FACE',
        blob: draftToSave.blob,
        width: draftToSave.meta.width,
        height: draftToSave.meta.height,
        headMaskRatio: draftToSave.meta.headMaskRatio,
        overlayTopBand: draftToSave.meta.overlayTopBand,
        maskStrategy: draftToSave.meta.maskStrategy,
        detectedFaceCount: draftToSave.meta.detectedFaceCount,
      });

      // Immediately destroy raw source file in memory upon commit!
      releaseStagedL2DraftMemory();
      if (unmountedRef.current || destroyingRef.current || opSeq !== mediaOpSeqRef.current) {
        return;
      }

      setStagedL2Draft(null);
      if (avatarUrlRef.current) {
        URL.revokeObjectURL(avatarUrlRef.current);
      }
      const nextUrl = URL.createObjectURL(saved.blob);
      avatarUrlRef.current = nextUrl;
      const sizeKb = Math.max(1, Math.round(saved.blob.size / 1024));
      const nextMeta: LocalAvatarUiMeta = {
        mode: saved.mode,
        width: saved.width,
        height: saved.height,
        sizeKb,
        headMaskRatio: saved.headMaskRatio,
        overlayTopBand: saved.overlayTopBand,
        maskStrategy: saved.maskStrategy,
        detectedFaceCount: saved.detectedFaceCount,
        updatedAt: saved.updatedAt,
      };
      localAvatarMetaRef.current = nextMeta;
      setLocalAvatarPreviewUrl(nextUrl);
      setLocalAvatarMeta(nextMeta);

      const ratioPct = Math.round((saved.headMaskRatio ?? 0.24) * 100);
      let maskDetail = `已对顶部 ${ratioPct}% 全宽区域执行物理像素擦除`;
      if (saved.maskStrategy === 'face-detector+top-band') {
        maskDetail = `已物理擦除 ${saved.detectedFaceCount ?? 1} 处检测面部并叠加顶部 ${ratioPct}% 全宽安全遮罩`;
      } else if (saved.maskStrategy === 'face-detector') {
        maskDetail = `已自动检测并物理擦除 ${saved.detectedFaceCount ?? 1} 处面部像素`;
      }
      setPrivacyStatusMsg(`${maskDetail}，已存入本机 IndexedDB（${sizeKb} KB，内存原图已销毁，0 字节上传云端）`);
    } catch (err) {
      if (!unmountedRef.current) {
        setPrivacyErrorMsg(err instanceof Error ? err.message : '保存本地遮脸照失败');
      }
    } finally {
      if (!unmountedRef.current) {
        setAvatarProcessing(false);
      }
    }
  }

  function handleDiscardStagedL2Avatar() {
    if (avatarProcessing) return;
    mediaOpSeqRef.current += 1;
    releaseStagedL2DraftMemory();
    setPreviewRecomputing(false);
    setStagedL2Draft(null);
    setPrivacyStatusMsg('已放弃本次选图，内存中的临时原图已释放');
  }

  async function handleAvatarFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || destroyingRef.current || privacySyncingRef.current || avatarProcessing) return;

    const lockedMode: 'L2_BLUR_FACE' | 'L3_FULL_LOCAL' =
      currentPrivacyModeRef.current === 'L3_FULL_LOCAL' ? 'L3_FULL_LOCAL' : 'L2_BLUR_FACE';

    if (lockedMode === 'L2_BLUR_FACE') {
      // Stage in memory first so the user can inspect the masked preview and adjust headMaskRatio / overlayTopBand BEFORE persisting!
      stagedL2RawFileRef.current = file;
      await buildStagedL2Preview(file, headMaskRatio, overlayTopBand);
      return;
    }

    const opSeq = ++mediaOpSeqRef.current;
    setAvatarProcessing(true);
    setPrivacyErrorMsg(null);
    setPrivacyStatusMsg(null);

    try {
      const processed = await processLocalAvatarImage(file, {
        mode: 'L3_FULL_LOCAL',
        maxDimension: 1280,
      });

      if (unmountedRef.current || destroyingRef.current || opSeq !== mediaOpSeqRef.current) {
        return;
      }

      const saved = await saveLocalAvatar(initialSnapshot.userId, {
        mode: 'L3_FULL_LOCAL',
        blob: processed.blob,
        width: processed.width,
        height: processed.height,
        maskStrategy: processed.maskStrategy,
        detectedFaceCount: processed.detectedFaceCount,
      });

      if (unmountedRef.current || destroyingRef.current || opSeq !== mediaOpSeqRef.current) {
        return;
      }

      if (avatarUrlRef.current) {
        URL.revokeObjectURL(avatarUrlRef.current);
      }
      const nextUrl = URL.createObjectURL(saved.blob);
      avatarUrlRef.current = nextUrl;
      const sizeKb = Math.max(1, Math.round(saved.blob.size / 1024));
      const nextMeta: LocalAvatarUiMeta = {
        mode: saved.mode,
        width: saved.width,
        height: saved.height,
        sizeKb,
        maskStrategy: saved.maskStrategy,
        detectedFaceCount: saved.detectedFaceCount,
        updatedAt: saved.updatedAt,
      };
      localAvatarMetaRef.current = nextMeta;
      setLocalAvatarPreviewUrl(nextUrl);
      setLocalAvatarMeta(nextMeta);
      setPrivacyStatusMsg(`已在浏览器本地压缩并存入本机 IndexedDB（${sizeKb} KB，0 字节上传云端）`);
    } catch (err) {
      if (unmountedRef.current) return;
      setPrivacyErrorMsg(err instanceof Error ? err.message : '本地处理全身照失败');
    } finally {
      if (!unmountedRef.current) {
        setAvatarProcessing(false);
      }
    }
  }

  async function handleClearLocalAvatar() {
    if (destroyingRef.current || privacySyncingRef.current || avatarProcessing) return;
    setPrivacyErrorMsg(null);
    mediaOpSeqRef.current += 1;
    try {
      await deleteLocalAvatar(initialSnapshot.userId);
      const residual = await getLocalAvatar(initialSnapshot.userId);
      if (residual !== null) {
        throw new Error('本机照片仍被占用');
      }
      clearAvatarPreviewState();
      setPrivacyStatusMsg('已从本机浏览器 IndexedDB 移除全身照');
    } catch {
      setPrivacyErrorMsg('清理本机照片失败，请关闭其他占用标签页后重试');
    }
  }

  function handleMeasurementChange(key: MeasurementFieldKey, value: string) {
    setMeasurements(prev => ({ ...prev, [key]: value }));
    if (fieldErrors[key]) {
      const check = validateMeasurementField(key, value);
      if (!check) {
        setFieldErrors(prev => {
          const copy = { ...prev };
          delete copy[key];
          return copy;
        });
      }
    }
  }

  function handleMeasurementBlur(key: MeasurementFieldKey) {
    const value = measurements[key];
    if (!value.trim() && !MEASUREMENT_RULES[key].required) {
      return;
    }
    const err = validateMeasurementField(key, value);
    setFieldErrors(prev => {
      const copy = { ...prev };
      if (err) {
        copy[key] = err;
      } else {
        delete copy[key];
      }
      return copy;
    });
  }

  function addTagToList(kind: 'liked' | 'avoid', rawValue: string) {
    const cleaned = rawValue.trim().slice(0, 32);
    if (!cleaned) return;
    if (kind === 'liked') {
      setLikedTags(prev => (prev.includes(cleaned) || prev.length >= 30 ? prev : [...prev, cleaned]));
      setNewLikedInput('');
    } else {
      setAvoidTags(prev => (prev.includes(cleaned) || prev.length >= 30 ? prev : [...prev, cleaned]));
      setNewAvoidInput('');
    }
  }

  async function handleSaveBodyProfile(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingProfileRef.current || privacySyncingRef.current || destroyingRef.current) return;
    setProfileBanner(null);

    const orderedKeys: MeasurementFieldKey[] = [
      'heightCm',
      'weightKg',
      'chestCm',
      'waistCm',
      'hipCm',
      'shoulderCm',
    ];
    const nextErrors: Partial<Record<MeasurementFieldKey, string>> = {};
    let firstInvalidKey: MeasurementFieldKey | null = null;

    for (const key of orderedKeys) {
      const err = validateMeasurementField(key, measurements[key]);
      if (err) {
        nextErrors[key] = err;
        if (!firstInvalidKey) firstInvalidKey = key;
      }
    }

    if (firstInvalidKey) {
      setFieldErrors(nextErrors);
      inputRefs.current[firstInvalidKey]?.focus();
      return;
    }

    savingProfileRef.current = true;
    setSavingProfile(true);
    try {
      // Do NOT send `privacyMode` in body-profile PUT so it never overwrites `PATCH /api/profile`.
      // Pass `presetAvatarId: manualPresetAvatarId` (null when unlocked -> server recomputes auto recommendation!).
      const response = await fetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          heightCm: measurements.heightCm,
          weightKg: measurements.weightKg,
          chestCm: measurements.chestCm || null,
          waistCm: measurements.waistCm || null,
          hipCm: measurements.hipCm || null,
          shoulderCm: measurements.shoulderCm || null,
          bodyShape: bodyShape || null,
          skinTone: skinTone || null,
          presetAvatarId: manualPresetAvatarId,
          styleMemory: {
            liked: likedTags,
            avoid: avoidTags,
          },
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        message?: string;
        snapshot?: UserMemorySnapshot;
      };
      if (unmountedRef.current) return;

      if (!response.ok || !data.snapshot) {
        setProfileBanner({
          type: 'err',
          text: data.message ?? '保存身材与偏好档案失败，请检查输入',
        });
        return;
      }

      const savedProfile = data.snapshot.bodyProfile;
      if (savedProfile) {
        setMeasurements(profileToMeasurementStrings(savedProfile));
        setBodyShape(savedProfile.bodyShape ?? '');
        setSkinTone(savedProfile.skinTone ?? '');
        setLikedTags(savedProfile.styleMemory.liked);
        setAvoidTags(savedProfile.styleMemory.avoid);
        // Preserve auto-follow mode (`null`) unless user explicitly locked a preset!
        setManualPresetAvatarId(
          savedProfile.presetAvatarLocked ? savedProfile.presetAvatarId : null,
        );
      }

      setProfileBanner({
        type: 'ok',
        text: '身材档案与审美雷区记忆已持久化保存，刷新页面后长期生效',
      });
      router.refresh();
    } catch {
      if (!unmountedRef.current) {
        setProfileBanner({ type: 'err', text: '网络异常，请检查本地服务状态' });
      }
    } finally {
      savingProfileRef.current = false;
      if (!unmountedRef.current) {
        setSavingProfile(false);
      }
    }
  }

  async function handleWardrobeThumbSelect(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || destroyingRef.current) return;

    const opSeq = ++mediaOpSeqRef.current;
    setWardrobeBanner(null);
    try {
      const { blob, dominantColor } = await processLocalWardrobeThumbnail(file);
      if (unmountedRef.current || destroyingRef.current || opSeq !== mediaOpSeqRef.current) {
        return;
      }
      if (pendingThumbUrlRef.current) {
        URL.revokeObjectURL(pendingThumbUrlRef.current);
      }
      const previewUrl = URL.createObjectURL(blob);
      pendingThumbUrlRef.current = previewUrl;
      setPendingThumbBlob(blob);
      setPendingThumbPreview(previewUrl);
      if (!wColor.trim()) {
        setWColor(dominantColor);
      }
    } catch (err) {
      if (!unmountedRef.current) {
        setWardrobeBanner({
          type: 'err',
          text: err instanceof Error ? err.message : '读取单品图片失败',
        });
      }
    }
  }

  async function submitWardrobeItem(payload: {
    name: string;
    category: WardrobeCategory;
    color: string;
    fitStyle: string;
    season: string;
    thumbBlob?: Blob | null;
  }) {
    if (addingWardrobeRef.current || destroyingRef.current) return;
    addingWardrobeRef.current = true;
    setAddingWardrobe(true);
    setWardrobeBanner(null);

    try {
      const response = await fetch('/api/profile/wardrobe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: payload.name,
          category: payload.category,
          color: payload.color,
          fitStyle: payload.fitStyle,
          season: payload.season,
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        message?: string;
        item?: SerializedWardrobeItem;
      };
      if (unmountedRef.current || destroyingRef.current) return;

      if (!response.ok || !data.item) {
        setWardrobeBanner({ type: 'err', text: data.message ?? '添加衣橱单品失败' });
        return;
      }

      const createdItem = data.item;
      let thumbWarning = '';
      if (payload.thumbBlob && !destroyingRef.current) {
        try {
          await saveLocalGarmentThumb(initialSnapshot.userId, createdItem.id, payload.thumbBlob);
          if (!unmountedRef.current && !destroyingRef.current) {
            const itemThumbUrl = URL.createObjectURL(payload.thumbBlob);
            thumbUrlsRef.current[createdItem.id] = itemThumbUrl;
            setWardrobeThumbUrls(prev => ({ ...prev, [createdItem.id]: itemThumbUrl }));
          }
        } catch {
          thumbWarning = '（本机缩略图缓存未写入，文字标签已正常保存）';
        }
      }

      if (unmountedRef.current) return;

      setWardrobeItems(prev => [createdItem, ...prev]);
      setWName('');
      setWColor('');
      setWFitStyle('');
      setPendingThumbBlob(null);
      if (pendingThumbUrlRef.current) {
        URL.revokeObjectURL(pendingThumbUrlRef.current);
        pendingThumbUrlRef.current = null;
      }
      setPendingThumbPreview(null);
      setWardrobeBanner({
        type: 'ok',
        text: `已将「${createdItem.name}」加入常穿衣橱记忆库${thumbWarning}`,
      });
      router.refresh();
    } catch {
      if (!unmountedRef.current) {
        setWardrobeBanner({ type: 'err', text: '网络异常，无法保存衣橱单品' });
      }
    } finally {
      addingWardrobeRef.current = false;
      if (!unmountedRef.current) {
        setAddingWardrobe(false);
      }
    }
  }

  async function handleAddWardrobeForm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await submitWardrobeItem({
      name: wName,
      category: wCategory,
      color: wColor,
      fitStyle: wFitStyle,
      season: wSeason,
      thumbBlob: pendingThumbBlob,
    });
  }

  async function handleDeleteWardrobeItem(itemId: string) {
    if (deletingItemRef.current || destroyingRef.current) return;
    deletingItemRef.current = true;
    setDeletingItemId(itemId);
    setWardrobeBanner(null);

    try {
      const response = await fetch(`/api/profile/wardrobe/${encodeURIComponent(itemId)}`, {
        method: 'DELETE',
      });
      const data = (await response.json().catch(() => ({}))) as { message?: string };
      if (unmountedRef.current) return;

      if (!response.ok) {
        setWardrobeBanner({ type: 'err', text: data.message ?? '删除单品失败' });
        return;
      }

      let localThumbFailed = false;
      try {
        await deleteLocalGarmentThumb(initialSnapshot.userId, itemId);
      } catch {
        localThumbFailed = true;
      }

      const existingUrl = thumbUrlsRef.current[itemId];
      if (existingUrl) {
        URL.revokeObjectURL(existingUrl);
        delete thumbUrlsRef.current[itemId];
      }

      setWardrobeThumbUrls(prev => {
        const copy = { ...prev };
        delete copy[itemId];
        return copy;
      });
      setWardrobeItems(prev => prev.filter(item => item.id !== itemId));
      if (localThumbFailed) {
        setWardrobeBanner({
          type: 'err',
          text: '云端单品标签已删除，但本机缩略图缓存被占用未能同步移除，关闭其他标签页后将释放',
        });
      }
      router.refresh();
    } catch {
      if (!unmountedRef.current) {
        setWardrobeBanner({ type: 'err', text: '网络异常，删除失败' });
      }
    } finally {
      deletingItemRef.current = false;
      if (!unmountedRef.current) {
        setDeletingItemId(null);
      }
    }
  }

  function openDestroyModal() {
    if (destroyingRef.current) return;
    setDestroyConfirmInput('');
    setDestroyError(null);
    destroyDialogRef.current?.showModal();
  }

  function closeDestroyModal() {
    if (destroyingRef.current) return;
    const dialog = destroyDialogRef.current;
    if (!dialog) return;
    dialog.returnValue = '';
    dialog.close();
  }

  async function handleConfirmDestroy(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (destroyingRef.current) return;

    if (destroyConfirmInput.trim() !== DESTROY_CONFIRM_PHRASE) {
      setDestroyError(`请准确输入大写 ${DESTROY_CONFIRM_PHRASE} 以确认不可逆销毁操作`);
      return;
    }

    destroyingRef.current = true;
    mediaOpSeqRef.current += 1;
    setDestroying(true);
    setDestroyError(null);
    releaseStagedL2DraftMemory();
    setStagedL2Draft(null);

    const outcome = await executeVerifiedAccountDestroy({
      expectedUserId: initialSnapshot.userId,
      confirmText: destroyConfirmInput.trim(),
      onLocalPurged: () => {
        releaseAllPreviewObjectUrls();
        localAvatarMetaRef.current = null;
        if (!unmountedRef.current) {
          setLocalAvatarPreviewUrl(null);
          setLocalAvatarMeta(null);
          setWardrobeThumbUrls({});
          setPendingThumbBlob(null);
          setPendingThumbPreview(null);
        }
      },
    });

    if (!outcome.ok) {
      destroyingRef.current = false;
      if (!unmountedRef.current) {
        setDestroying(false);
        setDestroyError(outcome.errorMessage);
        if (outcome.code === 'IDENTITY_MISMATCH' || outcome.code === 'SESSION_EXPIRED') {
          router.refresh();
        }
      }
      return;
    }

    const dialog = destroyDialogRef.current;
    if (dialog?.open) {
      dialog.returnValue = '';
      dialog.close();
    }
    router.push('/auth?destroyed=1');
    router.refresh();
  }

  function renderL2MaskGuidanceText() {
    if (stagedL2Draft) {
      return (
        <p className="text-[11px] font-medium text-emerald-800">
          {previewRecomputing
            ? `正在实时重算顶部 ${Math.round(headMaskRatio * 100)}% 遮挡预览...`
            : `正在实时预览顶部 ${Math.round(headMaskRatio * 100)}% 遮挡效果；确认左侧预览图已完全覆盖面部后，请点击下方「确认遮挡效果并存入本机」。`}
        </p>
      );
    }
    if (ratioChangedSinceMask) {
      return (
        <p className="text-[11px] font-medium text-amber-800">
          已调整遮罩设置（{Math.round(headMaskRatio * 100)}%），请重新选择原图预览新比例遮挡效果后保存（已存旧图已不可逆擦除面部像素）。
        </p>
      );
    }
    return (
      <p className="text-[11px] text-zinc-500">
        拖动滑块可扩大顶部全宽遮罩范围，同时保留所有已检测人脸框的遮挡。
      </p>
    );
  }
  const displayedPreviewUrl = stagedL2Draft?.previewUrl ?? localAvatarPreviewUrl;
  const displayedAvatarMeta = stagedL2Draft?.meta ?? localAvatarMeta;

  const ratioChangedSinceMask =
    !stagedL2Draft &&
    privacyMode === 'L2_BLUR_FACE' &&
    localAvatarMeta?.mode === 'L2_BLUR_FACE' &&
    ((localAvatarMeta.headMaskRatio !== undefined &&
      Math.abs(localAvatarMeta.headMaskRatio - headMaskRatio) >= 0.005) ||
      (localAvatarMeta.overlayTopBand !== undefined &&
        localAvatarMeta.overlayTopBand !== overlayTopBand));

  return (
    <div className="space-y-8">
      {/* Header Banner */}
      <section className="rounded-3xl border border-zinc-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <span className="inline-block rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-950">
              个人长期穿搭记忆库 · 零云端原图留存
            </span>
            <h1 className="text-2xl font-bold tracking-tight text-zinc-900">
              {initialSnapshot.username} 的身材、衣橱与三档隐私底座
            </h1>
            <p className="max-w-2xl text-xs leading-relaxed text-zinc-600">
              这里填写的净身材参数与常穿主力单品，将在每次粘贴网购截图时自动计算精确尺码余量、毒舌劝退雷点与「一衣多搭」百搭分。你的任何真人照片仅保存在当前浏览器本地 IndexedDB。
            </p>
          </div>
          <div className="rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-2.5 text-xs text-zinc-700">
            <div>
              已录常穿衣橱：<strong className="text-zinc-950">{wardrobeItems.length}</strong> 件
            </div>
            <div className="mt-0.5">
              今日免费试穿：<strong className="text-orange-700">{initialDailyCredits ?? '--'}</strong> 次
            </div>
          </div>
        </div>
      </section>

      {/* Section 1: 3-Tier Privacy Foundation */}
      <section className="rounded-3xl border border-zinc-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="space-y-1">
          <h2 className="text-lg font-bold text-zinc-900">一、三档隐私试穿底座（自由切换）</h2>
          <p className="text-xs text-zinc-600">
            无论选哪一档，服务端数据库永远只存你的文字标签与结构化尺码，绝不落盘保存任何个人照片。
          </p>
        </div>

        <fieldset disabled={isProfileOrPrivacyBusy} className="mt-5 space-y-3 disabled:opacity-60">
          <legend className="text-xs font-semibold text-zinc-700">
            选择你偏好的试穿人物底座模式：
          </legend>

          <div className="grid gap-3 md:grid-cols-3">
            {/* L1 Radio */}
            <div
              className={`rounded-2xl border p-4 transition ${
                privacyMode === 'L1_PRESET'
                  ? 'border-zinc-900 bg-amber-50/50'
                  : 'border-zinc-200 bg-zinc-50/40'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <input
                  id={`${uid}-mode-l1`}
                  type="radio"
                  name="privacyMode"
                  value="L1_PRESET"
                  checked={privacyMode === 'L1_PRESET'}
                  onChange={() => void handleSelectPrivacyTier('L1_PRESET')}
                  className="h-4 w-4 accent-zinc-900"
                />
                <label htmlFor={`${uid}-mode-l1`} className="text-sm font-bold text-zinc-900">
                  L1 · 零照片数字素体
                </label>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-zinc-600">
                完全不传照片（核验清空本机旧照片）。按身高体重自动匹配预置标准比例素体。
              </p>
            </div>

            {/* L2 Radio */}
            <div
              className={`rounded-2xl border p-4 transition ${
                privacyMode === 'L2_BLUR_FACE'
                  ? 'border-zinc-900 bg-amber-50/50'
                  : 'border-zinc-200 bg-zinc-50/40'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <input
                  id={`${uid}-mode-l2`}
                  type="radio"
                  name="privacyMode"
                  value="L2_BLUR_FACE"
                  checked={privacyMode === 'L2_BLUR_FACE'}
                  onChange={() => void handleSelectPrivacyTier('L2_BLUR_FACE')}
                  className="h-4 w-4 accent-zinc-900"
                />
                <label htmlFor={`${uid}-mode-l2`} className="text-sm font-bold text-zinc-900">
                  L2 · 浏览器本地自动遮脸
                </label>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-zinc-600">
                选全身照后立即在本地 Canvas 物理擦除面部或顶部全宽带像素，不留未遮脸原图。
              </p>
            </div>

            {/* L3 Radio */}
            <div
              className={`rounded-2xl border p-4 transition ${
                privacyMode === 'L3_FULL_LOCAL'
                  ? 'border-zinc-900 bg-amber-50/50'
                  : 'border-zinc-200 bg-zinc-50/40'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <input
                  id={`${uid}-mode-l3`}
                  type="radio"
                  name="privacyMode"
                  value="L3_FULL_LOCAL"
                  checked={privacyMode === 'L3_FULL_LOCAL'}
                  onChange={() => void handleSelectPrivacyTier('L3_FULL_LOCAL')}
                  className="h-4 w-4 accent-zinc-900"
                />
                <label htmlFor={`${uid}-mode-l3`} className="text-sm font-bold text-zinc-900">
                  L3 · 真人全貌（仅存本机）
                </label>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-zinc-600">
                全身照仅保存在你的浏览器 IndexedDB，试穿时内存秒级转发即焚，绝不进云端存储。
              </p>
            </div>
          </div>
        </fieldset>

        {/* Dynamic Workspace for Selected Privacy Tier */}
        <div className="mt-6 rounded-2xl border border-zinc-200 bg-zinc-50/70 p-5">
          {privacyMode === 'L1_PRESET' ? (
            <div className="grid gap-6 lg:grid-cols-12 lg:items-center">
              <div className="flex flex-col items-center rounded-2xl border border-zinc-200 bg-white p-4 lg:col-span-4">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={activePresetAvatar.svgUrl}
                  alt={activePresetAvatar.label}
                  width={180}
                  height={330}
                  className="h-64 w-auto object-contain"
                />
                <div className="mt-2 text-center">
                  <div className="text-xs font-bold text-zinc-900">
                    {activePresetAvatar.label}{' '}
                    {!manualPresetAvatarId ? (
                      <span className="text-emerald-800">（随身高体重自动匹配）</span>
                    ) : (
                      <span className="text-zinc-500">（手动固定）</span>
                    )}
                  </div>
                  <div className="text-[11px] text-zinc-500">{activePresetAvatar.silhouetteDesc}</div>
                </div>
              </div>

              <div className="space-y-3 lg:col-span-8">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-800">
                    预置 8 款标准比例素体（按当前身材智能推荐：{getPresetAvatarById(recommendedAvatarId).label}）
                  </span>
                  {manualPresetAvatarId ? (
                    <button
                      type="button"
                      disabled={isProfileOrPrivacyBusy}
                      onClick={() => void handleSelectPrivacyTier('L1_PRESET', null)}
                      className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                    >
                      恢复跟随身材智能推荐
                    </button>
                  ) : null}
                </div>

                <div className="grid gap-2.5 sm:grid-cols-2">
                  {PRESET_AVATARS.map(avatar => {
                    const selected = avatar.id === effectivePresetAvatarId;
                    const isRecommended = avatar.id === recommendedAvatarId;
                    return (
                      <button
                        key={avatar.id}
                        type="button"
                        disabled={isProfileOrPrivacyBusy}
                        onClick={() => void handleSelectPrivacyTier('L1_PRESET', avatar.id)}
                        className={`rounded-xl border p-3 text-left transition disabled:opacity-50 ${
                          selected
                            ? 'border-zinc-900 bg-white shadow-xs'
                            : 'border-zinc-200 bg-white/70 hover:border-zinc-400'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-zinc-900">{avatar.label}</span>
                          {isRecommended ? (
                            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-900">
                              身材匹配推荐
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-1 text-[11px] text-zinc-600">
                          {avatar.badge} · {avatar.heightRangeLabel}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : (
            <div className="grid gap-6 lg:grid-cols-12 lg:items-center">
              <div className="flex flex-col items-center justify-center rounded-2xl border border-zinc-200 bg-white p-4 lg:col-span-4">
                {displayedPreviewUrl ? (
                  <>
                    {stagedL2Draft ? (
                      <span className="mb-2 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-bold text-amber-950">
                        保存前最终效果预览（待确认）
                      </span>
                    ) : null}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={displayedPreviewUrl}
                      alt="仅存本机浏览器的全身基准照预览"
                      className="max-h-72 w-auto rounded-xl border border-zinc-200 object-contain"
                    />
                    {displayedAvatarMeta ? (
                      <div className="mt-2 text-center text-[11px] text-zinc-600">
                        <span className="font-semibold text-emerald-800">
                          {formatAvatarPrivacyBadge(displayedAvatarMeta)}
                        </span>{' '}
                        · {displayedAvatarMeta.width}×{displayedAvatarMeta.height} ·{' '}
                        {displayedAvatarMeta.sizeKb} KB
                      </div>
                    ) : null}
                  </>
                ) : (
                  <div className="py-14 text-center text-xs text-zinc-500">
                    尚未在本机浏览器存入全身照
                    <div className="mt-1 text-[11px] text-zinc-400">
                      支持正面自然站立全身照（JPG / PNG / WebP）
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-4 lg:col-span-8">
                <div className="space-y-1">
                  <h3 className="text-sm font-bold text-zinc-900">
                    {privacyMode === 'L2_BLUR_FACE'
                      ? 'L2 本地自动遮脸处理台（人脸检测 + 可叠加顶部 100% 全宽物理遮罩）'
                      : 'L3 本机 IndexedDB 原图隔离保险箱'}
                  </h3>
                  <p className="text-xs leading-relaxed text-zinc-600">
                    {privacyMode === 'L2_BLUR_FACE'
                      ? '选入照片后先在内存显示不可逆遮脸的最终效果预览：即使检测出人脸，默认也会叠加顶部全宽手动遮罩以防漏检；拖动滑块即可实时扩大覆盖范围，核对无误后再确认写入本机 IndexedDB。'
                      : '照片选入后在本地自动等比压缩并写入当前账号隔离的 fitcheck-local-media 存储区，绝不上传服务端数据库。'}
                  </p>
                </div>

                {privacyMode === 'L2_BLUR_FACE' ? (
                  <div className="space-y-2.5 rounded-xl border border-zinc-200 bg-white p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label
                        htmlFor={`${uid}-mask-ratio`}
                        className="block text-xs font-semibold text-zinc-800"
                      >
                        顶部全宽遮挡高度比例：{Math.round(headMaskRatio * 100)}%（全身照推荐 22%~28%，半身/偏下可调至 35%~52%）
                      </label>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-zinc-700">
                        <input
                          type="checkbox"
                          checked={overlayTopBand}
                          disabled={isSliderDisabled}
                          onChange={e => {
                            const nextChecked = e.target.checked;
                            setOverlayTopBand(nextChecked);
                            scheduleStagedL2PreviewRecompute(headMaskRatio, nextChecked);
                          }}
                          className="h-3.5 w-3.5 accent-zinc-900"
                        />
                        <span>检出人脸时仍叠加顶部全宽遮罩（防漏检）</span>
                      </label>
                    </div>
                    <input
                      id={`${uid}-mask-ratio`}
                      name="headMaskRatio"
                      type="range"
                      min={0.16}
                      max={0.52}
                      step={0.02}
                      disabled={isSliderDisabled}
                      value={headMaskRatio}
                      onChange={e => {
                        const nextRatio = Number(e.target.value);
                        setHeadMaskRatio(nextRatio);
                        if (!overlayTopBand) {
                          setOverlayTopBand(true);
                        }
                        scheduleStagedL2PreviewRecompute(nextRatio, true);
                      }}
                      className="w-full accent-zinc-900"
                    />
                    {renderL2MaskGuidanceText()}
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-3">
                  {stagedL2Draft ? (
                    <>
                      <button
                        type="button"
                        disabled={isProfileOrPrivacyBusy}
                        onClick={() => void handleConfirmSaveStagedL2Avatar()}
                        className="rounded-xl bg-emerald-700 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-emerald-800 disabled:opacity-50"
                      >
                        {avatarProcessing ? '正在写入本机...' : '确认遮挡效果并存入本机'}
                      </button>
                      <button
                        type="button"
                        disabled={isProfileOrPrivacyBusy}
                        onClick={handleDiscardStagedL2Avatar}
                        className="rounded-xl border border-zinc-300 bg-white px-3.5 py-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50"
                      >
                        放弃本次选图
                      </button>
                    </>
                  ) : null}

                  <label
                    htmlFor={`${uid}-avatar-upload`}
                    className={`rounded-xl px-4 py-2.5 text-xs font-semibold transition ${
                      stagedL2Draft
                        ? 'border border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-50'
                        : 'bg-zinc-900 text-white hover:bg-zinc-800'
                    } ${isProfileOrPrivacyBusy ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}
                  >
                    {(() => {
                      if (avatarProcessing) return '本地隐私处理中...';
                      if (stagedL2Draft) return '换一张全身照预览';
                      if (privacyMode === 'L2_BLUR_FACE') return '选择全身照并在本地预览遮脸';
                      return '选择全身照存入本机浏览器';
                    })()}
                  </label>
                  <input
                    id={`${uid}-avatar-upload`}
                    name="localAvatarFile"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    disabled={isProfileOrPrivacyBusy}
                    onChange={handleAvatarFileChange}
                    className="sr-only"
                  />

                  {localAvatarPreviewUrl && !stagedL2Draft ? (
                    <button
                      type="button"
                      disabled={isProfileOrPrivacyBusy}
                      onClick={handleClearLocalAvatar}
                      className="rounded-xl border border-zinc-300 bg-white px-3.5 py-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50"
                    >
                      清除本机缓存照片
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          )}

          <div role="status" aria-live="polite" className="mt-3">
            {privacyStatusMsg ? (
              <p className="text-xs font-medium text-emerald-800">{privacyStatusMsg}</p>
            ) : null}
            {privacyErrorMsg ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs font-medium text-red-700">{privacyErrorMsg}</p>
                <button
                  type="button"
                  disabled={isProfileOrPrivacyBusy}
                  onClick={handleClearLocalAvatar}
                  className="rounded-lg border border-red-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  重试清理本机残留照片
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </section>

      {/* Section 2: Body Measurements & Aesthetic/Avoidance Memory */}
      <section className="rounded-3xl border border-zinc-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="space-y-1">
          <h2 id={`${uid}-body-heading`} className="text-lg font-bold text-zinc-900">
            二、个人净身材档案 & 审美雷区记忆
          </h2>
          <p className="text-xs text-zinc-600">
            身高与体重为必填项（用于衣长比例与基础码数推算）；补充净胸围/腰围/臀围/肩宽后可激活厘米级余量比对。
          </p>
        </div>

        <form
          aria-labelledby={`${uid}-body-heading`}
          onSubmit={handleSaveBodyProfile}
          noValidate
          className="mt-6 space-y-6"
        >
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {(
              [
                {
                  key: 'heightCm',
                  label: '净身高 (cm)',
                  hint: '必填，范围 120 ~ 230 cm',
                  placeholder: '例如 163',
                },
                {
                  key: 'weightKg',
                  label: '净体重 (kg)',
                  hint: '必填，范围 25 ~ 250 kg',
                  placeholder: '例如 52',
                },
                {
                  key: 'chestCm',
                  label: '净胸围 (cm)',
                  hint: '选填，范围 50 ~ 180 cm',
                  placeholder: '例如 84（可留空）',
                },
                {
                  key: 'waistCm',
                  label: '净腰围 (cm)',
                  hint: '选填，范围 40 ~ 180 cm',
                  placeholder: '例如 66（可留空）',
                },
                {
                  key: 'hipCm',
                  label: '净臀围 (cm)',
                  hint: '选填，范围 50 ~ 190 cm',
                  placeholder: '例如 92（可留空）',
                },
                {
                  key: 'shoulderCm',
                  label: '肩宽 (cm)',
                  hint: '选填，范围 25 ~ 75 cm',
                  placeholder: '例如 38（可留空）',
                },
              ] as const
            ).map(field => {
              const rule = MEASUREMENT_RULES[field.key];
              const errMsg = fieldErrors[field.key];
              const inputId = `${uid}-${field.key}`;
              const helpId = `${uid}-${field.key}-help`;
              return (
                <div key={field.key} className="flex flex-col gap-1">
                  <label htmlFor={inputId} className="text-xs font-semibold text-zinc-800">
                    {field.label}{' '}
                    {rule.required ? (
                      <span aria-hidden="true" className="text-orange-700">
                        *
                      </span>
                    ) : null}
                  </label>
                  <input
                    ref={el => {
                      inputRefs.current[field.key] = el;
                    }}
                    id={inputId}
                    name={field.key}
                    type="text"
                    inputMode="decimal"
                    required={rule.required}
                    disabled={destroying}
                    value={measurements[field.key]}
                    onChange={e => handleMeasurementChange(field.key, e.target.value)}
                    onBlur={() => handleMeasurementBlur(field.key)}
                    aria-invalid={errMsg ? 'true' : undefined}
                    aria-describedby={helpId}
                    placeholder={field.placeholder}
                    className={`min-h-12 rounded-xl border px-3.5 py-2.5 text-base text-zinc-900 transition ${
                      errMsg ? 'border-red-600 bg-red-50/40' : 'border-zinc-400 bg-white'
                    }`}
                  />
                  <span
                    id={helpId}
                    className={`text-[11px] ${errMsg ? 'font-medium text-red-700' : 'text-zinc-500'}`}
                  >
                    {errMsg ?? field.hint}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor={`${uid}-bodyShape`} className="text-xs font-semibold text-zinc-800">
                身型特征标签（选填）
              </label>
              <select
                id={`${uid}-bodyShape`}
                name="bodyShape"
                disabled={destroying}
                value={bodyShape}
                onChange={e => setBodyShape(e.target.value)}
                className="min-h-12 rounded-xl border border-zinc-400 bg-white px-3.5 py-2.5 text-base text-zinc-900"
              >
                <option value="">暂不确定 / 让系统按三围推算</option>
                {BODY_SHAPE_OPTIONS.map(opt => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor={`${uid}-skinTone`} className="text-xs font-semibold text-zinc-800">
                肤色色调倾向（选填，用于显白/显黄避雷）
              </label>
              <select
                id={`${uid}-skinTone`}
                name="skinTone"
                disabled={destroying}
                value={skinTone}
                onChange={e => setSkinTone(e.target.value)}
                className="min-h-12 rounded-xl border border-zinc-400 bg-white px-3.5 py-2.5 text-base text-zinc-900"
              >
                <option value="">不限肤色</option>
                {SKIN_TONE_OPTIONS.map(opt => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Style Preference & Avoidance Tags */}
          <div className="grid gap-5 rounded-2xl border border-zinc-200 bg-zinc-50/60 p-4 sm:grid-cols-2">
            <div className="space-y-2.5">
              <label htmlFor={`${uid}-liked-input`} className="block text-xs font-bold text-zinc-900">
                偏爱版型与审美标签（收藏好衣时也会自动沉淀）
              </label>
              <div className="flex gap-2">
                <input
                  id={`${uid}-liked-input`}
                  name="newLikedTag"
                  type="text"
                  maxLength={32}
                  disabled={destroying}
                  value={newLikedInput}
                  onChange={e => setNewLikedInput(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      addTagToList('liked', newLikedInput);
                    }
                  }}
                  placeholder="输入偏好后点添加，如：高腰直筒"
                  className="min-h-11 flex-1 rounded-xl border border-zinc-400 bg-white px-3 py-2 text-base"
                />
                <button
                  type="button"
                  disabled={destroying}
                  onClick={() => addTagToList('liked', newLikedInput)}
                  className="rounded-xl border border-zinc-300 bg-white px-3.5 py-2 text-xs font-semibold text-zinc-800 hover:bg-zinc-100"
                >
                  添加
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {SUGGESTED_LIKED_TAGS.map(tag => (
                  <button
                    key={tag}
                    type="button"
                    disabled={destroying}
                    onClick={() => addTagToList('liked', tag)}
                    className="rounded-full border border-zinc-300 bg-white px-2.5 py-1 text-[11px] text-zinc-600 hover:border-zinc-500"
                  >
                    + {tag}
                  </button>
                ))}
              </div>
              {likedTags.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {likedTags.map(tag => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-medium text-emerald-950"
                    >
                      {tag}
                      <button
                        type="button"
                        disabled={destroying}
                        onClick={() => setLikedTags(prev => prev.filter(item => item !== tag))}
                        aria-label={`移除偏好标签 ${tag}`}
                        className="ml-0.5 font-bold text-emerald-800 hover:text-emerald-950"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="space-y-2.5">
              <label htmlFor={`${uid}-avoid-input`} className="block text-xs font-bold text-zinc-900">
                毒舌重点避雷清单（触碰雷区将强力劝退）
              </label>
              <div className="flex gap-2">
                <input
                  id={`${uid}-avoid-input`}
                  name="newAvoidTag"
                  type="text"
                  maxLength={32}
                  disabled={destroying}
                  value={newAvoidInput}
                  onChange={e => setNewAvoidInput(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      addTagToList('avoid', newAvoidInput);
                    }
                  }}
                  placeholder="输入踩雷点，如：落肩显壮 / 易起球"
                  className="min-h-11 flex-1 rounded-xl border border-zinc-400 bg-white px-3 py-2 text-base"
                />
                <button
                  type="button"
                  disabled={destroying}
                  onClick={() => addTagToList('avoid', newAvoidInput)}
                  className="rounded-xl border border-zinc-300 bg-white px-3.5 py-2 text-xs font-semibold text-zinc-800 hover:bg-zinc-100"
                >
                  添加
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {SUGGESTED_AVOID_TAGS.map(tag => (
                  <button
                    key={tag}
                    type="button"
                    disabled={destroying}
                    onClick={() => addTagToList('avoid', tag)}
                    className="rounded-full border border-zinc-300 bg-white px-2.5 py-1 text-[11px] text-zinc-600 hover:border-zinc-500"
                  >
                    + {tag}
                  </button>
                ))}
              </div>
              {avoidTags.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {avoidTags.map(tag => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 rounded-full bg-orange-100 px-2.5 py-1 text-xs font-medium text-orange-950"
                    >
                      {tag}
                      <button
                        type="button"
                        disabled={destroying}
                        onClick={() => setAvoidTags(prev => prev.filter(item => item !== tag))}
                        aria-label={`移除避雷标签 ${tag}`}
                        className="ml-0.5 font-bold text-orange-800 hover:text-orange-950"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>

          <div role="status" aria-live="polite">
            {profileBanner ? (
              <div
                className={`rounded-xl border px-4 py-3 text-xs font-medium ${
                  profileBanner.type === 'ok'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-red-200 bg-red-50 text-red-800'
                }`}
              >
                {profileBanner.text}
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-zinc-500">
              所有尺码与偏好按当前账号严格隔离保存
            </span>
            <button
              type="submit"
              disabled={isProfileOrPrivacyBusy}
              className="min-h-12 rounded-xl bg-zinc-900 px-6 py-3 text-sm font-semibold text-white transition hover:bg-zinc-800 disabled:opacity-50"
            >
              {savingProfile ? '保存档案中...' : '保存身材与审美长期记忆'}
            </button>
          </div>
        </form>
      </section>

      {/* Section 3: Existing Wardrobe Memory */}
      <section className="rounded-3xl border border-zinc-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="space-y-1">
          <h2 id={`${uid}-wardrobe-heading`} className="text-lg font-bold text-zinc-900">
            三、我的现有常穿衣橱（推荐录入 3~10 件主力单品）
          </h2>
          <p className="text-xs text-zinc-600">
            买新衣服前，AI 会自动拿它和你家里现有的裤子、外套做搭配模拟，算出一衣多搭「百搭分」，防止买回孤品闲置。
          </p>
        </div>

        {/* 1-Click Quick Templates */}
        <div className="mt-4 rounded-2xl border border-zinc-200 bg-zinc-50/70 p-4">
          <div className="text-xs font-semibold text-zinc-800">
            懒人 1 秒导入家里常见基础款（点击直接加入衣橱）：
          </div>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {QUICK_WARDROBE_TEMPLATES.map(tpl => (
              <button
                key={tpl.name}
                type="button"
                disabled={addingWardrobe || destroying}
                onClick={() =>
                  void submitWardrobeItem({
                    name: tpl.name,
                    category: tpl.category,
                    color: tpl.color,
                    fitStyle: tpl.fitStyle,
                    season: tpl.season,
                  })
                }
                className="rounded-xl border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-800 transition hover:border-zinc-900 hover:bg-amber-50/40 disabled:opacity-50"
              >
                + {tpl.name}
              </button>
            ))}
          </div>
        </div>

        {/* Custom Wardrobe Form */}
        <form
          aria-labelledby={`${uid}-wardrobe-heading`}
          onSubmit={handleAddWardrobeForm}
          className="mt-5 grid gap-4 rounded-2xl border border-zinc-200 p-4 sm:grid-cols-12 sm:items-end"
        >
          <div className="flex flex-col gap-1 sm:col-span-3">
            <label htmlFor={`${uid}-w-name`} className="text-xs font-semibold text-zinc-800">
              单品名称 <span aria-hidden="true" className="text-orange-700">*</span>
            </label>
            <input
              id={`${uid}-w-name`}
              name="name"
              type="text"
              required
              maxLength={40}
              disabled={destroying}
              value={wName}
              onChange={e => setWName(e.target.value)}
              placeholder="如：复古深蓝A字半身裙"
              className="min-h-11 rounded-xl border border-zinc-400 px-3 py-2 text-base"
            />
          </div>

          <div className="flex flex-col gap-1 sm:col-span-2">
            <label htmlFor={`${uid}-w-cat`} className="text-xs font-semibold text-zinc-800">
              品类
            </label>
            <select
              id={`${uid}-w-cat`}
              name="category"
              disabled={destroying}
              value={wCategory}
              onChange={e => setWCategory(e.target.value as WardrobeCategory)}
              className="min-h-11 rounded-xl border border-zinc-400 bg-white px-3 py-2 text-base"
            >
              {WARDROBE_CATEGORIES.map(cat => (
                <option key={cat} value={cat}>
                  {WARDROBE_CATEGORY_LABELS[cat]}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1 sm:col-span-2">
            <label htmlFor={`${uid}-w-color`} className="text-xs font-semibold text-zinc-800">
              主色调 <span aria-hidden="true" className="text-orange-700">*</span>
            </label>
            <input
              id={`${uid}-w-color`}
              name="color"
              type="text"
              required
              maxLength={20}
              disabled={destroying}
              value={wColor}
              onChange={e => setWColor(e.target.value)}
              placeholder="如：深蓝色"
              className="min-h-11 rounded-xl border border-zinc-400 px-3 py-2 text-base"
            />
          </div>

          <div className="flex flex-col gap-1 sm:col-span-3">
            <label htmlFor={`${uid}-w-fit`} className="text-xs font-semibold text-zinc-800">
              版型与风格 <span aria-hidden="true" className="text-orange-700">*</span>
            </label>
            <input
              id={`${uid}-w-fit`}
              name="fitStyle"
              type="text"
              required
              maxLength={30}
              disabled={destroying}
              value={wFitStyle}
              onChange={e => setWFitStyle(e.target.value)}
              placeholder="如：高腰遮胯过膝"
              className="min-h-11 rounded-xl border border-zinc-400 px-3 py-2 text-base"
            />
          </div>

          <div className="flex flex-col gap-1 sm:col-span-2">
            <label htmlFor={`${uid}-w-season`} className="text-xs font-semibold text-zinc-800">
              季节
            </label>
            <input
              id={`${uid}-w-season`}
              name="season"
              type="text"
              maxLength={16}
              disabled={destroying}
              value={wSeason}
              onChange={e => setWSeason(e.target.value)}
              className="min-h-11 rounded-xl border border-zinc-400 px-3 py-2 text-base"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1 sm:col-span-12">
            <div className="flex items-center gap-3">
              <label
                htmlFor={`${uid}-w-thumb`}
                className={`rounded-xl border border-zinc-300 bg-zinc-50 px-3 py-2 text-xs font-medium text-zinc-700 ${
                  destroying ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-zinc-100'
                }`}
              >
                可选：选单品图本地提取主色（仅存本机）
              </label>
              <input
                id={`${uid}-w-thumb`}
                name="wardrobeLocalThumb"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                disabled={destroying}
                onChange={handleWardrobeThumbSelect}
                className="sr-only"
              />
              {pendingThumbPreview ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={pendingThumbPreview}
                  alt="待添加单品本地缩略图"
                  className="h-10 w-10 rounded-lg border border-zinc-200 object-cover"
                />
              ) : null}
            </div>

            <button
              type="submit"
              disabled={addingWardrobe || destroying}
              className="min-h-11 rounded-xl bg-zinc-900 px-5 py-2.5 text-xs font-semibold text-white transition hover:bg-zinc-800 disabled:opacity-50"
            >
              {addingWardrobe ? '添加中...' : '加入我的衣橱记忆'}
            </button>
          </div>
        </form>

        <div role="status" aria-live="polite" className="mt-3">
          {wardrobeBanner ? (
            <p
              className={`text-xs font-medium ${
                wardrobeBanner.type === 'ok' ? 'text-emerald-800' : 'text-red-700'
              }`}
            >
              {wardrobeBanner.text}
            </p>
          ) : null}
        </div>

        {/* Wardrobe List */}
        {wardrobeItems.length === 0 ? (
          <div className="mt-5 rounded-2xl border border-dashed border-zinc-300 py-10 text-center text-xs text-zinc-500">
            你的常穿衣橱还是空的，点上方快捷按钮 1 秒添加几件主力裤子或外套吧
          </div>
        ) : (
          <ul className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {wardrobeItems.map(item => {
              const thumbUrl = wardrobeThumbUrls[item.id];
              return (
                <li
                  key={item.id}
                  className="flex items-start justify-between gap-3 rounded-2xl border border-zinc-200 bg-zinc-50/50 p-3.5"
                >
                  <div className="flex items-start gap-3">
                    {thumbUrl ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={thumbUrl}
                        alt={item.name}
                        className="h-14 w-14 shrink-0 rounded-xl border border-zinc-200 object-cover"
                      />
                    ) : (
                      <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl border border-zinc-200 bg-white text-xs font-bold text-zinc-600">
                        {WARDROBE_CATEGORY_LABELS[item.category]}
                      </div>
                    )}
                    <div className="space-y-1">
                      <div className="text-xs font-bold text-zinc-900">{item.name}</div>
                      <div className="flex flex-wrap gap-1 text-[11px] text-zinc-600">
                        <span className="rounded-md border border-zinc-200 bg-white px-1.5 py-0.5">
                          {item.color}
                        </span>
                        <span className="rounded-md border border-zinc-200 bg-white px-1.5 py-0.5">
                          {item.fitStyle}
                        </span>
                        {item.season ? (
                          <span className="rounded-md border border-zinc-200 bg-white px-1.5 py-0.5">
                            {item.season}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={deletingItemId === item.id || destroying}
                    onClick={() => void handleDeleteWardrobeItem(item.id)}
                    aria-label={`删除衣橱单品 ${item.name}`}
                    className="shrink-0 rounded-lg border border-zinc-300 bg-white px-2.5 py-1 text-[11px] font-medium text-zinc-600 hover:border-red-300 hover:text-red-700 disabled:opacity-50"
                  >
                    {deletingItemId === item.id ? '...' : '删除'}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Section 4: Danger Zone - One-Click Complete Destruction */}
      <section className="rounded-3xl border border-red-200 bg-red-50/40 p-6 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-bold text-red-950">
              四、隐私终极兜底：一键彻底销毁原图、试穿记录并注销账号
            </h2>
            <p className="max-w-2xl text-xs leading-relaxed text-red-900/80">
              执行后将优先清空并校验本机浏览器 IndexedDB 中当前账号的全部图片（全身照、衣橱缩略图、试穿成片；不影响同设备其他账号），随后在服务端事务级物理删除账号及关联的全部业务记录，不可恢复。
            </p>
          </div>
          <button
            type="button"
            disabled={isProfileOrPrivacyBusy}
            onClick={openDestroyModal}
            className="min-h-11 rounded-xl border border-red-400 bg-white px-4 py-2.5 text-xs font-bold text-red-700 transition hover:bg-red-600 hover:text-white disabled:opacity-50"
          >
            一键彻底销毁我的全部数据
          </button>
        </div>

        {/* Native <dialog> adhering strictly to modern-web-guidance `dialog` Rule 1 */}
        <dialog
          ref={destroyDialogRef}
          aria-labelledby={`${uid}-destroy-title`}
          onCancel={e => {
            if (destroyingRef.current) {
              e.preventDefault();
            }
          }}
          className="m-auto w-full max-w-md rounded-3xl border border-zinc-200 bg-white p-6 text-zinc-900 shadow-xl"
        >
          <h1 id={`${uid}-destroy-title`} className="text-lg font-bold text-red-950">
            确认彻底销毁所有本机照片与账号数据？
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-zinc-600">
            此操作<strong>不可撤销</strong>。系统将先物理清空并核验本机浏览器{' '}
            <code>fitcheck-local-media</code> 中属于 <strong>{initialSnapshot.username}</strong>{' '}
            的全部图片（若本机已无其他账号数据则一并移除整个本地库），再永久删除服务端账号与全部记忆。
          </p>

          <form onSubmit={handleConfirmDestroy} className="mt-4 space-y-4">
            <div className="flex flex-col gap-1">
              <label htmlFor={`${uid}-destroy-input`} className="text-xs font-semibold text-zinc-800">
                请输入大写确认口令{' '}
                <span className="font-mono font-bold text-red-700">{DESTROY_CONFIRM_PHRASE}</span>：
              </label>
              <input
                id={`${uid}-destroy-input`}
                name="confirmText"
                type="text"
                required
                disabled={destroying}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={destroyConfirmInput}
                onChange={e => {
                  setDestroyConfirmInput(e.target.value);
                  if (destroyError) setDestroyError(null);
                }}
                placeholder="输入 DESTROY"
                className="min-h-11 rounded-xl border border-zinc-400 px-3.5 py-2 font-mono text-base"
              />
            </div>

            {destroyError ? (
              <p role="alert" className="text-xs font-medium text-red-700">
                {destroyError}
              </p>
            ) : null}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                autoFocus
                disabled={destroying}
                onClick={closeDestroyModal}
                className="min-h-11 rounded-xl border border-zinc-300 bg-white px-4 py-2 text-xs font-semibold text-zinc-800 hover:bg-zinc-100 disabled:opacity-50"
              >
                取消并保留数据
              </button>
              <button
                type="submit"
                disabled={destroying}
                className="min-h-11 rounded-xl bg-red-600 px-4 py-2 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50"
              >
                {destroying ? '正在物理清零...' : '确认永久销毁'}
              </button>
            </div>
          </form>
        </dialog>
      </section>

      <ByokKeyManagerCard userId={initialSnapshot.userId} />
    </div>
  );
}
