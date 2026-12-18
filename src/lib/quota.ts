import type { PublicUser } from './auth';

export type VlmProviderKind = 'mock' | 'zhipu' | 'dashscope';
export type TryOnProviderKind = 'mock' | 'dashscope' | 'volcengine';

export interface QuotaSummary {
  userId: string;
  freeTryOnCreditsRemaining: number;
  freeAnalysisUnlimited: true;
  byokSupported: true;
  vlmProvider: VlmProviderKind;
  tryOnProvider: TryOnProviderKind;
  dailyLiveTryOnCap: number;
}

function normalizeVlmProvider(raw: string | undefined): VlmProviderKind {
  if (raw === 'zhipu' || raw === 'dashscope') return raw;
  return 'mock';
}

function normalizeTryOnProvider(raw: string | undefined): TryOnProviderKind {
  if (raw === 'dashscope' || raw === 'volcengine') return raw;
  return 'mock';
}

export function getDailyLiveTryOnCap(): number {
  const parsed = Number.parseInt(process.env.DAILY_LIVE_TRYON_CAP ?? '30', 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10000) return 30;
  return parsed;
}

export function getDailyLiveVlmCap(): number {
  const parsed = Number.parseInt(process.env.DAILY_LIVE_VLM_CAP ?? '200', 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100000) return 200;
  return parsed;
}

export function buildQuotaSummary(user: PublicUser): QuotaSummary {
  return {
    userId: user.id,
    freeTryOnCreditsRemaining: Math.max(0, user.freeTryOnCredits),
    freeAnalysisUnlimited: true,
    byokSupported: true,
    vlmProvider: normalizeVlmProvider(process.env.VLM_PROVIDER),
    tryOnProvider: normalizeTryOnProvider(process.env.TRYON_PROVIDER),
    dailyLiveTryOnCap: getDailyLiveTryOnCap(),
  };
}
