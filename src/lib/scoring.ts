/**
 * Client-safe shared constants, weight allocation, and deterministic weighted scoring logic
 * for personalized 5-dimension garment evaluation.
 * Contains ZERO Prisma or Node-only runtime imports.
 */

export const SCORE_DIMENSION_KEYS = [
  'fabric',
  'warmth',
  'fit',
  'appearance',
  'value',
] as const;

export type ScoreDimensionKey = (typeof SCORE_DIMENSION_KEYS)[number];

export interface ScoreDimensionMeta {
  key: ScoreDimensionKey;
  label: string;
  shortLabel: string;
  description: string;
}

export const SCORE_DIMENSION_META: Record<ScoreDimensionKey, ScoreDimensionMeta> = {
  fabric: {
    key: 'fabric',
    label: '面料材质（舒适度）',
    shortLabel: '面料',
    description: '亲肤透气、垂感抗皱、易打理与起球风险',
  },
  warmth: {
    key: 'warmth',
    label: '保暖性',
    shortLabel: '保暖',
    description: '厚薄程度、防风锁温能力与季节适配',
  },
  fit: {
    key: 'fit',
    label: '版型/尺码（上身效果）',
    shortLabel: '版型',
    description: '剪裁是否修饰身型、尺码余量与比例显高',
  },
  appearance: {
    key: 'appearance',
    label: '颜色/外观（风格/色调）',
    shortLabel: '外观',
    description: '韩系/欧美/通勤风格、冷暖色调与肤色及衣橱协调度',
  },
  value: {
    key: 'value',
    label: '价格/实用性',
    shortLabel: '价格',
    description: '结合材质工艺与日常可穿率评估性价比',
  },
};

export const DEFAULT_PRIORITY_RANKING: readonly ScoreDimensionKey[] = [
  'fit',
  'appearance',
  'fabric',
  'value',
  'warmth',
] as const;

export const RANK_WEIGHT_LADDER: readonly number[] = [35, 25, 20, 12, 8] as const;

export interface DimensionRawScore {
  score: number;
  pros: string[];
  cons: string[];
}

export type DimensionRawScoreMap = Record<ScoreDimensionKey, DimensionRawScore>;

export interface ScoreBreakdownItem {
  key: ScoreDimensionKey;
  label: string;
  rank: number; // 1..5
  weightPct: number; // integer 0..100
  score: number; // integer 0..100
  contribution: number; // weighted points rounded to 1 decimal
  pros: string[];
  cons: string[];
}

export type DecisionLabel = '值得入' | '建议斟酌' | '谨慎避雷';

export interface ScoreBreakdown {
  schemaVersion: 1;
  ranking: ScoreDimensionKey[];
  totalScore: number; // integer 0..100
  decisionLabel: DecisionLabel;
  priceOmitted: boolean;
  isPersonalizedRanking: boolean;
  items: ScoreBreakdownItem[];
  prosSummary: string[];
  consSummary: string[];
}

const VALID_DIMENSION_SET = new Set<string>(SCORE_DIMENSION_KEYS);

export function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 60;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function isValidPriorityRanking(input: unknown): input is ScoreDimensionKey[] {
  if (!Array.isArray(input) || input.length !== SCORE_DIMENSION_KEYS.length) {
    return false;
  }
  const seen = new Set<string>();
  for (const item of input) {
    if (typeof item !== 'string' || !VALID_DIMENSION_SET.has(item) || seen.has(item)) {
      return false;
    }
    seen.add(item);
  }
  return seen.size === SCORE_DIMENSION_KEYS.length;
}

export function resolveRankingOrDefault(
  input: unknown,
): { ranking: ScoreDimensionKey[]; isPersonalized: boolean } {
  if (isValidPriorityRanking(input)) {
    return { ranking: [...input], isPersonalized: true };
  }
  return { ranking: [...DEFAULT_PRIORITY_RANKING], isPersonalized: false };
}

/**
 * Maps a 5-dimension ranking to integer percentages summing strictly to 100.
 * When `omitPrice` is true, `value` gets 0% and the remaining 4 weights are
 * normalized proportionally using the largest-remainder method.
 */
export function resolveEffectiveWeights(
  rankingInput: readonly ScoreDimensionKey[],
  options: { omitPrice?: boolean } = {},
): Record<ScoreDimensionKey, number> {
  const { ranking } = resolveRankingOrDefault(rankingInput);
  const baseWeights: Record<ScoreDimensionKey, number> = {
    fabric: 0,
    warmth: 0,
    fit: 0,
    appearance: 0,
    value: 0,
  };

  ranking.forEach((key, idx) => {
    baseWeights[key] = RANK_WEIGHT_LADDER[idx] ?? 0;
  });

  if (!options.omitPrice) {
    return baseWeights;
  }

  const remainingKeys = ranking.filter(key => key !== 'value');
  const rawTotal = remainingKeys.reduce((sum, key) => sum + baseWeights[key], 0);
  if (rawTotal <= 0) {
    return {
      fabric: 25,
      warmth: 25,
      fit: 25,
      appearance: 25,
      value: 0,
    };
  }

  const scaled = remainingKeys.map(key => {
    const exact = (baseWeights[key] / rawTotal) * 100;
    const floored = Math.floor(exact);
    return {
      key,
      floored,
      remainder: exact - floored,
    };
  });

  let leftover = 100 - scaled.reduce((sum, entry) => sum + entry.floored, 0);
  const byRemainder = [...scaled].sort((a, b) => b.remainder - a.remainder);
  for (let i = 0; i < byRemainder.length && leftover > 0; i += 1) {
    byRemainder[i]!.floored += 1;
    leftover -= 1;
  }

  const normalized: Record<ScoreDimensionKey, number> = {
    fabric: 0,
    warmth: 0,
    fit: 0,
    appearance: 0,
    value: 0,
  };
  for (const entry of scaled) {
    normalized[entry.key] = entry.floored;
  }
  normalized.value = 0;
  return normalized;
}

export function getDecisionLabel(totalScore: number): DecisionLabel {
  if (totalScore >= 85) return '值得入';
  if (totalScore >= 65) return '建议斟酌';
  return '谨慎避雷';
}

function dedupeStrings(items: string[], maxCount: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const cleaned = raw.trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= maxCount) break;
  }
  return out;
}

export function computeWeightedScoreBreakdown(
  dimensionScores: DimensionRawScoreMap,
  rankingInput: unknown,
  options: { omitPrice?: boolean } = {},
): ScoreBreakdown {
  const { ranking, isPersonalized } = resolveRankingOrDefault(rankingInput);
  const priceOmitted = Boolean(options.omitPrice);
  const weights = resolveEffectiveWeights(ranking, { omitPrice: priceOmitted });

  const items: ScoreBreakdownItem[] = ranking.map((key, idx) => {
    const raw = dimensionScores[key] ?? { score: 60, pros: [], cons: [] };
    const safeScore = clampScore(raw.score);
    const weightPct = weights[key];
    const contribution = Math.round(((safeScore * weightPct) / 100) * 10) / 10;
    const pros = dedupeStrings(Array.isArray(raw.pros) ? raw.pros : [], 3);
    const cons = dedupeStrings(Array.isArray(raw.cons) ? raw.cons : [], 3);
    return {
      key,
      label: SCORE_DIMENSION_META[key].label,
      rank: idx + 1,
      weightPct,
      score: safeScore,
      contribution,
      pros,
      cons,
    };
  });

  const weightedSum = items.reduce((sum, item) => sum + (item.score * item.weightPct) / 100, 0);
  const totalScore = clampScore(weightedSum);

  // Build prioritized pros & cons across dimensions ordered by user preference.
  const activeItems = priceOmitted ? items.filter(i => i.key !== 'value') : items;
  const prosSummary = dedupeStrings(
    activeItems.flatMap(item =>
      item.pros.map(reason => `[${SCORE_DIMENSION_META[item.key].shortLabel}] ${reason}`),
    ),
    6,
  );
  const consSummary = dedupeStrings(
    activeItems.flatMap(item =>
      item.cons.map(reason => `[${SCORE_DIMENSION_META[item.key].shortLabel}] ${reason}`),
    ),
    6,
  );

  return {
    schemaVersion: 1,
    ranking,
    totalScore,
    decisionLabel: getDecisionLabel(totalScore),
    priceOmitted,
    isPersonalizedRanking: isPersonalized,
    items,
    prosSummary,
    consSummary,
  };
}

/**
 * Re-computes a stored ScoreBreakdown against a newly updated user priority ranking
 * without calling the VLM again.
 */
export function recomputeScoreBreakdownWithRanking(
  existing: ScoreBreakdown,
  newRanking: ScoreDimensionKey[],
): ScoreBreakdown {
  const scoreMap = {} as DimensionRawScoreMap;
  for (const key of SCORE_DIMENSION_KEYS) {
    const found = existing.items.find(item => item.key === key);
    scoreMap[key] = found
      ? { score: found.score, pros: found.pros, cons: found.cons }
      : { score: 60, pros: [], cons: [] };
  }
  return computeWeightedScoreBreakdown(scoreMap, newRanking, {
    omitPrice: existing.priceOmitted,
  });
}
