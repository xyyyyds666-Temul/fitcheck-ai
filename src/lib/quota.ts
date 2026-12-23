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
    vlmProvider: parseVlmProviderEnv(process.env.VLM_PROVIDER),
    tryOnProvider: parseTryOnProviderEnv(process.env.TRYON_PROVIDER),
    dailyLiveTryOnCap: getDailyLiveTryOnCap(),
  };
}
