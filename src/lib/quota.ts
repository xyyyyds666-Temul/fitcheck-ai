import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import * as React from 'react';
import type { PublicUser } from './auth';
import { getPrismaClient, isDefaultPrismaClient } from './db';
import {
  captureUserEpoch,
  getCachedQuotaDisplay,
  setCachedQuotaDisplay,
} from './read-cache';

export type VlmProviderKind = 'mock' | 'zhipu' | 'dashscope';
export type TryOnProviderKind = 'mock' | 'dashscope' | 'volcengine';

export const DAILY_FREE_RESET_TIMEZONE = 'Asia/Shanghai';

export interface QuotaSummary {
  userId: string;
  freeTryOnCreditsRemaining: number;
  dailyFreeTryOnLimit: number;
  dailyFreeTryOnRemaining: number;
  dailyFreeResetTimezone: typeof DAILY_FREE_RESET_TIMEZONE;
  freeAnalysisUnlimited: true;
  byokSupported: true;
  vlmProvider: VlmProviderKind;
  tryOnProvider: TryOnProviderKind;
  dailyLiveTryOnCap: number;
}

export function parseVlmProviderEnv(raw?: string | null): VlmProviderKind {
  const candidate = (raw ?? process.env.VLM_PROVIDER ?? 'mock').trim().toLowerCase();
  if (candidate === 'zhipu' || candidate === 'dashscope') {
    return candidate;
  }
  return 'mock';
}

export function parseTryOnProviderEnv(raw?: string | null): TryOnProviderKind {
  const candidate = (raw ?? process.env.TRYON_PROVIDER ?? 'mock').trim().toLowerCase();
  if (candidate === 'dashscope' || candidate === 'volcengine') {
    return candidate;
  }
  return 'mock';
}

export function getDailyLiveTryOnCap(): number {
  const parsed = Number.parseInt(process.env.DAILY_LIVE_TRYON_CAP ?? '300', 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10000) return 300;
  return parsed;
}

export function getDailyLiveVlmCap(): number {
  const parsed = Number.parseInt(process.env.DAILY_LIVE_VLM_CAP ?? '200', 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100000) return 200;
  return parsed;
}

export function getDailyFreeTryOnLimit(): number {
  const parsed = Number.parseInt(process.env.DAILY_FREE_TRYON_LIMIT ?? '3', 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 50) return 3;
  return parsed;
}

const shanghaiDayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: DAILY_FREE_RESET_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function formatShanghaiDayKey(nowMs: number = Date.now()): string {
  const parts = shanghaiDayFormatter.formatToParts(new Date(nowMs));
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

export function getUserDailyTryOnScopeKey(
  identityKey: string,
  dayKey: string = formatShanghaiDayKey(),
): string {
  const normalized = identityKey.trim().toLowerCase();
  const digest = createHash('sha256')
    .update(`fitcheck:tryon:identity:${normalized}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
  return `tryon:user:${digest}:${dayKey}`;
}

export interface QuotaReadCacheOptions {
  useReadCache?: boolean;
  forceCacheForTest?: boolean;
  cacheTtlMs?: number;
}

export async function getUserDailyFreeTryOnUsage(
  userIdOrEmail: string,
  db: PrismaClient = getPrismaClient(),
  nowMs: number = Date.now(),
  emailOverride?: string | null,
  options: QuotaReadCacheOptions = {},
): Promise<{ dayKey: string; limit: number; used: number; remaining: number }> {
  const dayKey = formatShanghaiDayKey(nowMs);
  const limit = getDailyFreeTryOnLimit();
  const canUseCache =
    options.useReadCache === true &&
    (options.forceCacheForTest === true || isDefaultPrismaClient(db));

  let capturedUserEpoch: number | undefined;
  if (canUseCache) {
    const cached = getCachedQuotaDisplay(userIdOrEmail, dayKey, nowMs);
    if (cached) {
      return cached;
    }
    capturedUserEpoch = captureUserEpoch(userIdOrEmail);
  }

  const identityKey =
    emailOverride && emailOverride.trim()
      ? `email:${emailOverride.trim().toLowerCase()}`
      : userIdOrEmail.includes('@')
        ? `email:${userIdOrEmail.trim().toLowerCase()}`
        : `user:${userIdOrEmail}`;
  const scopeKey = getUserDailyTryOnScopeKey(identityKey, dayKey);
  const row = await db.liveUsageCounter.findUnique({
    where: { scopeKey },
    select: { usedCount: true },
  });
  const used = Math.max(0, row?.usedCount ?? 0);
  const usage = {
    dayKey,
    limit,
    used,
    remaining: Math.max(0, limit - used),
  };

  if (canUseCache) {
    setCachedQuotaDisplay(userIdOrEmail, usage, nowMs, options.cacheTtlMs, {
      expectedUserEpoch: capturedUserEpoch,
    });
  }

  return usage;
}

export function buildQuotaSummary(
  user: PublicUser,
  dailyRemainingOverride?: number,
): QuotaSummary {
  const dailyLimit = getDailyFreeTryOnLimit();
  const dailyRemaining =
    typeof dailyRemainingOverride === 'number' && Number.isFinite(dailyRemainingOverride)
      ? Math.max(0, Math.min(dailyLimit, Math.floor(dailyRemainingOverride)))
      : dailyLimit;

  return {
    userId: user.id,
    freeTryOnCreditsRemaining: dailyRemaining,
    dailyFreeTryOnLimit: dailyLimit,
    dailyFreeTryOnRemaining: dailyRemaining,
    dailyFreeResetTimezone: DAILY_FREE_RESET_TIMEZONE,
    freeAnalysisUnlimited: true,
    byokSupported: true,
    vlmProvider: parseVlmProviderEnv(process.env.VLM_PROVIDER),
    tryOnProvider: parseTryOnProviderEnv(process.env.TRYON_PROVIDER),
    dailyLiveTryOnCap: getDailyLiveTryOnCap(),
  };
}

export async function buildLiveQuotaSummary(
  user: PublicUser,
  db: PrismaClient = getPrismaClient(),
  nowMs: number = Date.now(),
): Promise<QuotaSummary> {
  const usage = await getUserDailyFreeTryOnUsage(user.id, db, nowMs, user.email);
  return buildQuotaSummary(user, usage.remaining);
}

const requestCache: <T extends (...args: never[]) => unknown>(fn: T) => T =
  typeof React.cache === 'function' ? React.cache : (fn) => fn;

const resolveDailyQuotaUsageForRequest = requestCache(
  async (userId: string, email: string) => {
    const db = getPrismaClient();
    return getUserDailyFreeTryOnUsage(userId, db, Date.now(), email, {
      useReadCache: isDefaultPrismaClient(db),
    });
  },
);

/**
 * Per-request deduplicated quota summary (React.cache) so layout.tsx and page.tsx
 * share a single DB lookup per navigation without caching across separate requests.
 */
export async function getCachedLiveQuotaSummary(user: PublicUser): Promise<QuotaSummary> {
  const usage = await resolveDailyQuotaUsageForRequest(user.id, user.email);
  return buildQuotaSummary(user, usage.remaining);
}
