import type { BodyProfile, GarmentAnalysis, PrismaClient, WardrobeItem } from '@prisma/client';
import { getPrismaClient } from './db';
import { invalidateUserDataCache } from './read-cache';
import {
  type EvaluatedFitReport,
  type FitBodyProfileInput,
  type FitDimensionCheck,
  type FitStyleMemory,
  type FitWardrobeItemInput,
  evaluateGarmentFit,
} from './fit-engine';
import { WARDROBE_CATEGORIES, type WardrobeCategory } from './profile-shared';
import { formatShanghaiDayKey } from './quota';
import {
  type ScoreBreakdown,
  isValidLegacyFiveRanking,
  isValidPriorityRanking,
  normalizeLegacyPriorityRanking,
  sanitizeDimensionPreferences,
} from './scoring';
import {
  MAX_OUTFIT_EXTRA_IMAGES,
  MAX_SIZE_CHART_IMAGES,
  type OutfitHarmonyReport,
  type ParsedGarmentSpecs,
  VLM_SPECS_PARSER_VERSION,
  VlmAnalyzerError,
  analyzeGarmentWithVlm,
  assertVlmApiKeyPresent,
  computeCompositeAnalysisSha256,
  evaluateWithFashionDirector,
  parseAndValidateImageDataUrl,
  resolveConfiguredVlmModel,
  resolveConfiguredVlmProvider,
  sanitizeOutfitHarmony,
  sanitizeParsedGarmentSpecs,
  sha256Hex,
} from './providers/vlm-analyzer';
import { type VlmProviderKind, getDailyLiveVlmCap } from './quota';

export { PLATFORM_TAG_OPTIONS } from './analyze-shared';

export type PreliminaryFitReport = EvaluatedFitReport;

export interface SerializedGarmentAnalysis {
  id: string;
  userId: string;
  imageSha256: string;
  title: string;
  platformTag: string | null;
  priceCny: number | null;
  category: WardrobeCategory;
  parsedSpecs: ParsedGarmentSpecs;
  fitReport: PreliminaryFitReport;
  wardrobeScore: number;
  createdAt: string;
}

export interface AnalyzeGarmentResult {
  analysis: SerializedGarmentAnalysis;
  cacheHit: boolean;
}

export interface AnalyzeGarmentOptions {
  db?: PrismaClient;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  directorTimeoutMs?: number;
}

const ALLOWED_ANALYZE_KEYS = new Set([
  'garmentImageDataUrl',
  'outfitImageDataUrls',
  'sizeChartImageDataUrl',
  'sizeChartImageDataUrls',
  'platformTag',
  'priceCny',
  'clientHintColor',
  'forceRefresh',
  'byokApiKey',
  'byokProvider',
]);

const PER_USER_LIVE_VLM_WINDOW_MS = 60 * 1000;
const PER_USER_LIVE_VLM_MAX_PER_MIN = 10;
const FORCE_REFRESH_LIVE_COOLDOWN_MS = 30 * 1000;

function assertAllowedAnalyzeKeys(payload: Record<string, unknown>): void {
  for (const key of Object.keys(payload)) {
    if (!ALLOWED_ANALYZE_KEYS.has(key)) {
      throw new VlmAnalyzerError('UNEXPECTED_FIELD', `包含未授权的请求字段: ${key}`, 400);
    }
  }
}

function normalizePlatformTag(raw: unknown): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || raw === '') return null;
  if (typeof raw !== 'string') {
    throw new VlmAnalyzerError('INVALID_PLATFORM_TAG', '来源平台标签格式无效', 400);
  }
  const cleaned = raw.replace(/[\u0000-\u001f]+/g, ' ').trim();
  if (!cleaned) return null;
  if (cleaned.length > 24) {
    throw new VlmAnalyzerError('INVALID_PLATFORM_TAG', '来源平台标签不能超过 24 个字符', 400);
  }
  return cleaned;
}

function normalizePriceCny(raw: unknown): number | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || raw === '') return null;

  let num = Number.NaN;
  if (typeof raw === 'number') {
    num = raw;
  } else if (typeof raw === 'string') {
    num = Number(raw.trim());
  }

  if (!Number.isFinite(num) || num < 0 || num > 999999) {
    throw new VlmAnalyzerError('INVALID_PRICE', '参考价格需在 0 ~ 999999 元之间', 400);
  }
  return Math.round(num * 100) / 100;
}

function normalizeClientHintColor(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\u0000-\u001f]+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 24) : null;
}

function normalizeByokCredentials(
  rawKey: unknown,
  rawProvider: unknown,
): { byokApiKey: string | null; effectiveProvider: VlmProviderKind } {
  const configuredProvider = resolveConfiguredVlmProvider();

  if (rawKey === undefined || rawKey === null || rawKey === '') {
    if (rawProvider !== undefined && rawProvider !== null && rawProvider !== '') {
      throw new VlmAnalyzerError(
        'BYOK_KEY_REQUIRED_FOR_OVERRIDE',
        '切换自定义多模态通道时必须同时提供您自己的 BYOK API Key',
        400,
      );
    }
    return { byokApiKey: null, effectiveProvider: configuredProvider };
  }

  if (typeof rawKey !== 'string') {
    throw new VlmAnalyzerError('INVALID_BYOK_KEY', 'BYOK API Key 格式无效', 400);
  }
  const trimmedKey = rawKey.trim();
  if (!trimmedKey) {
    if (rawProvider !== undefined && rawProvider !== null && rawProvider !== '') {
      throw new VlmAnalyzerError(
        'BYOK_KEY_REQUIRED_FOR_OVERRIDE',
        '切换自定义多模态通道时必须同时提供有效的 BYOK API Key',
        400,
      );
    }
    return { byokApiKey: null, effectiveProvider: configuredProvider };
  }
  if (trimmedKey.length > 256 || /[\r\n\u0000]/.test(trimmedKey)) {
    throw new VlmAnalyzerError('INVALID_BYOK_KEY', 'BYOK API Key 长度或字符非法', 400);
  }

  let providerOverride: VlmProviderKind =
    configuredProvider === 'mock' ? 'zhipu' : configuredProvider;
  if (rawProvider !== undefined && rawProvider !== null && rawProvider !== '') {
    const normalizedOverride =
      typeof rawProvider === 'string' ? rawProvider.trim().toLowerCase() : '';
    if (normalizedOverride !== 'zhipu' && normalizedOverride !== 'dashscope') {
      throw new VlmAnalyzerError(
        'INVALID_BYOK_PROVIDER',
        'BYOK 多模态通道仅支持 zhipu（智谱）或 dashscope（阿里云百炼）',
        400,
      );
    }
    providerOverride = normalizedOverride;
  }

  return {
    byokApiKey: trimmedKey,
    effectiveProvider: providerOverride,
  };
}

function buildDay3PreliminaryFitReport(specs: ParsedGarmentSpecs): PreliminaryFitReport {
  const isSimulated =
    specs.analyzerMeta.provider === 'mock' || specs.sizeChartSource === 'mock_from_chart';

  let headline = '已从商品图提取款式、版型与材质特征（本次未上传尺码表）';
  if (specs.sizeChartSource === 'ocr_from_chart') {
    headline = `已通过 OCR 提取 ${specs.sizeChart.length} 档真实平铺尺码与面料参数（尺码精准测算将在体检引擎中联动）`;
  } else if (specs.sizeChartSource === 'mock_from_chart') {
    headline = `【模拟数据】已加载 ${specs.sizeChart.length} 档 Mock 模拟尺码模板（非真实 OCR 提取，尺码结果仅供演示）`;
  } else if (specs.sizeChartSource === 'chart_uploaded_unrecognized') {
    headline = '已上传尺码/面料图，但未识别出有效尺码行，当前仅提取款式视觉特征（可更换清晰尺码表重试）';
  } else if (isSimulated) {
    headline = '【模拟数据】已生成单图款式模拟特征（当前为 Mock 演示引擎，本次已跳过尺码表）';
  }

  return {
    schemaVersion: 1,
    stage: 'day3_specs_ready',
    recommendedSize: null,
    summaryHeadline: headline,
    roastWarnings: specs.riskHintsFromVisual,
    sizeChartReady:
      (specs.sizeChartSource === 'ocr_from_chart' ||
        specs.sizeChartSource === 'mock_from_chart') &&
      specs.sizeChart.length > 0,
    ...(isSimulated ? { isSimulatedData: true } : {}),
    dimensionChecks: [],
    proportionNote: null,
    wardrobeMatchSuggestions: [],
    styleMemoryHits: [],
  };
}

function parseFitStyleMemory(rawJson: string | null | undefined): FitStyleMemory {
  if (!rawJson) return { liked: [], avoid: [] };
  try {
    const parsed = JSON.parse(rawJson) as {
      liked?: unknown;
      avoid?: unknown;
      priorityRanking?: unknown;
      dimensionPreferences?: unknown;
    };
    const liked = Array.isArray(parsed.liked)
      ? parsed.liked.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
    const avoid = Array.isArray(parsed.avoid)
      ? parsed.avoid.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
    const priorityRanking =
      isValidPriorityRanking(parsed.priorityRanking) ||
      isValidLegacyFiveRanking(parsed.priorityRanking)
        ? normalizeLegacyPriorityRanking(parsed.priorityRanking).ranking
        : undefined;
    const dimensionPreferences = sanitizeDimensionPreferences(parsed.dimensionPreferences);
    return {
      liked,
      avoid,
      ...(priorityRanking ? { priorityRanking } : {}),
      ...(dimensionPreferences ? { dimensionPreferences } : {}),
    };
  } catch {
    return { liked: [], avoid: [] };
  }
}

const VALID_WARDROBE_CATEGORY_SET = new Set<string>(WARDROBE_CATEGORIES);

export function buildFitContextFromDbRows(
  profileRow: BodyProfile | null,
  wardrobeRows: WardrobeItem[],
): {
  bodyProfile: FitBodyProfileInput | null;
  wardrobeItems: FitWardrobeItemInput[];
} {
  const bodyProfile: FitBodyProfileInput | null = profileRow
    ? {
        heightCm: profileRow.heightCm,
        weightKg: profileRow.weightKg,
        chestCm: profileRow.chestCm,
        waistCm: profileRow.waistCm,
        hipCm: profileRow.hipCm,
        shoulderCm: profileRow.shoulderCm,
        bodyShape: profileRow.bodyShape,
        skinTone: profileRow.skinTone,
        styleMemory: parseFitStyleMemory(profileRow.styleMemoryJson),
      }
    : null;

  const wardrobeItems: FitWardrobeItemInput[] = wardrobeRows.map(item => ({
    id: item.id,
    name: item.name,
    category: (VALID_WARDROBE_CATEGORY_SET.has(item.category)
      ? item.category
      : 'top') as WardrobeCategory,
    color: item.color,
    fitStyle: item.fitStyle,
    season: item.season,
    summaryText: item.summaryText,
  }));

  return { bodyProfile, wardrobeItems };
}

async function loadUserFitContext(
  db: PrismaClient,
  userId: string,
): Promise<{
  bodyProfile: FitBodyProfileInput | null;
  wardrobeItems: FitWardrobeItemInput[];
}> {
  const [profileRow, wardrobeRows] = await Promise.all([
    db.bodyProfile.findUnique({ where: { userId } }),
    db.wardrobeItem.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }),
  ]);
  return buildFitContextFromDbRows(profileRow, wardrobeRows);
}

function safeParseStoredSpecs(rawJson: string): ParsedGarmentSpecs | null {
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    const meta = (obj.analyzerMeta ?? {}) as Record<string, unknown>;
    const provider: VlmProviderKind =
      meta.provider === 'zhipu' || meta.provider === 'dashscope' ? meta.provider : 'mock';
    const model = typeof meta.model === 'string' && meta.model ? meta.model : 'unknown';
    // Preserve exact stored parserVersion (default 1 for legacy Day 3 rows) so rule upgrades invalidate stale cache cleanly.
    const storedParserVersion =
      typeof meta.parserVersion === 'number' && Number.isFinite(meta.parserVersion)
        ? meta.parserVersion
        : 1;
    const hasSizeChartImage = Boolean(obj.hasSizeChartImage);
    const usedByok = meta.usedByok === true;

    const sanitized = sanitizeParsedGarmentSpecs(obj, {
      hasSizeChartImage,
      provider,
      model,
      parserVersion: storedParserVersion,
      allowHalfMeasurementInference: false,
      usedByok,
    });
    if (typeof meta.analyzedAt === 'string' && meta.analyzedAt) {
      sanitized.analyzerMeta.analyzedAt = meta.analyzedAt;
    }
    return sanitized;
  } catch {
    return null;
  }
}

function safeParseStoredFitReport(
  rawJson: string,
  fallbackSpecs: ParsedGarmentSpecs,
): PreliminaryFitReport {
  try {
    const parsed = JSON.parse(rawJson) as Partial<PreliminaryFitReport>;
    if (parsed && typeof parsed === 'object' && typeof parsed.summaryHeadline === 'string') {
      const isSimulated =
        parsed.isSimulatedData === true ||
        fallbackSpecs.analyzerMeta.provider === 'mock' ||
        fallbackSpecs.sizeChartSource === 'mock_from_chart';
      return {
        schemaVersion: 1,
        stage: parsed.stage === 'day4_evaluated' ? 'day4_evaluated' : 'day3_specs_ready',
        recommendedSize:
          typeof parsed.recommendedSize === 'string' ? parsed.recommendedSize : null,
        summaryHeadline: parsed.summaryHeadline,
        roastWarnings: Array.isArray(parsed.roastWarnings)
          ? parsed.roastWarnings.filter((x): x is string => typeof x === 'string').slice(0, 8)
          : fallbackSpecs.riskHintsFromVisual,
        sizeChartReady: Boolean(parsed.sizeChartReady),
        ...(isSimulated ? { isSimulatedData: true } : {}),
        ...(parsed.estimatedMeasurements === true ? { estimatedMeasurements: true } : {}),
        dimensionChecks: Array.isArray(parsed.dimensionChecks)
          ? parsed.dimensionChecks.filter(
              (c): c is FitDimensionCheck =>
                Boolean(c) &&
                typeof c === 'object' &&
                typeof (c as FitDimensionCheck).dimension === 'string' &&
                typeof (c as FitDimensionCheck).label === 'string' &&
                typeof (c as FitDimensionCheck).easeCm === 'number',
            )
          : [],
        proportionNote:
          typeof parsed.proportionNote === 'string' ? parsed.proportionNote : null,
        wardrobeMatchSuggestions: Array.isArray(parsed.wardrobeMatchSuggestions)
          ? parsed.wardrobeMatchSuggestions
              .filter((x): x is string => typeof x === 'string')
              .slice(0, 5)
          : [],
        styleMemoryHits: Array.isArray(parsed.styleMemoryHits)
          ? parsed.styleMemoryHits.filter((x): x is string => typeof x === 'string').slice(0, 6)
          : [],
        ...(parsed.scoreBreakdown &&
        typeof parsed.scoreBreakdown === 'object' &&
        Array.isArray((parsed.scoreBreakdown as ScoreBreakdown).items)
          ? { scoreBreakdown: parsed.scoreBreakdown as ScoreBreakdown }
          : {}),
        ...(typeof parsed.directorVerdict === 'string' && parsed.directorVerdict
          ? { directorVerdict: parsed.directorVerdict }
          : {}),
        ...(typeof parsed.upgradeTip === 'string' && parsed.upgradeTip
          ? { upgradeTip: parsed.upgradeTip }
          : {}),
        ...(sanitizeOutfitHarmony(parsed.outfitHarmony)
          ? { outfitHarmony: sanitizeOutfitHarmony(parsed.outfitHarmony) }
          : {}),
        ...(parsed.directorDegraded === true ? { directorDegraded: true } : {}),
      };
    }
  } catch {
    // Fall back to deterministic summary from specs.
  }
  return buildDay3PreliminaryFitReport(fallbackSpecs);
}

export function serializeGarmentAnalysis(row: GarmentAnalysis): SerializedGarmentAnalysis {
  const specs =
    safeParseStoredSpecs(row.parsedSpecsJson) ??
    sanitizeParsedGarmentSpecs(
      { garmentName: row.title ?? '未命名单品', category: row.category },
      {
        hasSizeChartImage: false,
        provider: 'mock',
        model: 'fallback',
        allowHalfMeasurementInference: false,
      },
    );

  const fitReport = safeParseStoredFitReport(row.fitReportJson, specs);

  return {
    id: row.id,
    userId: row.userId,
    imageSha256: row.imageSha256,
    title: row.title ?? specs.garmentName,
    platformTag: row.platformTag,
    priceCny: row.priceCny,
    category: specs.category,
    parsedSpecs: specs,
    fitReport,
    wardrobeScore: row.wardrobeScore,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Errors where the upstream gateway explicitly rejected the request BEFORE running model inference
 * (or the TCP connection failed prior to receiving an HTTP response). Safe to refund reserved daily quota.
 *
 * NOTE: Timeouts (`UPSTREAM_TIMEOUT`, `UPSTREAM_BODY_TIMEOUT`), upstream 5xx (`UPSTREAM_HTTP_ERROR`),
 * and post-200 parse/empty-spec errors (`UPSTREAM_PARSE_ERROR`, `UPSTREAM_EMPTY_SPECS`, etc.) have
 * UNKNOWN or CONFIRMED upstream inference billing, so their daily cap slot MUST be conservatively retained
 * and tracked separately under `vlm:uncertain:YYYY-MM-DD` to guarantee outbound spend never exceeds `DAILY_LIVE_VLM_CAP`.
 */
const CLEARLY_UNBILLED_ERROR_CODES = new Set([
  'MISSING_VLM_API_KEY',
  'UPSTREAM_AUTH_FAILED',
  'UPSTREAM_RATE_LIMITED',
  'UPSTREAM_NETWORK_ERROR',
]);

export interface DailyLiveVlmUsageSnapshot {
  dayKey: string;
  dailyCap: number;
  reservedTotal: number;
  confirmedCount: number;
  uncertainCount: number;
}

export async function getDailyLiveVlmUsageSnapshot(
  db: PrismaClient = getPrismaClient(),
  nowMs = Date.now(),
): Promise<DailyLiveVlmUsageSnapshot> {
  const dayKey = formatShanghaiDayKey(nowMs);
  const dailyKey = `vlm:daily:${dayKey}`;
  const confirmedKey = `vlm:confirmed:${dayKey}`;
  const uncertainKey = `vlm:uncertain:${dayKey}`;

  const rows = await db.liveUsageCounter.findMany({
    where: {
      scopeKey: { in: [dailyKey, confirmedKey, uncertainKey] },
    },
  });
  const byKey = new Map(rows.map(r => [r.scopeKey, r.usedCount]));

  return {
    dayKey,
    dailyCap: getDailyLiveVlmCap(),
    reservedTotal: byKey.get(dailyKey) ?? 0,
    confirmedCount: byKey.get(confirmedKey) ?? 0,
    uncertainCount: byKey.get(uncertainKey) ?? 0,
  };
}

async function incrementDiagnosticCounter(
  db: PrismaClient,
  scopeKey: string,
  nowDate: Date,
): Promise<void> {
  await db.$executeRaw`
    INSERT INTO "LiveUsageCounter" ("scopeKey", "usedCount", "updatedAt")
    VALUES (${scopeKey}, 1, ${nowDate})
    ON CONFLICT("scopeKey") DO UPDATE
    SET "usedCount" = "LiveUsageCounter"."usedCount" + 1, "updatedAt" = ${nowDate}
  `.catch(() => {});
}

async function tryAcquireAtomicCounterSlot(
  db: PrismaClient,
  scopeKey: string,
  limit: number,
  nowDate: Date,
): Promise<boolean> {
  if (limit <= 0) return false;
  await db.$executeRaw`
    INSERT INTO "LiveUsageCounter" ("scopeKey", "usedCount", "updatedAt")
    VALUES (${scopeKey}, 0, ${nowDate})
    ON CONFLICT("scopeKey") DO NOTHING
  `;
  const affected = await db.$executeRaw`
    UPDATE "LiveUsageCounter"
    SET "usedCount" = "usedCount" + 1, "updatedAt" = ${nowDate}
    WHERE "scopeKey" = ${scopeKey} AND "usedCount" < ${limit}
  `;
  return Number(affected) > 0;
}

async function releaseAtomicCounterSlot(
  db: PrismaClient,
  scopeKey: string,
  nowDate: Date,
): Promise<void> {
  await db.$executeRaw`
    UPDATE "LiveUsageCounter"
    SET "usedCount" = CASE WHEN "usedCount" > 0 THEN "usedCount" - 1 ELSE 0 END,
        "updatedAt" = ${nowDate}
    WHERE "scopeKey" = ${scopeKey}
  `.catch(() => {});
}

async function tryAcquireSlidingCooldownLock(
  db: PrismaClient,
  cooldownKey: string,
  nowMs: number,
  cooldownMs: number,
): Promise<boolean> {
  const nowDate = new Date(nowMs);
  const thresholdDate = new Date(nowMs - cooldownMs);
  const epochZero = new Date(0);
  await db.$executeRaw`
    INSERT INTO "LiveUsageCounter" ("scopeKey", "usedCount", "updatedAt")
    VALUES (${cooldownKey}, 0, ${epochZero})
    ON CONFLICT("scopeKey") DO NOTHING
  `;
  const affected = await db.$executeRaw`
    UPDATE "LiveUsageCounter"
    SET "usedCount" = "usedCount" + 1, "updatedAt" = ${nowDate}
    WHERE "scopeKey" = ${cooldownKey} AND "updatedAt" <= ${thresholdDate}
  `;
  return Number(affected) > 0;
}

async function releaseSlidingCooldownLock(db: PrismaClient, cooldownKey: string): Promise<void> {
  const epochZero = new Date(0);
  await db.$executeRaw`
    UPDATE "LiveUsageCounter"
    SET "updatedAt" = ${epochZero}
    WHERE "scopeKey" = ${cooldownKey}
  `.catch(() => {});
}

interface LiveVlmReservation {
  rollbackAllUnbilled: () => Promise<void>;
  markBillingUncertainAndKeepDailySlot: () => Promise<void>;
  markConfirmedSuccess: () => Promise<void>;
}

/**
 * Atomically reserves server-funded live VLM quota BEFORE firing any upstream HTTP request:
 * 1. Stored in an independent `LiveUsageCounter` table (no `userId` foreign-key cascade and only one-way hashed user scopes),
 *    so `DELETE /api/analyze` or account recreation can NEVER reset consumed daily/per-minute quotas.
 * 2. Uses single-statement conditional SQL `UPDATE ... WHERE usedCount < limit`, eliminating concurrent TOCTOU bursts.
 */
async function reserveServerFundedLiveVlmQuota(
  db: PrismaClient,
  userId: string,
  compositeSha256: string,
  provider: VlmProviderKind,
): Promise<LiveVlmReservation> {
  // Fail fast before reserving quota if the server env lacks the provider's API key.
  assertVlmApiKeyPresent(provider, null);

  const dailyCap = getDailyLiveVlmCap();
  if (dailyCap <= 0) {
    throw new VlmAnalyzerError(
      'LIVE_VLM_DAILY_CAP_REACHED',
      '服务端内置实模识衣今日公共额度已达上限，请前往「个人 API 密钥管理」（/keys）填入个人密钥继续使用',
      429,
    );
  }

  const nowMs = Date.now();
  const nowDate = new Date(nowMs);
  const userHash = sha256Hex(`vlm-quota-user:${userId}`).slice(0, 20);

  const cooldownKey = `vlm:cooldown:${userHash}:${compositeSha256.slice(0, 24)}`;
  const minuteBucket = Math.floor(nowMs / PER_USER_LIVE_VLM_WINDOW_MS);
  const userRateKey = `vlm:rate:${userHash}:${minuteBucket}`;
  const dayKey = formatShanghaiDayKey(nowMs);
  const dailyKey = `vlm:daily:${dayKey}`;
  const confirmedKey = `vlm:confirmed:${dayKey}`;
  const uncertainKey = `vlm:uncertain:${dayKey}`;

  const acquiredCooldown = await tryAcquireSlidingCooldownLock(
    db,
    cooldownKey,
    nowMs,
    FORCE_REFRESH_LIVE_COOLDOWN_MS,
  );
  if (!acquiredCooldown) {
    throw new VlmAnalyzerError(
      'LIVE_VLM_REFRESH_COOLDOWN',
      '同一商品截图 30 秒内已完成实模解析，请稍后再强制刷新，或使用个人 BYOK 密钥',
      429,
    );
  }

  const acquiredRate = await tryAcquireAtomicCounterSlot(
    db,
    userRateKey,
    PER_USER_LIVE_VLM_MAX_PER_MIN,
    nowDate,
  );
  if (!acquiredRate) {
    await releaseSlidingCooldownLock(db, cooldownKey);
    throw new VlmAnalyzerError(
      'LIVE_VLM_RATE_LIMITED',
      '实模识衣请求过于频繁，请稍等片刻后再试',
      429,
    );
  }

  const acquiredDaily = await tryAcquireAtomicCounterSlot(db, dailyKey, dailyCap, nowDate);
  if (!acquiredDaily) {
    await releaseAtomicCounterSlot(db, userRateKey, nowDate);
    await releaseSlidingCooldownLock(db, cooldownKey);
    throw new VlmAnalyzerError(
      'LIVE_VLM_DAILY_CAP_REACHED',
      `全站今日免费实模识衣调用已达保护上限（${dailyCap} 次），请前往「个人 API 密钥管理」（/keys）填入个人 API Key 继续使用`,
      429,
    );
  }

  // Opportunistically prune transient rate/cooldown keys older than 48 hours without touching daily/diagnostic keys.
  const staleCutoffDate = new Date(nowMs - 48 * 3600 * 1000);
  void db.$executeRaw`
    DELETE FROM "LiveUsageCounter"
    WHERE "updatedAt" < ${staleCutoffDate}
      AND "scopeKey" NOT LIKE 'vlm:daily:%'
      AND "scopeKey" NOT LIKE 'vlm:confirmed:%'
      AND "scopeKey" NOT LIKE 'vlm:uncertain:%'
  `.catch(() => {});

  return {
    rollbackAllUnbilled: async () => {
      const rollbackDate = new Date();
      await releaseAtomicCounterSlot(db, dailyKey, rollbackDate);
      await releaseAtomicCounterSlot(db, userRateKey, rollbackDate);
      await releaseSlidingCooldownLock(db, cooldownKey);
    },
    markBillingUncertainAndKeepDailySlot: async () => {
      const stampDate = new Date();
      // Conservatively retain `dailyKey` reservation so total potentially-billed calls never exceed `DAILY_LIVE_VLM_CAP`,
      // record in `vlm:uncertain:YYYY-MM-DD`, and release only the per-image 30s cooldown lock so user can retry if cap remains.
      await incrementDiagnosticCounter(db, uncertainKey, stampDate);
      await releaseSlidingCooldownLock(db, cooldownKey);
    },
    markConfirmedSuccess: async () => {
      const stampDate = new Date();
      await incrementDiagnosticCounter(db, confirmedKey, stampDate);
    },
  };
}

export async function analyzeGarmentForUser(
  userId: string,
  payload: Record<string, unknown>,
  options: AnalyzeGarmentOptions = {},
): Promise<AnalyzeGarmentResult> {
  if (!userId || typeof userId !== 'string') {
    throw new VlmAnalyzerError('UNAUTHORIZED', '请先登录个人账号', 401);
  }

  assertAllowedAnalyzeKeys(payload);

  const garmentImage = parseAndValidateImageDataUrl(payload.garmentImageDataUrl, '衣服款式截图');

  const rawChartUrls: unknown[] = [];
  if (payload.sizeChartImageDataUrls !== undefined && payload.sizeChartImageDataUrls !== null) {
    if (!Array.isArray(payload.sizeChartImageDataUrls)) {
      throw new VlmAnalyzerError(
        'INVALID_SIZE_CHART_LIST',
        '尺码表/面料截图列表格式无效，请重新选择图片',
        400,
      );
    }
    for (const item of payload.sizeChartImageDataUrls) {
      if (item === null || item === '') continue;
      rawChartUrls.push(item);
    }
  } else if (
    payload.sizeChartImageDataUrl !== undefined &&
    payload.sizeChartImageDataUrl !== null &&
    payload.sizeChartImageDataUrl !== ''
  ) {
    rawChartUrls.push(payload.sizeChartImageDataUrl);
  }

  if (rawChartUrls.length > MAX_SIZE_CHART_IMAGES) {
    throw new VlmAnalyzerError(
      'TOO_MANY_SIZE_CHART_IMAGES',
      `尺码表/面料截图最多支持同时上传 ${MAX_SIZE_CHART_IMAGES} 张，请精简后再试`,
      400,
    );
  }

  const sizeChartImages = rawChartUrls.map((url, idx) =>
    parseAndValidateImageDataUrl(
      url,
      rawChartUrls.length === 1 ? '尺码表/面料截图' : `第 ${idx + 1} 张尺码表/面料截图`,
    ),
  );

  // Optional extra outfit slot images (up to 3; combined with primary garment <= 4 total).
  const rawOutfitUrls: unknown[] = [];
  if (payload.outfitImageDataUrls !== undefined && payload.outfitImageDataUrls !== null) {
    if (!Array.isArray(payload.outfitImageDataUrls)) {
      throw new VlmAnalyzerError(
        'INVALID_OUTFIT_IMAGE_LIST',
        '整套搭配截图列表格式无效，请重新选择槽位单品',
        400,
      );
    }
    for (const item of payload.outfitImageDataUrls) {
      if (item === null || item === '') continue;
      rawOutfitUrls.push(item);
    }
  }
  if (rawOutfitUrls.length > MAX_OUTFIT_EXTRA_IMAGES) {
    throw new VlmAnalyzerError(
      'TOO_MANY_OUTFIT_IMAGES',
      `整套点评最多支持主单品 + ${MAX_OUTFIT_EXTRA_IMAGES} 件搭配单品（合计 4 张图）`,
      400,
    );
  }
  const outfitImages = rawOutfitUrls.map((url, idx) =>
    parseAndValidateImageDataUrl(url, `第 ${idx + 2} 件搭配单品图`),
  );

  const platformTag = normalizePlatformTag(payload.platformTag);
  const priceCny = normalizePriceCny(payload.priceCny);
  const clientHintColor = normalizeClientHintColor(payload.clientHintColor);
  const forceRefresh = payload.forceRefresh === true;
  const { byokApiKey, effectiveProvider } = normalizeByokCredentials(
    payload.byokApiKey,
    payload.byokProvider,
  );

  // Keep single-garment SHA-256 100% backward compatible; mix sorted extra outfit hashes for sets.
  const baseCompositeSha256 = computeCompositeAnalysisSha256(
    garmentImage.sha256,
    sizeChartImages.map(img => img.sha256),
  );
  const compositeSha256 =
    outfitImages.length > 0
      ? sha256Hex(
          `${baseCompositeSha256}:outfit:${outfitImages
            .map(img => img.sha256)
            .sort()
            .join(':')}`,
        )
      : baseCompositeSha256;

  const db = options.db ?? getPrismaClient();

  const existing = await db.garmentAnalysis.findUnique({
    where: {
      userId_imageSha256: {
        userId,
        imageSha256: compositeSha256,
      },
    },
  });

  const cachedSpecs = existing ? safeParseStoredSpecs(existing.parsedSpecsJson) : null;
  const expectedModel = resolveConfiguredVlmModel(effectiveProvider);

  if (existing && existing.userId === userId && !forceRefresh) {
    const cacheContextMatches =
      cachedSpecs !== null &&
      cachedSpecs.analyzerMeta.provider === effectiveProvider &&
      cachedSpecs.analyzerMeta.model === expectedModel &&
      cachedSpecs.analyzerMeta.parserVersion === VLM_SPECS_PARSER_VERSION;

    if (cachedSpecs && cacheContextMatches) {
      // Always re-evaluate deterministic fit report against the user's latest BodyProfile & WardrobeItems (0ms CPU, 0 upstream AI calls).
      const fitCtx = await loadUserFitContext(db, userId);
      const effectivePrice = priceCny !== undefined ? priceCny : existing.priceCny;
      const priceChanged = effectivePrice !== existing.priceCny;
      const { fitReport: evaluatedReport, wardrobeScore: freshWardrobeScore } = evaluateGarmentFit(
        cachedSpecs,
        fitCtx.bodyProfile,
        fitCtx.wardrobeItems,
        { priceCny: effectivePrice, forceHeuristicValue: priceChanged },
      );
      const prevReport = safeParseStoredFitReport(existing.fitReportJson, cachedSpecs);
      const freshFitReport = {
        ...evaluatedReport,
        ...(prevReport.directorVerdict ? { directorVerdict: prevReport.directorVerdict } : {}),
        ...(prevReport.upgradeTip ? { upgradeTip: prevReport.upgradeTip } : {}),
        ...(prevReport.outfitHarmony ? { outfitHarmony: prevReport.outfitHarmony } : {}),
        ...(prevReport.directorDegraded ? { directorDegraded: true } : {}),
      };
      const freshFitReportJson = JSON.stringify(freshFitReport);

      const updatePatch: {
        platformTag?: string | null;
        priceCny?: number | null;
        fitReportJson?: string;
        wardrobeScore?: number;
      } = {};
      if (platformTag !== undefined && platformTag !== existing.platformTag) {
        updatePatch.platformTag = platformTag;
      }
      if (priceCny !== undefined && priceCny !== existing.priceCny) {
        updatePatch.priceCny = priceCny;
      }
      if (
        freshFitReportJson !== existing.fitReportJson ||
        freshWardrobeScore !== existing.wardrobeScore
      ) {
        updatePatch.fitReportJson = freshFitReportJson;
        updatePatch.wardrobeScore = freshWardrobeScore;
      }

      if (Object.keys(updatePatch).length > 0) {
        const updatedRow = await db.garmentAnalysis.update({
          where: {
            userId_imageSha256: {
              userId,
              imageSha256: compositeSha256,
            },
          },
          data: updatePatch,
        });
        invalidateUserDataCache(userId);
        return {
          analysis: serializeGarmentAnalysis(updatedRow),
          cacheHit: true,
        };
      }

      return {
        analysis: serializeGarmentAnalysis(existing),
        cacheHit: true,
      };
    }
  }

  let reservation: LiveVlmReservation | null = null;
  if (effectiveProvider !== 'mock' && !byokApiKey) {
    reservation = await reserveServerFundedLiveVlmQuota(
      db,
      userId,
      compositeSha256,
      effectiveProvider,
    );
  }

  const fitCtx = await loadUserFitContext(db, userId);
  const resolvedPrice = priceCny !== undefined ? priceCny : (existing?.priceCny ?? null);
  const scoringContext = {
    priceCny: resolvedPrice,
    heightCm: fitCtx.bodyProfile?.heightCm ?? null,
    weightKg: fitCtx.bodyProfile?.weightKg ?? null,
    bodyShape: fitCtx.bodyProfile?.bodyShape ?? null,
    skinTone: fitCtx.bodyProfile?.skinTone ?? null,
    wardrobeSummary: fitCtx.wardrobeItems.map(item => `${item.color}${item.name}`),
    dimensionPreferences: fitCtx.bodyProfile?.styleMemory?.dimensionPreferences ?? null,
  };

  // Stage 1: Objective extraction & OCR (temperature: 0.1).
  let parsedSpecs: ParsedGarmentSpecs;
  try {
    parsedSpecs = await analyzeGarmentWithVlm({
      garmentImage,
      sizeChartImage: sizeChartImages[0] ?? null,
      sizeChartImages,
      clientHintColor,
      scoringContext,
      provider: effectiveProvider,
      byokApiKey,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
    });
    if (reservation) {
      // Both stages share 1 single DAILY_LIVE_VLM_CAP slot. Once Stage 1 succeeds, keep it consumed.
      await reservation.markConfirmedSuccess();
    }
  } catch (err) {
    if (reservation) {
      if (err instanceof VlmAnalyzerError && CLEARLY_UNBILLED_ERROR_CODES.has(err.code)) {
        await reservation.rollbackAllUnbilled();
      } else {
        await reservation.markBillingUncertainAndKeepDailySlot();
      }
    }
    throw err;
  }

  // Stage 2: Fashion Director scoring & critique (temperature: 0.65).
  // Failure degrades gracefully to Stage 1 specs + deterministic size + heuristic 6-dim scores.
  let directorVerdict: string | null = null;
  let upgradeTip: string | null = null;
  let outfitHarmony: OutfitHarmonyReport | null = null;
  let directorDegraded = false;
  try {
    const directorResult = await evaluateWithFashionDirector({
      garmentImage,
      outfitImages,
      specs: parsedSpecs,
      scoringContext,
      provider: effectiveProvider,
      byokApiKey,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.directorTimeoutMs ?? 20_000,
    });
    if (directorResult.dimensionScores) {
      parsedSpecs = {
        ...parsedSpecs,
        dimensionScores: directorResult.dimensionScores,
      };
    }
    directorVerdict = directorResult.directorVerdict;
    upgradeTip = directorResult.upgradeTip;
    outfitHarmony = directorResult.outfitHarmony;
  } catch {
    directorDegraded = true;
  }

  const { fitReport: baseFitReport, wardrobeScore } = evaluateGarmentFit(
    parsedSpecs,
    fitCtx.bodyProfile,
    fitCtx.wardrobeItems,
    { priceCny: resolvedPrice },
  );
  const fitReport = {
    ...baseFitReport,
    ...(directorVerdict ? { directorVerdict } : {}),
    ...(upgradeTip ? { upgradeTip } : {}),
    ...(outfitHarmony ? { outfitHarmony } : {}),
    ...(directorDegraded ? { directorDegraded: true } : {}),
  };

  let saved: GarmentAnalysis;
  try {
    saved = await db.garmentAnalysis.upsert({
      where: {
        userId_imageSha256: {
          userId,
          imageSha256: compositeSha256,
        },
      },
      create: {
        userId,
        imageSha256: compositeSha256,
        title: parsedSpecs.garmentName,
        platformTag: platformTag ?? null,
        priceCny: priceCny ?? null,
        category: parsedSpecs.category,
        parsedSpecsJson: JSON.stringify(parsedSpecs),
        fitReportJson: JSON.stringify(fitReport),
        wardrobeScore,
      },
      update: {
        title: parsedSpecs.garmentName,
        ...(platformTag !== undefined ? { platformTag } : {}),
        ...(priceCny !== undefined ? { priceCny } : {}),
        category: parsedSpecs.category,
        parsedSpecsJson: JSON.stringify(parsedSpecs),
        fitReportJson: JSON.stringify(fitReport),
        wardrobeScore,
        createdAt: new Date(),
      },
    });
  } catch (err) {
    if ((err as { code?: string })?.code === 'P2002') {
      saved = await db.garmentAnalysis.update({
        where: {
          userId_imageSha256: {
            userId,
            imageSha256: compositeSha256,
          },
        },
        data: {
          title: parsedSpecs.garmentName,
          ...(platformTag !== undefined ? { platformTag } : {}),
          ...(priceCny !== undefined ? { priceCny } : {}),
          category: parsedSpecs.category,
          parsedSpecsJson: JSON.stringify(parsedSpecs),
          fitReportJson: JSON.stringify(fitReport),
          wardrobeScore,
          createdAt: new Date(),
        },
      });
    } else {
      throw err;
    }
  }

  invalidateUserDataCache(userId);
  return {
    analysis: serializeGarmentAnalysis(saved),
    cacheHit: false,
  };
}

export function evaluateAndSerializeGarmentAnalyses(
  rows: GarmentAnalysis[],
  fitCtx: {
    bodyProfile: FitBodyProfileInput | null;
    wardrobeItems: FitWardrobeItemInput[];
  },
): SerializedGarmentAnalysis[] {
  return rows.map(row => {
    const serialized = serializeGarmentAnalysis(row);
    const { fitReport: evaluatedReport, wardrobeScore } = evaluateGarmentFit(
      serialized.parsedSpecs,
      fitCtx.bodyProfile,
      fitCtx.wardrobeItems,
      { priceCny: row.priceCny },
    );
    const prevReport = serialized.fitReport;
    const fitReport = {
      ...evaluatedReport,
      ...(prevReport.directorVerdict ? { directorVerdict: prevReport.directorVerdict } : {}),
      ...(prevReport.upgradeTip ? { upgradeTip: prevReport.upgradeTip } : {}),
      ...(prevReport.outfitHarmony ? { outfitHarmony: prevReport.outfitHarmony } : {}),
      ...(prevReport.directorDegraded ? { directorDegraded: true } : {}),
    };
    return {
      ...serialized,
      fitReport,
      wardrobeScore,
    };
  });
}

export async function listUserGarmentAnalyses(
  userId: string,
  limit = 16,
  db: PrismaClient = getPrismaClient(),
): Promise<SerializedGarmentAnalysis[]> {
  const safeLimit = Math.max(1, Math.min(50, Math.trunc(limit)));
  const [rows, fitCtx] = await Promise.all([
    db.garmentAnalysis.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: safeLimit,
    }),
    loadUserFitContext(db, userId),
  ]);
  return evaluateAndSerializeGarmentAnalyses(rows, fitCtx);
}

export async function deleteUserGarmentAnalysis(
  userId: string,
  analysisId: string,
  db: PrismaClient = getPrismaClient(),
): Promise<void> {
  const trimmedId = analysisId.trim();
  if (!trimmedId || trimmedId.length > 64) {
    throw new VlmAnalyzerError('INVALID_ANALYSIS_ID', '识衣记录 ID 无效', 400);
  }
  const result = await db.garmentAnalysis.deleteMany({
    where: {
      id: trimmedId,
      userId,
    },
  });
  if (result.count === 0) {
    throw new VlmAnalyzerError('ANALYSIS_NOT_FOUND', '未找到对应的识衣记录或无权操作', 404);
  }
  invalidateUserDataCache(userId);
}
