import type { BodyProfile, PrismaClient, WardrobeItem } from '@prisma/client';
import type { PublicUser } from './auth';
import { getPrismaClient, isDefaultPrismaClient } from './db';
import {
  captureUserEpoch,
  getCachedMemorySnapshot,
  invalidateUserReadCache,
  isUserDestroyedTombstoned,
  markUserDestroyed,
  setCachedMemorySnapshot,
} from './read-cache';
import {
  DEFAULT_PRESET_AVATAR_ID,
  isValidPresetAvatarId,
  recommendPresetAvatarId,
} from './preset-avatars';
import {
  BODY_SHAPE_OPTIONS,
  DESTROY_CONFIRM_PHRASE,
  MAX_WARDROBE_ITEMS_PER_USER,
  PRIVACY_MODES,
  type PrivacyMode,
  SKIN_TONE_OPTIONS,
  type SerializedBodyProfile,
  type SerializedWardrobeItem,
  type StyleMemory,
  type UserMemorySnapshot,
  WARDROBE_CATEGORIES,
  WARDROBE_CATEGORY_LABELS,
  type WardrobeCategory,
} from './profile-shared';
import {
  type DimensionPreferences,
  type ScoreDimensionKey,
  isValidLegacyFiveRanking,
  isValidPriorityRanking,
  normalizeLegacyPriorityRanking,
  sanitizeDimensionPreferences,
} from './scoring';

export {
  BODY_SHAPE_OPTIONS,
  DESTROY_CONFIRM_PHRASE,
  MAX_WARDROBE_ITEMS_PER_USER,
  PRIVACY_MODES,
  SKIN_TONE_OPTIONS,
  WARDROBE_CATEGORIES,
  WARDROBE_CATEGORY_LABELS,
  type PrivacyMode,
  type SerializedBodyProfile,
  type SerializedWardrobeItem,
  type StyleMemory,
  type UserMemorySnapshot,
  type WardrobeCategory,
};

interface StoredStyleMemoryPayload extends StyleMemory {
  presetLocked?: boolean;
}

export class ProfileValidationError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'ProfileValidationError';
    this.statusCode = statusCode;
  }
}

const FORBIDDEN_IMAGE_KEY_PATTERN =
  /(image|photo|avatar(?!id)|blob|base64|dataurl|rawfile|filedata)/i;

export function assertAllowedTopLevelKeys(
  payload: Record<string, unknown>,
  allowedKeys: readonly string[],
): void {
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(payload)) {
    if (FORBIDDEN_IMAGE_KEY_PATTERN.test(key)) {
      throw new ProfileValidationError(
        `隐私安全红线拦截：禁止向服务端提交图片字段 (${key})，原图仅允许保存在浏览器本地 IndexedDB`,
        400,
      );
    }
    if (!allowed.has(key)) {
      throw new ProfileValidationError(`包含不支持的请求参数字段: ${key}`, 400);
    }
  }
}

export function assertNoRawImagePayload(payload: unknown, depth = 0): void {
  if (depth > 6) {
    throw new ProfileValidationError('请求结构嵌套层级过深', 400);
  }
  if (payload === null || payload === undefined) return;

  if (typeof payload === 'string') {
    const trimmed = payload.trimStart();
    if (/^data:\s*image\//i.test(trimmed) || payload.length > 2048) {
      throw new ProfileValidationError(
        '隐私安全红线拦截：服务端不接收或存储个人原图，照片仅保存在你的浏览器本地 IndexedDB',
        400,
      );
    }
    return;
  }

  if (Array.isArray(payload)) {
    if (payload.length > 100) {
      throw new ProfileValidationError('列表元素数量超出上限', 400);
    }
    for (const item of payload) {
      assertNoRawImagePayload(item, depth + 1);
    }
    return;
  }

  if (typeof payload === 'object') {
    for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
      if (FORBIDDEN_IMAGE_KEY_PATTERN.test(key)) {
        throw new ProfileValidationError(
          `隐私安全红线拦截：禁止向服务端提交图片字段 (${key})，原图仅允许保存在浏览器本地 IndexedDB`,
          400,
        );
      }
      assertNoRawImagePayload(value, depth + 1);
    }
  }
}

export function validatePrivacyMode(raw: unknown): PrivacyMode {
  if (raw === 'L1_PRESET' || raw === 'L2_BLUR_FACE' || raw === 'L3_FULL_LOCAL') {
    return raw;
  }
  throw new ProfileValidationError('无效的隐私模式选项', 400);
}

function parseRequiredMeasurement(
  raw: unknown,
  label: string,
  min: number,
  max: number,
): number {
  if (
    raw === null ||
    raw === undefined ||
    typeof raw === 'boolean' ||
    Array.isArray(raw) ||
    (typeof raw === 'string' && raw.trim() === '')
  ) {
    throw new ProfileValidationError(`请填写${label}`, 400);
  }

  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new ProfileValidationError(`${label}需在 ${min} ~ ${max} 之间`, 400);
  }
  return Math.round(num * 10) / 10;
}

function parseOptionalMeasurement(
  raw: unknown,
  label: string,
  min: number,
  max: number,
): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string' && raw.trim() === '') return null;
  if (typeof raw === 'boolean' || Array.isArray(raw)) {
    throw new ProfileValidationError(`${label}格式不正确`, 400);
  }

  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new ProfileValidationError(`${label}需在 ${min} ~ ${max} 之间（或不填留空）`, 400);
  }
  return Math.round(num * 10) / 10;
}

function parseOptionalShortText(
  raw: unknown,
  label: string,
  maxLen: number,
): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') {
    throw new ProfileValidationError(`${label}必须为文本`, 400);
  }
  const cleaned = raw.trim();
  if (!cleaned) return null;
  if (cleaned.length > maxLen) {
    throw new ProfileValidationError(`${label}不能超过 ${maxLen} 个字符`, 400);
  }
  return cleaned;
}

function parseRequiredShortText(
  raw: unknown,
  label: string,
  maxLen: number,
): string {
  if (typeof raw !== 'string') {
    throw new ProfileValidationError(`请填写${label}`, 400);
  }
  const cleaned = raw.trim();
  if (!cleaned) {
    throw new ProfileValidationError(`请填写${label}`, 400);
  }
  if (cleaned.length > maxLen) {
    throw new ProfileValidationError(`${label}不能超过 ${maxLen} 个字符`, 400);
  }
  return cleaned;
}

function parseStoredStyleMemoryPayload(
  rawJson: string | null | undefined,
): StoredStyleMemoryPayload {
  if (!rawJson) return { liked: [], avoid: [], presetLocked: false };
  try {
    const parsed = JSON.parse(rawJson) as {
      liked?: unknown;
      avoid?: unknown;
      priorityRanking?: unknown;
      dimensionPreferences?: unknown;
      presetLocked?: unknown;
    };
    const migratedRanking =
      parsed?.priorityRanking !== undefined &&
      (isValidPriorityRanking(parsed.priorityRanking) ||
        isValidLegacyFiveRanking(parsed.priorityRanking))
        ? normalizeLegacyPriorityRanking(parsed.priorityRanking).ranking
        : undefined;
    const base = normalizeStyleMemory({
      liked: parsed?.liked,
      avoid: parsed?.avoid,
      ...(migratedRanking ? { priorityRanking: migratedRanking } : {}),
      ...(parsed?.dimensionPreferences !== undefined
        ? { dimensionPreferences: parsed.dimensionPreferences }
        : {}),
    });
    return {
      ...base,
      presetLocked: parsed?.presetLocked === true,
    };
  } catch {
    return { liked: [], avoid: [], presetLocked: false };
  }
}

export function parseStyleMemoryJson(rawJson: string | null | undefined): StyleMemory {
  const payload = parseStoredStyleMemoryPayload(rawJson);
  return {
    liked: payload.liked,
    avoid: payload.avoid,
    ...(payload.priorityRanking ? { priorityRanking: payload.priorityRanking } : {}),
    ...(payload.dimensionPreferences ? { dimensionPreferences: payload.dimensionPreferences } : {}),
  };
}

export function normalizeStyleMemory(input: unknown): StyleMemory {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { liked: [], avoid: [] };
  }
  const obj = input as Record<string, unknown>;
  assertAllowedTopLevelKeys(obj, ['liked', 'avoid', 'priorityRanking', 'dimensionPreferences']);

  let priorityRanking: ScoreDimensionKey[] | undefined;
  if (obj.priorityRanking !== undefined && obj.priorityRanking !== null) {
    if (isValidPriorityRanking(obj.priorityRanking)) {
      priorityRanking = [...obj.priorityRanking];
    } else if (isValidLegacyFiveRanking(obj.priorityRanking)) {
      priorityRanking = normalizeLegacyPriorityRanking(obj.priorityRanking).ranking;
    } else {
      throw new ProfileValidationError(
        '评分权重排序必须包含全部 6 个维度（或兼容旧 5 维）且不能重复',
        400,
      );
    }
  }

  let dimensionPreferences: DimensionPreferences | undefined;
  if (obj.dimensionPreferences !== undefined && obj.dimensionPreferences !== null) {
    dimensionPreferences = sanitizeDimensionPreferences(obj.dimensionPreferences);
  }

  const cleanTags = (list: unknown): string[] => {
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const entry of list) {
      if (typeof entry !== 'string') continue;
      const tag = entry.trim().slice(0, 32);
      if (!tag || seen.has(tag)) continue;
      seen.add(tag);
      out.push(tag);
      if (out.length >= 30) break;
    }
    return out;
  };

  return {
    liked: cleanTags(obj.liked),
    avoid: cleanTags(obj.avoid),
    ...(priorityRanking ? { priorityRanking } : {}),
    ...(dimensionPreferences ? { dimensionPreferences } : {}),
  };
}

function toWardrobeCategory(raw: string): WardrobeCategory {
  if ((WARDROBE_CATEGORIES as readonly string[]).includes(raw)) {
    return raw as WardrobeCategory;
  }
  return 'top';
}

export function serializeBodyProfile(profile: BodyProfile): SerializedBodyProfile {
  const parsedMemory = parseStoredStyleMemoryPayload(profile.styleMemoryJson);
  return {
    id: profile.id,
    userId: profile.userId,
    heightCm: profile.heightCm,
    weightKg: profile.weightKg,
    chestCm: profile.chestCm,
    waistCm: profile.waistCm,
    hipCm: profile.hipCm,
    shoulderCm: profile.shoulderCm,
    bodyShape: profile.bodyShape,
    skinTone: profile.skinTone,
    presetAvatarId: isValidPresetAvatarId(profile.presetAvatarId)
      ? profile.presetAvatarId
      : DEFAULT_PRESET_AVATAR_ID,
    presetAvatarLocked: parsedMemory.presetLocked === true,
    styleMemory: {
      liked: parsedMemory.liked,
      avoid: parsedMemory.avoid,
      ...(parsedMemory.priorityRanking ? { priorityRanking: parsedMemory.priorityRanking } : {}),
      ...(parsedMemory.dimensionPreferences
        ? { dimensionPreferences: parsedMemory.dimensionPreferences }
        : {}),
    },
    updatedAt: profile.updatedAt.toISOString(),
  };
}

export function serializeWardrobeItem(item: WardrobeItem): SerializedWardrobeItem {
  return {
    id: item.id,
    userId: item.userId,
    name: item.name,
    category: toWardrobeCategory(item.category),
    color: item.color,
    fitStyle: item.fitStyle,
    season: item.season,
    summaryText: item.summaryText,
    createdAt: item.createdAt.toISOString(),
  };
}

export interface GetMemorySnapshotOptions {
  knownUser?: PublicUser;
  useReadCache?: boolean;
  forceCacheForTest?: boolean;
  nowMs?: number;
  cacheTtlMs?: number;
}

export async function getMemorySnapshot(
  userId: string,
  db: PrismaClient = getPrismaClient(),
  options: GetMemorySnapshotOptions = {},
): Promise<UserMemorySnapshot> {
  const nowMs = options.nowMs ?? Date.now();
  const canUseCache =
    options.useReadCache === true &&
    (options.forceCacheForTest === true || isDefaultPrismaClient(db));

  if (canUseCache && isUserDestroyedTombstoned(userId, nowMs)) {
    throw new ProfileValidationError('账号不存在或已被销毁', 404);
  }

  let capturedUserEpoch: number | undefined;
  if (canUseCache) {
    const cached = getCachedMemorySnapshot(userId, nowMs);
    if (cached) return cached;
    capturedUserEpoch = captureUserEpoch(userId);
  }

  const reusableUser =
    options.knownUser && options.knownUser.id === userId ? options.knownUser : null;

  const [user, bodyProfile, wardrobeItems] = await Promise.all([
    reusableUser
      ? Promise.resolve({
          id: reusableUser.id,
          username: reusableUser.username,
          email: reusableUser.email,
          privacyMode: reusableUser.privacyMode,
          freeTryOnCredits: reusableUser.freeTryOnCredits,
        })
      : db.user.findUnique({
          where: { id: userId },
          select: {
            id: true,
            username: true,
            email: true,
            privacyMode: true,
            freeTryOnCredits: true,
          },
        }),
    db.bodyProfile.findUnique({
      where: { userId },
    }),
    db.wardrobeItem.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }),
  ]);

  if (!user) {
    throw new ProfileValidationError('账号不存在或已被销毁', 404);
  }

  const privacyMode: PrivacyMode =
    user.privacyMode === 'L2_BLUR_FACE' || user.privacyMode === 'L3_FULL_LOCAL'
      ? user.privacyMode
      : 'L1_PRESET';

  const snapshot: UserMemorySnapshot = {
    userId: user.id,
    username: user.username,
    email: user.email,
    privacyMode,
    freeTryOnCredits: user.freeTryOnCredits,
    bodyProfile: bodyProfile ? serializeBodyProfile(bodyProfile) : null,
    wardrobeItems: wardrobeItems.map(serializeWardrobeItem),
  };

  if (canUseCache) {
    setCachedMemorySnapshot(userId, snapshot, nowMs, options.cacheTtlMs, {
      expectedUserEpoch: capturedUserEpoch,
    });
  }

  return snapshot;
}

export interface UpsertBodyProfileInput {
  heightCm?: unknown;
  weightKg?: unknown;
  chestCm?: unknown;
  waistCm?: unknown;
  hipCm?: unknown;
  shoulderCm?: unknown;
  bodyShape?: unknown;
  skinTone?: unknown;
  presetAvatarId?: unknown;
  privacyMode?: unknown;
  styleMemory?: unknown;
}

const UPSERT_PROFILE_ALLOWED_KEYS = [
  'heightCm',
  'weightKg',
  'chestCm',
  'waistCm',
  'hipCm',
  'shoulderCm',
  'bodyShape',
  'skinTone',
  'presetAvatarId',
  'privacyMode',
  'styleMemory',
] as const;

export async function upsertBodyProfileAndPrivacy(
  userId: string,
  input: UpsertBodyProfileInput,
  db: PrismaClient = getPrismaClient(),
): Promise<UserMemorySnapshot> {
  assertAllowedTopLevelKeys(input as Record<string, unknown>, UPSERT_PROFILE_ALLOWED_KEYS);
  assertNoRawImagePayload(input);

  const heightCm = parseRequiredMeasurement(input.heightCm, '身高(cm)', 120, 230);
  const weightKg = parseRequiredMeasurement(input.weightKg, '体重(kg)', 25, 250);
  const chestCm = parseOptionalMeasurement(input.chestCm, '胸围(cm)', 50, 180);
  const waistCm = parseOptionalMeasurement(input.waistCm, '腰围(cm)', 40, 180);
  const hipCm = parseOptionalMeasurement(input.hipCm, '臀围(cm)', 50, 190);
  const shoulderCm = parseOptionalMeasurement(input.shoulderCm, '肩宽(cm)', 25, 75);
  const bodyShape = parseOptionalShortText(input.bodyShape, '身型标签', 32);
  const skinTone = parseOptionalShortText(input.skinTone, '肤色倾向', 24);

  const hasExplicitPresetField = Object.prototype.hasOwnProperty.call(input, 'presetAvatarId');
  let requestedManualAvatarId: string | null = null;
  if (
    hasExplicitPresetField &&
    input.presetAvatarId !== null &&
    input.presetAvatarId !== undefined &&
    input.presetAvatarId !== ''
  ) {
    if (typeof input.presetAvatarId !== 'string' || !isValidPresetAvatarId(input.presetAvatarId)) {
      throw new ProfileValidationError('所选数字素体编号不存在', 400);
    }
    requestedManualAvatarId = input.presetAvatarId;
  }

  const autoRecommendedId = recommendPresetAvatarId({
    heightCm,
    weightKg,
    bodyShape,
  });

  const privacyMode =
    input.privacyMode !== undefined ? validatePrivacyMode(input.privacyMode) : undefined;

  await db.$transaction(async tx => {
    const existingUser = await tx.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        bodyProfile: { select: { presetAvatarId: true, styleMemoryJson: true } },
      },
    });
    if (!existingUser) {
      throw new ProfileValidationError('账号不存在或已被销毁', 404);
    }

    if (privacyMode) {
      await tx.user.update({
        where: { id: userId },
        data: { privacyMode },
      });
    }

    const prevMemory = parseStoredStyleMemoryPayload(existingUser.bodyProfile?.styleMemoryJson);

    // Determine whether presetAvatarId is manually locked or auto-following measurements:
    // - Explicit valid ID passed -> locked to that ID
    // - Explicit null/empty passed -> unlocked (auto-follow measurements)
    // - Field omitted -> keep previous lock state if locked, else auto-follow
    let nextPresetLocked: boolean;
    let finalPresetAvatarId: string;
    if (hasExplicitPresetField) {
      if (requestedManualAvatarId) {
        nextPresetLocked = true;
        finalPresetAvatarId = requestedManualAvatarId;
      } else {
        nextPresetLocked = false;
        finalPresetAvatarId = autoRecommendedId;
      }
    } else if (prevMemory.presetLocked && existingUser.bodyProfile?.presetAvatarId) {
      nextPresetLocked = true;
      finalPresetAvatarId = existingUser.bodyProfile.presetAvatarId;
    } else {
      nextPresetLocked = false;
      finalPresetAvatarId = autoRecommendedId;
    }

    const baseTags =
      input.styleMemory !== undefined
        ? normalizeStyleMemory(input.styleMemory)
        : {
            liked: prevMemory.liked,
            avoid: prevMemory.avoid,
            ...(prevMemory.priorityRanking ? { priorityRanking: prevMemory.priorityRanking } : {}),
            ...(prevMemory.dimensionPreferences
              ? { dimensionPreferences: prevMemory.dimensionPreferences }
              : {}),
          };

    const nextPriorityRanking = baseTags.priorityRanking ?? prevMemory.priorityRanking;
    const nextDimensionPreferences =
      baseTags.dimensionPreferences ?? prevMemory.dimensionPreferences;

    const styleMemoryJson = JSON.stringify({
      liked: baseTags.liked,
      avoid: baseTags.avoid,
      ...(nextPriorityRanking ? { priorityRanking: nextPriorityRanking } : {}),
      ...(nextDimensionPreferences ? { dimensionPreferences: nextDimensionPreferences } : {}),
      presetLocked: nextPresetLocked,
    });

    await tx.bodyProfile.upsert({
      where: { userId },
      create: {
        userId,
        heightCm,
        weightKg,
        chestCm,
        waistCm,
        hipCm,
        shoulderCm,
        bodyShape,
        skinTone,
        presetAvatarId: finalPresetAvatarId,
        styleMemoryJson,
      },
      update: {
        heightCm,
        weightKg,
        chestCm,
        waistCm,
        hipCm,
        shoulderCm,
        bodyShape,
        skinTone,
        presetAvatarId: finalPresetAvatarId,
        styleMemoryJson,
      },
    });
  });

  invalidateUserReadCache(userId);
  return getMemorySnapshot(userId, db);
}

const UPDATE_PRIVACY_ALLOWED_KEYS = ['privacyMode', 'presetAvatarId'] as const;

export async function updatePrivacySettings(
  userId: string,
  input: { privacyMode?: unknown; presetAvatarId?: unknown },
  db: PrismaClient = getPrismaClient(),
): Promise<{
  privacyMode: PrivacyMode;
  presetAvatarId: string | null;
  presetAvatarLocked: boolean;
  presetPersisted: boolean;
}> {
  assertAllowedTopLevelKeys(input as Record<string, unknown>, UPDATE_PRIVACY_ALLOWED_KEYS);
  assertNoRawImagePayload(input);
  const privacyMode = validatePrivacyMode(input.privacyMode);

  const hasPresetKey = Object.prototype.hasOwnProperty.call(input, 'presetAvatarId');
  let requestedPresetId: string | null = null;
  let wantsAutoReset = false;

  if (hasPresetKey) {
    if (input.presetAvatarId === null || input.presetAvatarId === '') {
      wantsAutoReset = true;
    } else {
      if (
        typeof input.presetAvatarId !== 'string' ||
        !isValidPresetAvatarId(input.presetAvatarId)
      ) {
        throw new ProfileValidationError('所选数字素体编号不存在', 400);
      }
      requestedPresetId = input.presetAvatarId;
    }
  }

  let persistedPresetId: string | null = null;
  let persistedLocked = false;
  let presetPersisted = false;

  await db.$transaction(async tx => {
    const existing = await tx.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        bodyProfile: {
          select: {
            heightCm: true,
            weightKg: true,
            bodyShape: true,
            presetAvatarId: true,
            styleMemoryJson: true,
          },
        },
      },
    });
    if (!existing) {
      throw new ProfileValidationError('账号不存在或已被销毁', 404);
    }

    await tx.user.update({
      where: { id: userId },
      data: { privacyMode },
    });

    if (existing.bodyProfile) {
      const prevMem = parseStoredStyleMemoryPayload(existing.bodyProfile.styleMemoryJson);

      if (requestedPresetId) {
        const nextMemJson = JSON.stringify({
          liked: prevMem.liked,
          avoid: prevMem.avoid,
          ...(prevMem.priorityRanking ? { priorityRanking: prevMem.priorityRanking } : {}),
          ...(prevMem.dimensionPreferences
            ? { dimensionPreferences: prevMem.dimensionPreferences }
            : {}),
          presetLocked: true,
        });
        await tx.bodyProfile.update({
          where: { userId },
          data: {
            presetAvatarId: requestedPresetId,
            styleMemoryJson: nextMemJson,
          },
        });
        persistedPresetId = requestedPresetId;
        persistedLocked = true;
        presetPersisted = true;
      } else if (wantsAutoReset) {
        const recomputed = recommendPresetAvatarId({
          heightCm: existing.bodyProfile.heightCm,
          weightKg: existing.bodyProfile.weightKg,
          bodyShape: existing.bodyProfile.bodyShape,
        });
        const nextMemJson = JSON.stringify({
          liked: prevMem.liked,
          avoid: prevMem.avoid,
          ...(prevMem.priorityRanking ? { priorityRanking: prevMem.priorityRanking } : {}),
          ...(prevMem.dimensionPreferences
            ? { dimensionPreferences: prevMem.dimensionPreferences }
            : {}),
          presetLocked: false,
        });
        await tx.bodyProfile.update({
          where: { userId },
          data: {
            presetAvatarId: recomputed,
            styleMemoryJson: nextMemJson,
          },
        });
        persistedPresetId = recomputed;
        persistedLocked = false;
        presetPersisted = true;
      } else {
        persistedPresetId = existing.bodyProfile.presetAvatarId;
        persistedLocked = prevMem.presetLocked === true;
        presetPersisted = true;
      }
    }
  });

  invalidateUserReadCache(userId);
  return {
    privacyMode,
    presetAvatarId: persistedPresetId,
    presetAvatarLocked: persistedLocked,
    presetPersisted,
  };
}

export interface CreateWardrobeItemInput {
  name?: unknown;
  category?: unknown;
  color?: unknown;
  fitStyle?: unknown;
  season?: unknown;
  summaryText?: unknown;
}

const CREATE_WARDROBE_ALLOWED_KEYS = [
  'name',
  'category',
  'color',
  'fitStyle',
  'season',
  'summaryText',
] as const;

export async function addWardrobeItem(
  userId: string,
  input: CreateWardrobeItemInput,
  db: PrismaClient = getPrismaClient(),
): Promise<SerializedWardrobeItem> {
  assertAllowedTopLevelKeys(input as Record<string, unknown>, CREATE_WARDROBE_ALLOWED_KEYS);
  assertNoRawImagePayload(input);

  const name = parseRequiredShortText(input.name, '单品名称', 40);
  if (
    typeof input.category !== 'string' ||
    !(WARDROBE_CATEGORIES as readonly string[]).includes(input.category)
  ) {
    throw new ProfileValidationError('请选择有效的衣橱品类', 400);
  }
  const category = input.category as WardrobeCategory;
  const color = parseRequiredShortText(input.color, '颜色', 20);
  const fitStyle = parseRequiredShortText(input.fitStyle, '版型/风格', 30);
  const season = parseOptionalShortText(input.season, '适用季节', 16);
  const customSummary = parseOptionalShortText(input.summaryText, '单品摘要', 120);

  const summaryText =
    customSummary ??
    `【${WARDROBE_CATEGORY_LABELS[category]}】${color} · ${fitStyle}${season ? `（${season}）` : ''} · ${name}`;

  const created = await db.$transaction(async tx => {
    const userExists = await tx.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!userExists) {
      throw new ProfileValidationError('账号不存在或已被销毁', 404);
    }

    const currentCount = await tx.wardrobeItem.count({ where: { userId } });
    if (currentCount >= MAX_WARDROBE_ITEMS_PER_USER) {
      throw new ProfileValidationError(
        `常穿主力衣橱最多保存 ${MAX_WARDROBE_ITEMS_PER_USER} 件单品，请先精简旧单品`,
        400,
      );
    }

    return tx.wardrobeItem.create({
      data: {
        userId,
        name,
        category,
        color,
        fitStyle,
        season,
        summaryText,
      },
    });
  });

  invalidateUserReadCache(userId);
  return serializeWardrobeItem(created);
}

export async function listWardrobeItems(
  userId: string,
  db: PrismaClient = getPrismaClient(),
): Promise<SerializedWardrobeItem[]> {
  const items = await db.wardrobeItem.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  return items.map(serializeWardrobeItem);
}

export async function deleteWardrobeItem(
  userId: string,
  itemId: string,
  db: PrismaClient = getPrismaClient(),
): Promise<void> {
  const cleanedId = (itemId ?? '').trim();
  if (!cleanedId || cleanedId.length > 64) {
    throw new ProfileValidationError('无效的单品 ID', 400);
  }

  const deleted = await db.wardrobeItem.deleteMany({
    where: {
      id: cleanedId,
      userId,
    },
  });

  if (deleted.count === 0) {
    throw new ProfileValidationError('未找到该衣橱单品或无权删除', 404);
  }
  invalidateUserReadCache(userId);
}

export interface DestroyAccountOptions {
  expectedUserId?: unknown;
  requireExpectedUserId?: boolean;
  db?: PrismaClient;
}

function isPrismaClientLike(val: unknown): val is PrismaClient {
  return Boolean(val && typeof val === 'object' && '$transaction' in val);
}

export async function destroyUserAccountCompletely(
  authenticatedUserId: string,
  confirmText: unknown,
  dbOrOptions: PrismaClient | DestroyAccountOptions = getPrismaClient(),
): Promise<{ destroyedUserId: string }> {
  if (!authenticatedUserId || typeof authenticatedUserId !== 'string') {
    throw new ProfileValidationError('请先登录要销毁的账号', 401);
  }

  const opts: DestroyAccountOptions = isPrismaClientLike(dbOrOptions)
    ? { db: dbOrOptions }
    : dbOrOptions;
  const db = opts.db ?? getPrismaClient();

  if (opts.requireExpectedUserId || opts.expectedUserId !== undefined) {
    if (typeof opts.expectedUserId !== 'string' || !opts.expectedUserId.trim()) {
      throw new ProfileValidationError('缺少目标账号身份核验标识，请刷新页面重新确认', 400);
    }
    if (opts.expectedUserId.trim() !== authenticatedUserId) {
      throw new ProfileValidationError(
        '当前登录身份与确认销毁的目标账号不一致（可能已在其他标签页切换账号），已安全中止销毁',
        409,
      );
    }
  }

  if (typeof confirmText !== 'string' || confirmText.trim() !== DESTROY_CONFIRM_PHRASE) {
    throw new ProfileValidationError(
      `请输入大写确认口令 ${DESTROY_CONFIRM_PHRASE} 以确认彻底销毁账号与全部记忆`,
      400,
    );
  }

  // Deletion target is strictly derived ONLY from the authenticated session `authenticatedUserId`.
  const targetUserId = authenticatedUserId;

  await db.$transaction(async tx => {
    await tx.session.deleteMany({ where: { userId: targetUserId } });
    await tx.tryOnLook.deleteMany({ where: { userId: targetUserId } });
    await tx.garmentAnalysis.deleteMany({ where: { userId: targetUserId } });
    await tx.wardrobeItem.deleteMany({ where: { userId: targetUserId } });
    await tx.bodyProfile.deleteMany({ where: { userId: targetUserId } });

    const deletedUsers = await tx.user.deleteMany({ where: { id: targetUserId } });
    if (deletedUsers.count === 0) {
      throw new ProfileValidationError('账号不存在或已被销毁', 404);
    }
  });

  markUserDestroyed(targetUserId);
  return { destroyedUserId: targetUserId };
}
