import type { TryOnSlotKey } from './tryon-shared';

export const PLATFORM_TAG_OPTIONS = ['淘宝', '拼多多', '小红书', '抖音', '京东', '其他'] as const;

export const MIN_PK_SELECTION = 2;
export const MAX_PK_SELECTION = 4;
export const MAX_LOOK_TITLE_LENGTH = 60;
export const MAX_PK_GROUP_NAME_LENGTH = 40;
export const MAX_PLATFORM_TAG_LENGTH = 24;
export const MAX_LOOKS_PER_USER = 100;
export const MAX_STYLE_MEMORY_TAGS_PER_SIDE = 30;
export const MAX_STYLE_TAG_LENGTH = 32;

export type LookVerdict = 'favorite' | 'eliminate';

export interface SerializedLookSlotItem {
  label: string;
  analysisId: string | null;
}

export type SerializedLookSlots = Partial<Record<TryOnSlotKey, SerializedLookSlotItem | null>>;

export interface SerializedLookAnalysisSummary {
  id: string;
  title: string | null;
  category: string;
  platformTag: string | null;
  priceCny: number | null;
  recommendedSize: string | null;
  summaryHeadline: string | null;
  roastWarnings: string[];
  wardrobeScore: number;
}

export interface SerializedTryOnLook {
  id: string;
  userId: string;
  title: string;
  localImageKey: string;
  slots: SerializedLookSlots;
  verdict: LookVerdict | null;
  platformTag: string | null;
  priceCny: number | null;
  pkGroupName: string | null;
  isFavorite: boolean;
  createdAt: string;
  linkedAnalyses: SerializedLookAnalysisSummary[];
}

export function buildLookSummaryMetrics(look: SerializedTryOnLook): {
  recommendedSizes: string[];
  avgWardrobeScore: number | null;
  roastWarnings: string[];
} {
  const sizes: string[] = [];
  const warnings: string[] = [];
  const seenWarnings = new Set<string>();
  const scores: number[] = [];

  for (const item of look.linkedAnalyses) {
    if (item.recommendedSize) {
      sizes.push(item.recommendedSize);
    }
    if (Number.isFinite(item.wardrobeScore)) {
      scores.push(item.wardrobeScore);
    }
    for (const w of item.roastWarnings) {
      const cleaned = w.trim();
      if (cleaned && !seenWarnings.has(cleaned)) {
        seenWarnings.add(cleaned);
        warnings.push(cleaned);
      }
    }
  }

  const avgWardrobeScore =
    scores.length > 0 ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null;

  return {
    recommendedSizes: sizes,
    avgWardrobeScore,
    roastWarnings: warnings.slice(0, 4),
  };
}
