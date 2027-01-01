import type { PrismaClient } from '@prisma/client';
import { getPrismaClient } from './db';
import { isValidPresetAvatarId } from './preset-avatars';
import {
  TryOnProviderError,
  type TryOnSlotInput,
  assertTryOnApiKeyPresent,
  generateTryOnWithProvider,
  resolveConfiguredTryOnProvider,
} from './providers/tryon-provider';
import {
  type ValidatedImagePayload,
  VlmAnalyzerError,
  parseAndValidateImageDataUrl,
} from './providers/vlm-analyzer';
import {
  DAILY_FREE_RESET_TIMEZONE,
  type TryOnProviderKind,
  formatShanghaiDayKey,
  getDailyFreeTryOnLimit,
  getDailyLiveTryOnCap,
  getUserDailyFreeTryOnUsage,
  getUserDailyTryOnScopeKey,
} from './quota';
import { invalidateUserQuotaCache } from './read-cache';
import {
  TRYON_SLOT_KEYS,
  type TryOnAvatarSource,
  type TryOnSlotKey,
  type TryOnSpeedMode,
  type TryOnTimings,
  formatAccessoryTipIfNeeded,
} from './tryon-shared';

const ALLOWED_TRYON_KEYS = new Set([
  'avatarSource',
  'presetAvatarId',
  'avatarImageDataUrl',
  'slots',
  'speedMode',
  'byokApiKey',
  'byokProvider',
]);

const ALLOWED_SLOT_ITEM_KEYS = new Set(['analysisId', 'imageDataUrl', 'label']);

export interface TryOnResultPayload {
  ok: true;
  resultImageDataUrl: string;
  provider: TryOnProviderKind;
  model: string;
  usedByok: boolean;
  speedMode: TryOnSpeedMode;
  freeTryOnCreditsRemaining: number;
  dailyFreeTryOnLimit: number;
  dailyFreeResetTimezone: typeof DAILY_FREE_RESET_TIMEZONE;
  accessoryTip: string | null;
  timings: TryOnTimings;
}

export interface RunTryOnOptions {
  db?: PrismaClient;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  nowMs?: number;
}

function assertAllowedKeys(
  payload: Record<string, unknown>,
  allowed: Set<string>,
  contextLabel: string,
): void {
  for (const key of Object.keys(payload)) {
    if (!allowed.has(key)) {
      throw new TryOnProviderError(
        'UNEXPECTED_FIELD',
        `${contextLabel}包含未授权字段: ${key}`,
        400,
        { isClearlyUnbilled: true },
      );
    }
  }
}

function validateImageOrThrow(raw: string, fieldLabel: string): ValidatedImagePayload {
  try {
    return parseAndValidateImageDataUrl(raw, fieldLabel);
  } catch (err) {
    if (err instanceof VlmAnalyzerError) {
      throw new TryOnProviderError(err.code, err.message, err.statusCode, {
        isClearlyUnbilled: true,
      });
    }
    throw new TryOnProviderError('INVALID_IMAGE_DATA', `${fieldLabel}图片格式无效`, 400, {
      isClearlyUnbilled: true,
    });
  }
}

function normalizeByokCredentials(
  rawKey: unknown,
  rawProvider: unknown,
): { byokApiKey: string | null; effectiveProvider: TryOnProviderKind } {
  const configuredProvider = resolveConfiguredTryOnProvider();

  if (rawKey === undefined || rawKey === null || rawKey === '') {
    if (rawProvider !== undefined && rawProvider !== null && rawProvider !== '') {
      throw new TryOnProviderError(
        'BYOK_KEY_REQUIRED_FOR_OVERRIDE',
        '指定试穿 BYOK 通道时必须同时提供有效的试穿 API Key。',
        400,
        { isClearlyUnbilled: true },
      );
    }
    return { byokApiKey: null, effectiveProvider: configuredProvider };
  }

  if (typeof rawKey !== 'string') {
    throw new TryOnProviderError('INVALID_BYOK_KEY', 'BYOK API Key 格式无效。', 400, {
      isClearlyUnbilled: true,
    });
  }

  const trimmedKey = rawKey.trim();
  if (!trimmedKey) {
    if (rawProvider !== undefined && rawProvider !== null && rawProvider !== '') {
      throw new TryOnProviderError(
        'BYOK_KEY_REQUIRED_FOR_OVERRIDE',
        '指定试穿 BYOK 通道时必须同时提供有效的试穿 API Key。',
        400,
        { isClearlyUnbilled: true },
      );
    }
    return { byokApiKey: null, effectiveProvider: configuredProvider };
  }

  if (trimmedKey.length > 256 || /[\r\n\u0000]/.test(trimmedKey)) {
    throw new TryOnProviderError('INVALID_BYOK_KEY', 'BYOK API Key 长度或字符非法。', 400, {
      isClearlyUnbilled: true,
    });
  }

  let providerOverride: TryOnProviderKind =
    configuredProvider === 'mock' ? 'dashscope' : configuredProvider;

  if (rawProvider !== undefined && rawProvider !== null && rawProvider !== '') {
    const normalized = typeof rawProvider === 'string' ? rawProvider.trim().toLowerCase() : '';
    if (normalized !== 'dashscope' && normalized !== 'volcengine') {
      throw new TryOnProviderError(
        'INVALID_BYOK_PROVIDER',
        '试穿 BYOK 通道仅支持 dashscope（阿里云百炼）或 volcengine（火山方舟）。',
        400,
        { isClearlyUnbilled: true },
      );
    }
    providerOverride = normalized;
  }

  return { byokApiKey: trimmedKey, effectiveProvider: providerOverride };
}

function normalizeLabel(raw: unknown, slot: TryOnSlotKey): string {
  if (typeof raw !== 'string') return `已选${slot}单品`;
  const cleaned = raw.replace(/[\u0000-\u001f]+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 48) : `已选${slot}单品`;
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

export async function runTryOnForUser(
  userId: string,
  rawPayload: unknown,
  options: RunTryOnOptions = {},
): Promise<TryOnResultPayload> {
  const startMs = Date.now();
  const db = options.db ?? getPrismaClient();
  const nowMs = options.nowMs ?? startMs;
  const nowDate = new Date(nowMs);
  const dayKey = formatShanghaiDayKey(nowMs);

  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    throw new TryOnProviderError('INVALID_PAYLOAD', '试穿请求体必须是 JSON 对象。', 400, {
      isClearlyUnbilled: true,
    });
  }
  const payload = rawPayload as Record<string, unknown>;
  assertAllowedKeys(payload, ALLOWED_TRYON_KEYS, '试穿请求');

  let speedMode: TryOnSpeedMode = 'fast';
  const rawSpeedMode = payload.speedMode;
  if (rawSpeedMode !== undefined && rawSpeedMode !== null && rawSpeedMode !== '') {
    if (rawSpeedMode !== 'fast' && rawSpeedMode !== 'quality') {
      throw new TryOnProviderError(
        'INVALID_SPEED_MODE',
        '试穿模式仅支持 fast（极速试穿）或 quality（高清精修）。',
        400,
        { isClearlyUnbilled: true },
      );
    }
    speedMode = rawSpeedMode;
  }

  const avatarSource = payload.avatarSource;
  if (
    avatarSource !== 'L1_PRESET' &&
    avatarSource !== 'L2_BLUR_FACE' &&
    avatarSource !== 'L3_FULL_LOCAL'
  ) {
    throw new TryOnProviderError('INVALID_AVATAR_SOURCE', '人物底座隐私模式无效。', 400, {
      isClearlyUnbilled: true,
    });
  }

  let presetAvatarId: string | null = null;
  let avatarImage: ValidatedImagePayload | null = null;

  if (avatarSource === 'L1_PRESET') {
    if (!isValidPresetAvatarId(typeof payload.presetAvatarId === 'string' ? payload.presetAvatarId : null)) {
      throw new TryOnProviderError(
        'INVALID_PRESET_AVATAR',
        'L1 模式必须选择有效的预置标准素体 ID。',
        400,
        { isClearlyUnbilled: true },
      );
    }
    presetAvatarId = payload.presetAvatarId as string;
    // Allow optional rasterized PNG/JPEG of the selected L1 preset so live providers can synthesize directly.
    if (typeof payload.avatarImageDataUrl === 'string' && payload.avatarImageDataUrl.trim()) {
      avatarImage = validateImageOrThrow(payload.avatarImageDataUrl, 'L1 预置素体渲染图');
    }
  } else {
    if (typeof payload.avatarImageDataUrl !== 'string' || !payload.avatarImageDataUrl.trim()) {
      throw new TryOnProviderError(
        'AVATAR_IMAGE_REQUIRED',
        'L2 / L3 模式必须上传有效的人物底座图片。',
        400,
        { isClearlyUnbilled: true },
      );
    }
    avatarImage = validateImageOrThrow(payload.avatarImageDataUrl, '人物底座图片');
  }

  const rawSlots = payload.slots;
  if (!rawSlots || typeof rawSlots !== 'object' || Array.isArray(rawSlots)) {
    throw new TryOnProviderError('INVALID_SLOT', 'slots 必须是有效的槽位对象。', 400, {
      isClearlyUnbilled: true,
    });
  }
  const slotsObj = rawSlots as Record<string, unknown>;
  assertAllowedKeys(slotsObj, new Set(TRYON_SLOT_KEYS), '槽位');

  const activeSlots: TryOnSlotInput[] = [];
  for (const slotKey of TRYON_SLOT_KEYS) {
    const rawItem = slotsObj[slotKey];
    if (rawItem === undefined || rawItem === null) continue;
    if (typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      throw new TryOnProviderError('INVALID_SLOT', `槽位 ${slotKey} 格式无效。`, 400, {
        isClearlyUnbilled: true,
      });
    }
    const item = rawItem as Record<string, unknown>;
    assertAllowedKeys(item, ALLOWED_SLOT_ITEM_KEYS, `槽位 ${slotKey} `);

    let analysisId: string | null = null;
    if (item.analysisId !== undefined && item.analysisId !== null && item.analysisId !== '') {
      if (typeof item.analysisId !== 'string' || item.analysisId.length > 64) {
        throw new TryOnProviderError('INVALID_SLOT', '关联识衣记录 ID 格式无效。', 400, {
          isClearlyUnbilled: true,
        });
      }
      analysisId = item.analysisId.trim();
    }

    let slotImage: ValidatedImagePayload | null = null;
    if (item.imageDataUrl !== undefined && item.imageDataUrl !== null && item.imageDataUrl !== '') {
      if (typeof item.imageDataUrl !== 'string') {
        throw new TryOnProviderError('INVALID_IMAGE_DATA', `槽位 ${slotKey} 图片格式无效。`, 400, {
          isClearlyUnbilled: true,
        });
      }
      slotImage = validateImageOrThrow(item.imageDataUrl, `槽位 ${slotKey} 单品图`);
    }

    if (!analysisId && !slotImage) {
      throw new TryOnProviderError(
        'INVALID_SLOT',
        `激活槽位 ${slotKey} 至少需要提供单品图片或关联分析记录。`,
        400,
        { isClearlyUnbilled: true },
      );
    }

    activeSlots.push({
      slot: slotKey,
      label: normalizeLabel(item.label, slotKey),
      analysisId,
      image: slotImage,
    });
  }

  if (activeSlots.length === 0) {
    throw new TryOnProviderError(
      'NO_ACTIVE_SLOTS',
      '请至少往一个穿搭槽位放入单品后再生成试穿。',
      400,
      { isClearlyUnbilled: true },
    );
  }

  // Ownership check for any linked analysisId before reserving quota.
  const linkedIds = Array.from(
    new Set(activeSlots.map((s) => s.analysisId).filter((id): id is string => Boolean(id))),
  );
  if (linkedIds.length > 0) {
    const foundRows = await db.garmentAnalysis.findMany({
      where: { id: { in: linkedIds } },
      select: { id: true, userId: true },
    });
    const byId = new Map(foundRows.map((row) => [row.id, row]));
    for (const id of linkedIds) {
      const row = byId.get(id);
      if (!row) {
        throw new TryOnProviderError(
          'ANALYSIS_NOT_FOUND',
          '槽位关联的识衣记录不存在。',
          404,
          { isClearlyUnbilled: true },
        );
      }
      if (row.userId !== userId) {
        throw new TryOnProviderError(
          'ANALYSIS_FORBIDDEN',
          '无权引用其他账号的识衣分析记录。',
          403,
          { isClearlyUnbilled: true },
        );
      }
    }
  }

  const { byokApiKey, effectiveProvider } = normalizeByokCredentials(
    payload.byokApiKey,
    payload.byokProvider,
  );
  const usingByok = Boolean(byokApiKey);

  // Live providers require actual garment images; refuse analysisId-only slots instead of silently dropping them.
  if (effectiveProvider !== 'mock') {
    const missingImageSlot = activeSlots.find((s) => !s.image);
    if (missingImageSlot) {
      throw new TryOnProviderError(
        'SLOT_IMAGE_REQUIRED',
        `实模试穿要求每个激活槽位都包含单品图片（${missingImageSlot.slot} 缺少图片）。`,
        400,
        { isClearlyUnbilled: true },
      );
    }
    if (!avatarImage) {
      throw new TryOnProviderError(
        'AVATAR_IMAGE_REQUIRED',
        '调用实模试穿需要有效的人物底座渲染图（L1 素体请在工作台点击生成，L2/L3 请上传全身照）。',
        400,
        { isClearlyUnbilled: true },
      );
    }
  }

  // Fail fast when server-side key is missing before touching quota counters.
  if (!usingByok && effectiveProvider !== 'mock') {
    assertTryOnApiKeyPresent(effectiveProvider, null);
  }

  // Bind daily free quota to normalized account email (survives delete + re-register bypass).
  const userRow = await db.user.findUnique({
    where: { id: userId },
    select: { email: true },
  });
  const identityKey = userRow?.email
    ? `email:${userRow.email.trim().toLowerCase()}`
    : `user:${userId}`;

  const dailyLimit = getDailyFreeTryOnLimit();
  const userScopeKey = getUserDailyTryOnScopeKey(identityKey, dayKey);
  const globalCapKey = `tryon:global:${effectiveProvider}:${dayKey}`;
  const confirmedKey = `tryon:confirmed:${dayKey}`;
  const uncertainKey = `tryon:uncertain:${dayKey}`;

  const parseAndValidateMs = Math.max(0, Math.round(Date.now() - startMs));
  let quotaReserveMs = 0;

  let reservedUserSlot = false;
  let reservedGlobalSlot = false;

  try {
    const quotaReserveStartMs = Date.now();
    if (!usingByok) {
      reservedUserSlot = await tryAcquireAtomicCounterSlot(db, userScopeKey, dailyLimit, nowDate);
      if (!reservedUserSlot) {
        throw new TryOnProviderError(
          'DAILY_FREE_TRYON_CREDITS_EXHAUSTED',
          `你今天的 ${dailyLimit} 次免费试穿额度已用完（按北京时间 00:00 重置），请在「个人 API 密钥管理」填入个人试穿 API Key 后继续。`,
          402,
          { isClearlyUnbilled: true },
        );
      }
      invalidateUserQuotaCache(userId);

      if (effectiveProvider !== 'mock') {
        const globalCap = getDailyLiveTryOnCap();
        reservedGlobalSlot = await tryAcquireAtomicCounterSlot(db, globalCapKey, globalCap, nowDate);
        if (!reservedGlobalSlot) {
          await releaseAtomicCounterSlot(db, userScopeKey, nowDate);
          invalidateUserQuotaCache(userId);
          reservedUserSlot = false;
          throw new TryOnProviderError(
            'LIVE_TRYON_DAILY_CAP_REACHED',
            '平台今日公共实模试穿次数已达保护上限，请在「个人 API 密钥管理」填入个人试穿 API Key 后继续。',
            429,
            { isClearlyUnbilled: true },
          );
        }
      }
    }
    quotaReserveMs = Math.max(0, Math.round(Date.now() - quotaReserveStartMs));

    const generated = await generateTryOnWithProvider({
      avatarSource: avatarSource as TryOnAvatarSource,
      presetAvatarId,
      avatarImage,
      activeSlots,
      provider: effectiveProvider,
      byokApiKey,
      speedMode,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
      pollIntervalMs: options.pollIntervalMs,
      maxPollAttempts: options.maxPollAttempts,
    });

    if (reservedGlobalSlot) {
      await incrementDiagnosticCounter(db, confirmedKey, nowDate);
    }

    const updatedUsage = await getUserDailyFreeTryOnUsage(
      userId,
      db,
      nowMs,
      userRow?.email ?? null,
    );
    const accessorySlot = activeSlots.find((s) => s.slot === 'accessory');
    const totalMs = Math.max(0, Math.round(Date.now() - startMs));

    return {
      ok: true,
      resultImageDataUrl: generated.resultImageDataUrl,
      provider: generated.provider,
      model: generated.model,
      usedByok: generated.usedByok,
      speedMode: generated.speedMode,
      freeTryOnCreditsRemaining: updatedUsage.remaining,
      dailyFreeTryOnLimit: updatedUsage.limit,
      dailyFreeResetTimezone: DAILY_FREE_RESET_TIMEZONE,
      accessoryTip: formatAccessoryTipIfNeeded({
        hasAccessorySlot: Boolean(accessorySlot),
        accessoryLabel: accessorySlot?.label,
      }),
      timings: {
        parseAndValidateMs,
        quotaReserveMs,
        upstreamSubmitMs: generated.timings.upstreamSubmitMs,
        upstreamInferMs: generated.timings.upstreamInferMs,
        resultDecodeMs: generated.timings.resultDecodeMs,
        totalMs,
      },
    };
  } catch (err) {
    const isUnbilled = err instanceof TryOnProviderError ? err.isClearlyUnbilled : false;
    if (isUnbilled) {
      if (reservedGlobalSlot) {
        await releaseAtomicCounterSlot(db, globalCapKey, nowDate);
      }
      if (reservedUserSlot) {
        await releaseAtomicCounterSlot(db, userScopeKey, nowDate);
        invalidateUserQuotaCache(userId);
      }
    } else if (reservedGlobalSlot) {
      // Conservative retention for uncertain/timeout/5xx/parse-failure billing states.
      await incrementDiagnosticCounter(db, uncertainKey, nowDate);
    }

    if (err instanceof TryOnProviderError) throw err;
    // Also roll back user slot if global counter DB write threw before provider call.
    if (reservedUserSlot && !reservedGlobalSlot) {
      await releaseAtomicCounterSlot(db, userScopeKey, nowDate);
      invalidateUserQuotaCache(userId);
    }
    throw new TryOnProviderError(
      'INTERNAL_ERROR',
      '试穿生成失败，请稍后重试。',
      500,
      { isClearlyUnbilled: false },
    );
  }
}
