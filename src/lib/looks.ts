import type { PrismaClient, TryOnLook } from '@prisma/client';
import { getPrismaClient, isDefaultPrismaClient } from './db';
import {
  captureUserEpoch,
  getCachedUserLooks,
  invalidateUserDataCache,
  setCachedUserLooks,
} from './read-cache';
import {
  type LookVerdict,
  MAX_LOOKS_PER_USER,
  MAX_LOOK_TITLE_LENGTH,
  MAX_PK_GROUP_NAME_LENGTH,
  MAX_PLATFORM_TAG_LENGTH,
  MAX_STYLE_MEMORY_TAGS_PER_SIDE,
  MAX_STYLE_TAG_LENGTH,
  type SerializedLookAnalysisSummary,
  type SerializedLookSlotItem,
  type SerializedLookSlots,
  type SerializedTryOnLook,
} from './looks-shared';
import { ProfileValidationError, assertNoRawImagePayload } from './profile';
import type { StyleMemory } from './profile-shared';
import {
  type DimensionPreferences,
  type ScoreDimensionKey,
  isValidLegacyFiveRanking,
  isValidPriorityRanking,
  normalizeLegacyPriorityRanking,
  sanitizeDimensionPreferences,
} from './scoring';
import { TRYON_SLOT_KEYS, type TryOnSlotKey } from './tryon-shared';

export class LooksValidationError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = 'LooksValidationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

interface StoredSlotsJsonPayload extends SerializedLookSlots {
  _meta?: {
    verdict?: LookVerdict | null;
  };
}

interface StoredStyleMemoryPayload {
  liked: string[];
  avoid: string[];
  priorityRanking?: ScoreDimensionKey[];
  dimensionPreferences?: DimensionPreferences;
  presetLocked?: boolean;
}

const CREATE_LOOK_ALLOWED_KEYS = [
  'title',
  'localImageKey',
  'slots',
  'platformTag',
  'priceCny',
  'pkGroupName',
] as const;

const PATCH_LOOK_ALLOWED_KEYS = ['isFavorite', 'verdict', 'pkGroupName', 'title', 'platformTag', 'priceCny'] as const;

const SILHOUETTE_LABELS: Record<string, string> = {
  slim: '修身版型',
  regular: '合身版型',
  loose: '宽松版型',
  oversized: '落肩廓形',
};

const LENGTH_LABELS: Record<string, string> = {
  cropped: '短款比例',
  mid_long: '中长款',
  long: '长款',
};

const WAISTLINE_LABELS: Record<string, string> = {
  high: '高腰线',
  mid: '中腰',
  low: '低腰',
};

function assertAllowedKeys(
  payload: Record<string, unknown>,
  allowed: readonly string[],
  errorCode = 'UNEXPECTED_FIELD',
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(payload)) {
    if (!allowedSet.has(key)) {
      throw new LooksValidationError(errorCode, `包含不支持的字段: ${key}`, 400);
    }
  }
}

function rejectRawImagePayload(payload: Record<string, unknown>, allowLocalImageKey = false): void {
  try {
    if (allowLocalImageKey && Object.prototype.hasOwnProperty.call(payload, 'localImageKey')) {
      const { localImageKey, ...rest } = payload;
      assertNoRawImagePayload(rest);
      if (typeof localImageKey === 'string') {
        assertNoRawImagePayload({ value: localImageKey });
      }
      return;
    }
    assertNoRawImagePayload(payload);
  } catch (err) {
    const msg =
      err instanceof ProfileValidationError
        ? err.message
        : '隐私安全红线拦截：严禁向服务端提交图片二进制或 Base64，成片仅保存在浏览器本地 IndexedDB';
    throw new LooksValidationError('IMAGE_PAYLOAD_FORBIDDEN', msg, 400);
  }
}

function parseRequiredTitle(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new LooksValidationError('INVALID_TITLE', '请填写试穿搭配标题', 400);
  }
  const cleaned = raw.trim();
  if (!cleaned) {
    throw new LooksValidationError('INVALID_TITLE', '请填写试穿搭配标题', 400);
  }
  if (cleaned.length > MAX_LOOK_TITLE_LENGTH) {
    throw new LooksValidationError(
      'INVALID_TITLE',
      `标题长度不能超过 ${MAX_LOOK_TITLE_LENGTH} 个字符`,
      400,
    );
  }
  return cleaned;
}

function parseOptionalText(
  raw: unknown,
  label: string,
  maxLen: number,
  errorCode: string,
): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') {
    throw new LooksValidationError(errorCode, `${label}必须为文本`, 400);
  }
  const cleaned = raw.trim();
  if (!cleaned) return null;
  if (cleaned.length > maxLen) {
    throw new LooksValidationError(errorCode, `${label}不能超过 ${maxLen} 个字符`, 400);
  }
  return cleaned;
}

function parseOptionalPrice(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'boolean' || Array.isArray(raw)) {
    throw new LooksValidationError('INVALID_PRICE', '价格格式不正确', 400);
  }
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || num < 0 || num > 1_000_000) {
    throw new LooksValidationError('INVALID_PRICE', '价格需在 0 ~ 1000000 元之间', 400);
  }
  return Math.round(num * 100) / 100;
}

function parseLocalImageKey(userId: string, raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new LooksValidationError('INVALID_LOCAL_IMAGE_KEY', '缺少本机成片索引键', 400);
  }
  const cleaned = raw.trim();
  if (!cleaned || cleaned.length > 160 || /\s/.test(cleaned)) {
    throw new LooksValidationError('INVALID_LOCAL_IMAGE_KEY', '本机成片索引键格式无效', 400);
  }
  const expectedPrefix = `tryon:${userId}:`;
  if (!cleaned.startsWith(expectedPrefix) || cleaned.length <= expectedPrefix.length) {
    throw new LooksValidationError(
      'INVALID_LOCAL_IMAGE_KEY',
      '本机成片索引键与当前登录账号不匹配',
      400,
    );
  }
  return cleaned;
}

function parseSlotsInput(raw: unknown): SerializedLookSlots {
  if (raw === null || raw === undefined) {
    return {};
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new LooksValidationError('INVALID_SLOTS', '槽位摘要必须为 JSON 对象', 400);
  }
  const obj = raw as Record<string, unknown>;
  assertAllowedKeys(obj, TRYON_SLOT_KEYS, 'INVALID_SLOTS');

  const out: SerializedLookSlots = {};
  for (const key of TRYON_SLOT_KEYS) {
    const entry = obj[key];
    if (entry === null || entry === undefined) {
      continue;
    }
    if (typeof entry !== 'object' || Array.isArray(entry)) {
      throw new LooksValidationError('INVALID_SLOTS', `槽位 ${key} 格式无效`, 400);
    }
    const entryObj = entry as Record<string, unknown>;
    assertAllowedKeys(entryObj, ['label', 'analysisId'], 'INVALID_SLOTS');

    const label =
      parseOptionalText(entryObj.label, `槽位 ${key} 名称`, 60, 'INVALID_SLOTS') ?? '';
    const analysisId = parseOptionalText(
      entryObj.analysisId,
      `槽位 ${key} 分析 ID`,
      64,
      'INVALID_SLOTS',
    );
    if (!label && !analysisId) continue;
    out[key] = { label, analysisId };
  }
  return out;
}

function parseStoredSlotsJson(rawJson: string): {
  slots: SerializedLookSlots;
  verdict: LookVerdict | null;
} {
  try {
    const parsed = JSON.parse(rawJson) as StoredSlotsJsonPayload;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { slots: {}, verdict: null };
    }
    const slots: SerializedLookSlots = {};
    for (const key of TRYON_SLOT_KEYS) {
      const item = parsed[key] as SerializedLookSlotItem | null | undefined;
      if (item && typeof item === 'object') {
        slots[key] = {
          label: typeof item.label === 'string' ? item.label : '',
          analysisId: typeof item.analysisId === 'string' ? item.analysisId : null,
        };
      }
    }
    const rawVerdict = parsed._meta?.verdict;
    const verdict: LookVerdict | null =
      rawVerdict === 'favorite' || rawVerdict === 'eliminate' ? rawVerdict : null;
    return { slots, verdict };
  } catch {
    return { slots: {}, verdict: null };
  }
}

function serializeStoredSlotsJson(slots: SerializedLookSlots, verdict: LookVerdict | null): string {
  const payload: StoredSlotsJsonPayload = { ...slots };
  if (verdict) {
    payload._meta = { verdict };
  }
  return JSON.stringify(payload);
}

function collectAnalysisIds(slots: SerializedLookSlots): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const key of TRYON_SLOT_KEYS) {
    const id = slots[key]?.analysisId?.trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function cleanStyleTagList(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of input) {
    if (typeof item !== 'string') continue;
    const tag = item.trim().slice(0, MAX_STYLE_TAG_LENGTH);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length >= MAX_STYLE_MEMORY_TAGS_PER_SIDE) break;
  }
  return out;
}

function parseStoredStyleMemoryPayload(rawJson: string | null | undefined): StoredStyleMemoryPayload {
  if (!rawJson) return { liked: [], avoid: [], presetLocked: false };
  try {
    const parsed = JSON.parse(rawJson) as {
      liked?: unknown;
      avoid?: unknown;
      priorityRanking?: unknown;
      dimensionPreferences?: unknown;
      presetLocked?: unknown;
    };
    const priorityRanking: ScoreDimensionKey[] | undefined =
      isValidPriorityRanking(parsed?.priorityRanking) ||
      isValidLegacyFiveRanking(parsed?.priorityRanking)
        ? normalizeLegacyPriorityRanking(parsed.priorityRanking).ranking
        : undefined;
    const dimensionPreferences = sanitizeDimensionPreferences(parsed?.dimensionPreferences);
    return {
      liked: cleanStyleTagList(parsed?.liked),
      avoid: cleanStyleTagList(parsed?.avoid),
      ...(priorityRanking ? { priorityRanking } : {}),
      ...(dimensionPreferences ? { dimensionPreferences } : {}),
      presetLocked: parsed?.presetLocked === true,
    };
  } catch {
    return { liked: [], avoid: [], presetLocked: false };
  }
}

interface AnalysisRecordForLook {
  id: string;
  title: string | null;
  category: string;
  platformTag: string | null;
  priceCny: number | null;
  parsedSpecsJson: string;
  fitReportJson: string;
  wardrobeScore: number;
}

function toAnalysisSummary(row: AnalysisRecordForLook): SerializedLookAnalysisSummary {
  let recommendedSize: string | null = null;
  let summaryHeadline: string | null = null;
  let roastWarnings: string[] = [];

  try {
    const report = JSON.parse(row.fitReportJson) as {
      recommendedSize?: unknown;
      summaryHeadline?: unknown;
      roastWarnings?: unknown;
    };
    if (typeof report?.recommendedSize === 'string' && report.recommendedSize.trim()) {
      recommendedSize = report.recommendedSize.trim();
    }
    if (typeof report?.summaryHeadline === 'string' && report.summaryHeadline.trim()) {
      summaryHeadline = report.summaryHeadline.trim();
    }
    if (Array.isArray(report?.roastWarnings)) {
      roastWarnings = report.roastWarnings
        .filter((w): w is string => typeof w === 'string' && Boolean(w.trim()))
        .map((w) => w.trim())
        .slice(0, 4);
    }
  } catch {
    // Ignore malformed historical fitReportJson.
  }

  return {
    id: row.id,
    title: row.title,
    category: row.category,
    platformTag: row.platformTag,
    priceCny: row.priceCny,
    recommendedSize,
    summaryHeadline,
    roastWarnings,
    wardrobeScore: row.wardrobeScore,
  };
}

const STYLE_KEYWORD_RULES: ReadonlyArray<{ pattern: RegExp; tag: string }> = [
  { pattern: /学院/, tag: '学院风' },
  { pattern: /韩系温柔|韩系/, tag: '韩系温柔' },
  { pattern: /法式慵懒|法式/, tag: '法式慵懒' },
  { pattern: /美式复古|美式/, tag: '美式复古' },
  { pattern: /港风复古|港风/, tag: '港风复古' },
  { pattern: /新中式|中式/, tag: '新中式' },
  { pattern: /千禧|y2k/i, tag: '千禧Y2K' },
  { pattern: /森系|森女|文艺/, tag: '森系文艺' },
  { pattern: /运动休闲|运动/, tag: '运动休闲' },
  { pattern: /日常通勤|通勤/, tag: '日常通勤' },
  { pattern: /职场干练|职场|OL/i, tag: '职场干练' },
  { pattern: /极简高级|极简|静奢/, tag: '极简高级' },
  { pattern: /街头工装|工装|街头/, tag: '街头工装' },
  { pattern: /甜酷/, tag: '甜酷风' },
  { pattern: /公主裙|公主风|洛丽塔/, tag: '公主风' },
  { pattern: /小香风/, tag: '小香风' },
  { pattern: /赫本风/, tag: '赫本风' },
  { pattern: /知识分子/, tag: '知识分子风' },
  { pattern: /温柔/, tag: '温柔风' },
  { pattern: /复古/, tag: '复古风' },
  { pattern: /日系/, tag: '日系风' },
];

function extractTagsFromAnalyses(
  analyses: AnalysisRecordForLook[],
  verdict: LookVerdict,
  extraText = '',
): string[] {
  const tags: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string | null | undefined) => {
    if (!raw) return;
    const cleaned = raw.trim().slice(0, MAX_STYLE_TAG_LENGTH);
    if (!cleaned || seen.has(cleaned)) return;
    seen.add(cleaned);
    tags.push(cleaned);
  };

  // First extract aesthetic style keywords (e.g. 学院风 / 法式慵懒 / 韩系温柔) from look title, slot labels & analyses
  const combinedTextParts = [extraText];
  for (const row of analyses) {
    if (row.title) combinedTextParts.push(row.title);
    try {
      const report = JSON.parse(row.fitReportJson) as {
        summaryHeadline?: unknown;
        directorVerdict?: unknown;
      };
      if (typeof report?.summaryHeadline === 'string') combinedTextParts.push(report.summaryHeadline);
      if (typeof report?.directorVerdict === 'string') combinedTextParts.push(report.directorVerdict);
    } catch {
      // Ignore malformed fitReportJson.
    }
  }
  const combinedText = combinedTextParts.join(' ');
  for (const rule of STYLE_KEYWORD_RULES) {
    if (rule.pattern.test(combinedText)) {
      push(verdict === 'eliminate' ? `避雷${rule.tag}` : rule.tag);
    }
  }

  for (const row of analyses) {
    let specs: {
      subCategory?: unknown;
      silhouette?: unknown;
      lengthClass?: unknown;
      waistline?: unknown;
      sleeveStyle?: unknown;
      neckline?: unknown;
      fabricComposition?: Array<{ material?: unknown; percentage?: unknown }>;
      riskHintsFromVisual?: unknown;
    } | null = null;
    try {
      specs = JSON.parse(row.parsedSpecsJson);
    } catch {
      specs = null;
    }

    if (specs) {
      if (typeof specs.silhouette === 'string' && SILHOUETTE_LABELS[specs.silhouette]) {
        push(SILHOUETTE_LABELS[specs.silhouette]);
      }
      if (typeof specs.waistline === 'string' && WAISTLINE_LABELS[specs.waistline]) {
        push(WAISTLINE_LABELS[specs.waistline]);
      }
      if (typeof specs.lengthClass === 'string' && LENGTH_LABELS[specs.lengthClass]) {
        push(LENGTH_LABELS[specs.lengthClass]);
      }
      if (typeof specs.subCategory === 'string' && verdict === 'favorite') {
        push(specs.subCategory);
      }
      if (typeof specs.sleeveStyle === 'string') {
        if (verdict === 'eliminate' && /落肩|泡泡袖|宽肩/.test(specs.sleeveStyle)) {
          push(specs.sleeveStyle);
        } else if (verdict === 'favorite') {
          push(specs.sleeveStyle);
        }
      }
      if (typeof specs.neckline === 'string' && verdict === 'favorite') {
        push(specs.neckline);
      }
      if (Array.isArray(specs.fabricComposition)) {
        for (const comp of specs.fabricComposition) {
          const mat = typeof comp?.material === 'string' ? comp.material.trim() : '';
          const pct = typeof comp?.percentage === 'number' ? comp.percentage : null;
          if (!mat) continue;
          if (verdict === 'eliminate' && /涤纶|聚酯/.test(mat) && (pct === null || pct >= 50)) {
            push('高比例聚酯纤维');
          } else if (verdict === 'favorite' && /棉|羊毛|羊绒|亚麻|真丝|天丝/.test(mat)) {
            push(mat);
          }
        }
      }
      if (verdict === 'eliminate' && Array.isArray(specs.riskHintsFromVisual)) {
        for (const hint of specs.riskHintsFromVisual) {
          if (typeof hint === 'string' && hint.trim()) {
            push(hint.split(/[，,；;。]/)[0]);
          }
        }
      }
    }

    if (verdict === 'eliminate') {
      try {
        const report = JSON.parse(row.fitReportJson) as { roastWarnings?: unknown };
        if (Array.isArray(report?.roastWarnings)) {
          for (const warn of report.roastWarnings.slice(0, 2)) {
            if (typeof warn === 'string' && warn.trim()) {
              push(warn.split(/[，,；;。]/)[0]);
            }
          }
        }
      } catch {
        // Ignore malformed fitReportJson.
      }
    }
  }

  return tags.slice(0, 8);
}

function hydrateTryOnLook(
  row: TryOnLook,
  analysisMap: Map<string, SerializedLookAnalysisSummary>,
): SerializedTryOnLook {
  const { slots, verdict } = parseStoredSlotsJson(row.slotsJson);
  const linkedAnalyses: SerializedLookAnalysisSummary[] = [];
  for (const id of collectAnalysisIds(slots)) {
    const summary = analysisMap.get(id);
    if (summary) linkedAnalyses.push(summary);
  }

  return {
    id: row.id,
    userId: row.userId,
    title: row.title,
    localImageKey: row.localImageKey,
    slots,
    verdict,
    platformTag: row.platformTag,
    priceCny: row.priceCny,
    pkGroupName: row.pkGroupName,
    isFavorite: row.isFavorite,
    createdAt: row.createdAt.toISOString(),
    linkedAnalyses,
  };
}

async function fetchUserAnalysisMap(
  userId: string,
  analysisIds: string[],
  db: PrismaClient,
): Promise<Map<string, SerializedLookAnalysisSummary>> {
  const map = new Map<string, SerializedLookAnalysisSummary>();
  if (analysisIds.length === 0) return map;

  const rows = await db.garmentAnalysis.findMany({
    where: {
      userId,
      id: { in: analysisIds },
    },
    select: {
      id: true,
      title: true,
      category: true,
      platformTag: true,
      priceCny: true,
      parsedSpecsJson: true,
      fitReportJson: true,
      wardrobeScore: true,
    },
  });

  for (const row of rows) {
    map.set(row.id, toAnalysisSummary(row));
  }
  return map;
}

export interface ListLooksOptions {
  useReadCache?: boolean;
  forceCacheForTest?: boolean;
  nowMs?: number;
  cacheTtlMs?: number;
}

export async function hydrateUserLooksRows(
  rows: TryOnLook[],
  userId: string,
  db: PrismaClient = getPrismaClient(),
  preloadedAnalysesMap?: ReadonlyMap<string, AnalysisRecordForLook>,
): Promise<SerializedTryOnLook[]> {
  const allAnalysisIds = new Set<string>();
  for (const row of rows) {
    const { slots } = parseStoredSlotsJson(row.slotsJson);
    for (const id of collectAnalysisIds(slots)) {
      allAnalysisIds.add(id);
    }
  }

  const analysisMap = new Map<string, SerializedLookAnalysisSummary>();
  const missingIds: string[] = [];
  for (const id of allAnalysisIds) {
    const preloaded = preloadedAnalysesMap?.get(id);
    if (preloaded) {
      analysisMap.set(id, toAnalysisSummary(preloaded));
    } else {
      missingIds.push(id);
    }
  }

  if (missingIds.length > 0) {
    const fetchedMap = await fetchUserAnalysisMap(userId, missingIds, db);
    for (const [id, summary] of fetchedMap.entries()) {
      analysisMap.set(id, summary);
    }
  }

  return rows.map((row) => hydrateTryOnLook(row, analysisMap));
}

export async function listUserLooks(
  userId: string,
  filters: { pkGroupName?: string | null; onlyFavorites?: boolean } = {},
  db: PrismaClient = getPrismaClient(),
  options: ListLooksOptions = {},
): Promise<SerializedTryOnLook[]> {
  const pkGroupName = filters.pkGroupName?.trim() || null;
  const isUnfiltered = !pkGroupName && !filters.onlyFavorites;
  const nowMs = options.nowMs ?? Date.now();
  const canUseCache =
    isUnfiltered &&
    options.useReadCache === true &&
    (options.forceCacheForTest === true || isDefaultPrismaClient(db));

  let capturedUserEpoch: number | undefined;
  if (canUseCache) {
    const cached = getCachedUserLooks(userId, nowMs);
    if (cached) return cached;
    capturedUserEpoch = captureUserEpoch(userId);
  }

  const rows = await db.tryOnLook.findMany({
    where: {
      userId,
      ...(pkGroupName ? { pkGroupName } : {}),
      ...(filters.onlyFavorites ? { isFavorite: true } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });

  const hydrated = await hydrateUserLooksRows(rows, userId, db);
  if (canUseCache) {
    setCachedUserLooks(userId, hydrated, nowMs, options.cacheTtlMs, {
      expectedUserEpoch: capturedUserEpoch,
    });
  }
  return hydrated;
}

export async function createUserLook(
  userId: string,
  input: Record<string, unknown>,
  db: PrismaClient = getPrismaClient(),
): Promise<SerializedTryOnLook> {
  assertAllowedKeys(input, CREATE_LOOK_ALLOWED_KEYS);
  rejectRawImagePayload(input, true);

  const title = parseRequiredTitle(input.title);
  const localImageKey = parseLocalImageKey(userId, input.localImageKey);
  const slots = parseSlotsInput(input.slots);
  const platformTag = parseOptionalText(
    input.platformTag,
    '平台标签',
    MAX_PLATFORM_TAG_LENGTH,
    'INVALID_PLATFORM_TAG',
  );
  const priceCny = parseOptionalPrice(input.priceCny);
  const pkGroupName = parseOptionalText(
    input.pkGroupName,
    'PK 分组名',
    MAX_PK_GROUP_NAME_LENGTH,
    'INVALID_PK_GROUP_NAME',
  );

  const analysisIds = collectAnalysisIds(slots);

  const created = await db.$transaction(async (tx) => {
    const userExists = await tx.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });
    if (!userExists) {
      throw new LooksValidationError('USER_NOT_FOUND', '账号不存在或已被销毁', 404);
    }

    const count = await tx.tryOnLook.count({ where: { userId } });
    if (count >= MAX_LOOKS_PER_USER) {
      throw new LooksValidationError(
        'LOOK_LIMIT_REACHED',
        `个人试衣库最多保存 ${MAX_LOOKS_PER_USER} 套搭配，请先删除旧记录`,
        400,
      );
    }

    if (analysisIds.length > 0) {
      const owned = await tx.garmentAnalysis.findMany({
        where: { userId, id: { in: analysisIds } },
        select: { id: true },
      });
      if (owned.length !== analysisIds.length) {
        throw new LooksValidationError(
          'ANALYSIS_NOT_FOUND',
          '槽位关联的体检记录不存在或无权引用',
          404,
        );
      }
    }

    return tx.tryOnLook.create({
      data: {
        userId,
        title,
        localImageKey,
        slotsJson: serializeStoredSlotsJson(slots, null),
        platformTag,
        priceCny,
        pkGroupName,
        isFavorite: false,
      },
    });
  });

  const analysisMap = await fetchUserAnalysisMap(userId, analysisIds, db);
  invalidateUserDataCache(userId);
  return hydrateTryOnLook(created, analysisMap);
}

export async function updateUserLook(
  userId: string,
  lookId: string,
  input: Record<string, unknown>,
  db: PrismaClient = getPrismaClient(),
): Promise<{
  look: SerializedTryOnLook;
  updatedStyleMemory: StyleMemory;
  addedTags: string[];
  hasBodyProfile: boolean;
}> {
  const cleanedId = (lookId ?? '').trim();
  if (!cleanedId || cleanedId.length > 64) {
    throw new LooksValidationError('INVALID_LOOK_ID', '无效的试穿记录 ID', 400);
  }

  assertAllowedKeys(input, PATCH_LOOK_ALLOWED_KEYS);
  rejectRawImagePayload(input);

  const hasIsFavorite = Object.prototype.hasOwnProperty.call(input, 'isFavorite');
  const hasVerdict = Object.prototype.hasOwnProperty.call(input, 'verdict');
  const hasPkGroupName = Object.prototype.hasOwnProperty.call(input, 'pkGroupName');
  const hasTitle = Object.prototype.hasOwnProperty.call(input, 'title');
  const hasPlatformTag = Object.prototype.hasOwnProperty.call(input, 'platformTag');
  const hasPriceCny = Object.prototype.hasOwnProperty.call(input, 'priceCny');

  if (hasIsFavorite && typeof input.isFavorite !== 'boolean') {
    throw new LooksValidationError('INVALID_FAVORITE_FLAG', 'isFavorite 必须为布尔值', 400);
  }

  let requestedVerdict: LookVerdict | null | undefined = undefined;
  if (hasVerdict) {
    if (input.verdict === null) {
      requestedVerdict = null;
    } else if (input.verdict === 'favorite' || input.verdict === 'eliminate') {
      requestedVerdict = input.verdict;
    } else {
      throw new LooksValidationError(
        'INVALID_VERDICT',
        'verdict 仅支持 favorite 或 eliminate',
        400,
      );
    }
  }

  const nextPkGroupName = hasPkGroupName
    ? parseOptionalText(
        input.pkGroupName,
        'PK 分组名',
        MAX_PK_GROUP_NAME_LENGTH,
        'INVALID_PK_GROUP_NAME',
      )
    : undefined;
  const nextTitle = hasTitle ? parseRequiredTitle(input.title) : undefined;
  const nextPlatformTag = hasPlatformTag
    ? parseOptionalText(
        input.platformTag,
        '平台标签',
        MAX_PLATFORM_TAG_LENGTH,
        'INVALID_PLATFORM_TAG',
      )
    : undefined;
  const nextPriceCny = hasPriceCny ? parseOptionalPrice(input.priceCny) : undefined;

  const outcome = await db.$transaction(async (tx) => {
    const existing = await tx.tryOnLook.findFirst({
      where: { id: cleanedId, userId },
    });
    if (!existing) {
      throw new LooksValidationError('LOOK_NOT_FOUND', '未找到该试穿记录或无权操作', 404);
    }

    const { slots, verdict: prevVerdict } = parseStoredSlotsJson(existing.slotsJson);
    let nextIsFavorite = existing.isFavorite;
    let nextVerdict: LookVerdict | null = prevVerdict;

    if (hasVerdict) {
      nextVerdict = requestedVerdict ?? null;
      if (requestedVerdict === 'favorite') {
        nextIsFavorite = true;
      } else if (requestedVerdict === 'eliminate') {
        nextIsFavorite = false;
      }
    }
    if (hasIsFavorite) {
      nextIsFavorite = input.isFavorite as boolean;
      if (nextIsFavorite && !hasVerdict) {
        nextVerdict = 'favorite';
      } else if (!nextIsFavorite && !hasVerdict && nextVerdict === 'favorite') {
        nextVerdict = null;
      }
    }

    const updatedLookRow = await tx.tryOnLook.update({
      where: { id: existing.id },
      data: {
        ...(nextTitle !== undefined ? { title: nextTitle } : {}),
        ...(nextPlatformTag !== undefined ? { platformTag: nextPlatformTag } : {}),
        ...(nextPriceCny !== undefined ? { priceCny: nextPriceCny } : {}),
        ...(nextPkGroupName !== undefined ? { pkGroupName: nextPkGroupName } : {}),
        isFavorite: nextIsFavorite,
        slotsJson: serializeStoredSlotsJson(slots, nextVerdict),
      },
    });

    const feedbackVerdict: LookVerdict | null =
      requestedVerdict === 'favorite' || requestedVerdict === 'eliminate'
        ? requestedVerdict
        : hasIsFavorite && input.isFavorite === true
          ? 'favorite'
          : null;

    const analysisIds = collectAnalysisIds(slots);
    const analyses =
      analysisIds.length > 0
        ? await tx.garmentAnalysis.findMany({
            where: { userId, id: { in: analysisIds } },
            select: {
              id: true,
              title: true,
              category: true,
              platformTag: true,
              priceCny: true,
              parsedSpecsJson: true,
              fitReportJson: true,
              wardrobeScore: true,
            },
          })
        : [];

    const profile = await tx.bodyProfile.findUnique({
      where: { userId },
      select: { id: true, styleMemoryJson: true },
    });

    const prevMemory = parseStoredStyleMemoryPayload(profile?.styleMemoryJson);
    let finalMemory: StyleMemory = {
      liked: prevMemory.liked,
      avoid: prevMemory.avoid,
    };
    const addedTags: string[] = [];

    if (profile && feedbackVerdict) {
      const slotLabelsText = Object.values(slots)
        .map((s) => s?.label ?? '')
        .join(' ');
      const candidateTags = extractTagsFromAnalyses(
        analyses,
        feedbackVerdict,
        `${updatedLookRow.title} ${slotLabelsText}`,
      );
      const targetKey = feedbackVerdict === 'favorite' ? 'liked' : 'avoid';
      const existingList = targetKey === 'liked' ? prevMemory.liked : prevMemory.avoid;
      const existingSet = new Set(existingList);
      const merged = [...existingList];

      for (const tag of candidateTags) {
        if (merged.length >= MAX_STYLE_MEMORY_TAGS_PER_SIDE) break;
        if (!existingSet.has(tag)) {
          existingSet.add(tag);
          merged.push(tag);
          addedTags.push(tag);
        }
      }

      if (addedTags.length > 0) {
        finalMemory =
          targetKey === 'liked'
            ? {
                liked: merged,
                avoid: prevMemory.avoid,
                ...(prevMemory.priorityRanking ? { priorityRanking: prevMemory.priorityRanking } : {}),
                ...(prevMemory.dimensionPreferences
                  ? { dimensionPreferences: prevMemory.dimensionPreferences }
                  : {}),
              }
            : {
                liked: prevMemory.liked,
                avoid: merged,
                ...(prevMemory.priorityRanking ? { priorityRanking: prevMemory.priorityRanking } : {}),
                ...(prevMemory.dimensionPreferences
                  ? { dimensionPreferences: prevMemory.dimensionPreferences }
                  : {}),
              };

        // Preserve `presetLocked`, `priorityRanking`, and `dimensionPreferences` when updating style tags.
        await tx.bodyProfile.update({
          where: { userId },
          data: {
            styleMemoryJson: JSON.stringify({
              liked: finalMemory.liked,
              avoid: finalMemory.avoid,
              ...(prevMemory.priorityRanking ? { priorityRanking: prevMemory.priorityRanking } : {}),
              ...(prevMemory.dimensionPreferences
                ? { dimensionPreferences: prevMemory.dimensionPreferences }
                : {}),
              presetLocked: prevMemory.presetLocked === true,
            }),
          },
        });
      }
    }

    const analysisMap = new Map<string, SerializedLookAnalysisSummary>();
    for (const row of analyses) {
      analysisMap.set(row.id, toAnalysisSummary(row));
    }

    return {
      look: hydrateTryOnLook(updatedLookRow, analysisMap),
      updatedStyleMemory: finalMemory,
      addedTags,
      hasBodyProfile: Boolean(profile),
    };
  });

  invalidateUserDataCache(userId);
  return outcome;
}

export async function deleteUserLook(
  userId: string,
  lookId: string,
  db: PrismaClient = getPrismaClient(),
): Promise<{ deletedId: string; localImageKey: string; canDeleteLocalImage: boolean }> {
  const cleanedId = (lookId ?? '').trim();
  if (!cleanedId || cleanedId.length > 64) {
    throw new LooksValidationError('INVALID_LOOK_ID', '无效的试穿记录 ID', 400);
  }

  const result = await db.$transaction(async (tx) => {
    const existing = await tx.tryOnLook.findFirst({
      where: { id: cleanedId, userId },
      select: { id: true, localImageKey: true },
    });
    if (!existing) {
      throw new LooksValidationError('LOOK_NOT_FOUND', '未找到该试穿记录或无权删除', 404);
    }

    await tx.tryOnLook.delete({ where: { id: existing.id } });

    const remainingRefs = await tx.tryOnLook.count({
      where: { userId, localImageKey: existing.localImageKey },
    });

    return {
      deletedId: existing.id,
      localImageKey: existing.localImageKey,
      canDeleteLocalImage: remainingRefs === 0,
    };
  });
  invalidateUserDataCache(userId);
  return result;
}
