import type { GarmentAnalysis, PrismaClient } from '@prisma/client';
import { getPrismaClient } from './db';
import type { WardrobeCategory } from './profile-shared';
import {
  type ParsedGarmentSpecs,
  VlmAnalyzerError,
  analyzeGarmentWithVlm,
  assertVlmApiKeyPresent,
  computeCompositeAnalysisSha256,
  parseAndValidateImageDataUrl,
  resolveConfiguredVlmProvider,
  sanitizeParsedGarmentSpecs,
  sha256Hex,
} from './providers/vlm-analyzer';
import { type VlmProviderKind, getDailyLiveVlmCap } from './quota';

export { PLATFORM_TAG_OPTIONS } from './analyze-shared';

export interface PreliminaryFitReport {
  schemaVersion: 1;
  stage: 'day3_specs_ready' | 'day4_evaluated';
  recommendedSize: string | null;
  summaryHeadline: string;
  roastWarnings: string[];
  sizeChartReady: boolean;
}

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
}

const ALLOWED_ANALYZE_KEYS = new Set([
  'garmentImageDataUrl',
  'sizeChartImageDataUrl',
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
    if (rawProvider !== 'zhipu' && rawProvider !== 'dashscope') {
      throw new VlmAnalyzerError(
        'INVALID_BYOK_PROVIDER',
        'BYOK 多模态通道仅支持 zhipu（智谱）或 dashscope（阿里云百炼）',
        400,
      );
    }
    providerOverride = rawProvider;
  }

  return {
    byokApiKey: trimmedKey,
    effectiveProvider: providerOverride,
  };
}

function buildDay3PreliminaryFitReport(specs: ParsedGarmentSpecs): PreliminaryFitReport {
  const headline = specs.hasSizeChartImage
    ? `已提取 ${specs.sizeChart.length} 档平铺尺码与面料参数（尺码精准测算将在体检引擎中联动）`
    : '已从商品图提取款式、版型与材质特征（本次已跳过尺码表）';

  return {
    schemaVersion: 1,
    stage: 'day3_specs_ready',
    recommendedSize: null,
    summaryHeadline: headline,
    roastWarnings: specs.riskHintsFromVisual,
    sizeChartReady: specs.hasSizeChartImage && specs.sizeChart.length > 0,
  };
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
    const hasSizeChartImage = Boolean(obj.hasSizeChartImage);
    const usedByok = meta.usedByok === true;

    const sanitized = sanitizeParsedGarmentSpecs(obj, {
      hasSizeChartImage,
      provider,
      model,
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

const EPOCH_ZERO_ISO = '1970-01-01T00:00:00.000Z';
const RETRIABLE_UNBILLED_CODES = new Set([
  'MISSING_VLM_API_KEY',
  'UPSTREAM_AUTH_FAILED',
  'UPSTREAM_RATE_LIMITED',
  'UPSTREAM_HTTP_ERROR',
  'UPSTREAM_NETWORK_ERROR',
  'UPSTREAM_TIMEOUT',
]);

function formatLocalDayKey(nowMs: number): string {
  const d = new Date(nowMs);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

async function tryAcquireAtomicCounterSlot(
  db: PrismaClient,
  scopeKey: string,
  limit: number,
  nowIso: string,
): Promise<boolean> {
  if (limit <= 0) return false;
  await db.$executeRaw`
    INSERT INTO "LiveUsageCounter" ("scopeKey", "usedCount", "updatedAt")
    VALUES (${scopeKey}, 0, ${nowIso})
    ON CONFLICT("scopeKey") DO NOTHING
  `;
  const affected = await db.$executeRaw`
    UPDATE "LiveUsageCounter"
    SET "usedCount" = "usedCount" + 1, "updatedAt" = ${nowIso}
    WHERE "scopeKey" = ${scopeKey} AND "usedCount" < ${limit}
  `;
  return Number(affected) > 0;
}

async function releaseAtomicCounterSlot(
  db: PrismaClient,
  scopeKey: string,
  nowIso: string,
): Promise<void> {
  await db.$executeRaw`
    UPDATE "LiveUsageCounter"
    SET "usedCount" = CASE WHEN "usedCount" > 0 THEN "usedCount" - 1 ELSE 0 END,
        "updatedAt" = ${nowIso}
    WHERE "scopeKey" = ${scopeKey}
  `.catch(() => {});
}

async function tryAcquireSlidingCooldownLock(
  db: PrismaClient,
  cooldownKey: string,
  nowMs: number,
  cooldownMs: number,
): Promise<boolean> {
  const nowIso = new Date(nowMs).toISOString();
  const thresholdIso = new Date(nowMs - cooldownMs).toISOString();
  await db.$executeRaw`
    INSERT INTO "LiveUsageCounter" ("scopeKey", "usedCount", "updatedAt")
    VALUES (${cooldownKey}, 0, ${EPOCH_ZERO_ISO})
    ON CONFLICT("scopeKey") DO NOTHING
  `;
  const affected = await db.$executeRaw`
    UPDATE "LiveUsageCounter"
    SET "usedCount" = "usedCount" + 1, "updatedAt" = ${nowIso}
    WHERE "scopeKey" = ${cooldownKey} AND "updatedAt" <= ${thresholdIso}
  `;
  return Number(affected) > 0;
}

async function releaseSlidingCooldownLock(db: PrismaClient, cooldownKey: string): Promise<void> {
  await db.$executeRaw`
    UPDATE "LiveUsageCounter"
    SET "updatedAt" = ${EPOCH_ZERO_ISO}
    WHERE "scopeKey" = ${cooldownKey}
  `.catch(() => {});
}

interface LiveVlmReservation {
  rollback: () => Promise<void>;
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
      '服务端内置实模识衣今日公共额度已达上限，请在页面展开「切换智谱/百炼 BYOK」填入个人密钥继续使用',
      429,
    );
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const userHash = sha256Hex(`vlm-quota-user:${userId}`).slice(0, 20);

  const cooldownKey = `vlm:cooldown:${userHash}:${compositeSha256.slice(0, 24)}`;
  const minuteBucket = Math.floor(nowMs / PER_USER_LIVE_VLM_WINDOW_MS);
  const userRateKey = `vlm:rate:${userHash}:${minuteBucket}`;
  const dailyKey = `vlm:daily:${formatLocalDayKey(nowMs)}`;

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
    nowIso,
  );
  if (!acquiredRate) {
    await releaseSlidingCooldownLock(db, cooldownKey);
    throw new VlmAnalyzerError(
      'LIVE_VLM_RATE_LIMITED',
      '实模识衣请求过于频繁，请稍等片刻后再试',
      429,
    );
  }

  const acquiredDaily = await tryAcquireAtomicCounterSlot(db, dailyKey, dailyCap, nowIso);
  if (!acquiredDaily) {
    await releaseAtomicCounterSlot(db, userRateKey, nowIso);
    await releaseSlidingCooldownLock(db, cooldownKey);
    throw new VlmAnalyzerError(
      'LIVE_VLM_DAILY_CAP_REACHED',
      `全站今日免费实模识衣调用已达保护上限（${dailyCap} 次），可填入您自己的智谱免费 API Key（BYOK）继续使用`,
      429,
    );
  }

  // Opportunistically prune transient rate/cooldown keys older than 48 hours without touching today's daily key.
  const staleCutoffIso = new Date(nowMs - 48 * 3600 * 1000).toISOString();
  void db.$executeRaw`
    DELETE FROM "LiveUsageCounter"
    WHERE "updatedAt" < ${staleCutoffIso} AND "scopeKey" NOT LIKE 'vlm:daily:%'
  `.catch(() => {});

  return {
    rollback: async () => {
      const rollbackIso = new Date().toISOString();
      await releaseAtomicCounterSlot(db, dailyKey, rollbackIso);
      await releaseAtomicCounterSlot(db, userRateKey, rollbackIso);
      await releaseSlidingCooldownLock(db, cooldownKey);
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

  const hasChartField =
    payload.sizeChartImageDataUrl !== undefined &&
    payload.sizeChartImageDataUrl !== null &&
    payload.sizeChartImageDataUrl !== '';
  const sizeChartImage = hasChartField
    ? parseAndValidateImageDataUrl(payload.sizeChartImageDataUrl, '尺码表/面料截图')
    : null;

  const platformTag = normalizePlatformTag(payload.platformTag);
  const priceCny = normalizePriceCny(payload.priceCny);
  const clientHintColor = normalizeClientHintColor(payload.clientHintColor);
  const forceRefresh = payload.forceRefresh === true;
  const { byokApiKey, effectiveProvider } = normalizeByokCredentials(
    payload.byokApiKey,
    payload.byokProvider,
  );

  const compositeSha256 = computeCompositeAnalysisSha256(
    garmentImage.sha256,
    sizeChartImage?.sha256 ?? null,
  );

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

  if (existing && existing.userId === userId && !forceRefresh) {
    const shouldUpgradeFromMockToLive =
      cachedSpecs?.analyzerMeta.provider === 'mock' && effectiveProvider !== 'mock';

    if (cachedSpecs && !shouldUpgradeFromMockToLive) {
      const metadataPatch: { platformTag?: string | null; priceCny?: number | null } = {};
      if (platformTag !== undefined && platformTag !== existing.platformTag) {
        metadataPatch.platformTag = platformTag;
      }
      if (priceCny !== undefined && priceCny !== existing.priceCny) {
        metadataPatch.priceCny = priceCny;
      }

      if (Object.keys(metadataPatch).length > 0) {
        const updatedMetaRow = await db.garmentAnalysis.update({
          where: {
            userId_imageSha256: {
              userId,
              imageSha256: compositeSha256,
            },
          },
          data: metadataPatch,
        });
        return {
          analysis: serializeGarmentAnalysis(updatedMetaRow),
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

  let parsedSpecs: ParsedGarmentSpecs;
  try {
    parsedSpecs = await analyzeGarmentWithVlm({
      garmentImage,
      sizeChartImage,
      clientHintColor,
      provider: effectiveProvider,
      byokApiKey,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
    });
  } catch (err) {
    if (
      reservation &&
      err instanceof VlmAnalyzerError &&
      RETRIABLE_UNBILLED_CODES.has(err.code)
    ) {
      await reservation.rollback();
    }
    throw err;
  }

  const fitReport = buildDay3PreliminaryFitReport(parsedSpecs);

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
        wardrobeScore: 0,
      },
      update: {
        title: parsedSpecs.garmentName,
        ...(platformTag !== undefined ? { platformTag } : {}),
        ...(priceCny !== undefined ? { priceCny } : {}),
        category: parsedSpecs.category,
        parsedSpecsJson: JSON.stringify(parsedSpecs),
        fitReportJson: JSON.stringify(fitReport),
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
          createdAt: new Date(),
        },
      });
    } else {
      throw err;
    }
  }

  return {
    analysis: serializeGarmentAnalysis(saved),
    cacheHit: false,
  };
}

export async function listUserGarmentAnalyses(
  userId: string,
  limit = 16,
  db: PrismaClient = getPrismaClient(),
): Promise<SerializedGarmentAnalysis[]> {
  const safeLimit = Math.max(1, Math.min(50, Math.trunc(limit)));
  const rows = await db.garmentAnalysis.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: safeLimit,
  });
  return rows.map(serializeGarmentAnalysis);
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
}
