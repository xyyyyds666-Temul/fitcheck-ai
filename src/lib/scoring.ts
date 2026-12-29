/**
 * Client-safe shared constants, weight allocation, sub-preference catalogs, and deterministic
 * weighted scoring logic for personalized 6-dimension garment evaluation.
 * Contains ZERO Prisma or Node-only runtime imports.
 */

export const SCORE_DIMENSION_KEYS = [
  'fabric',
  'warmth',
  'fit',
  'appearance',
  'style',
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
    description: '剪裁是否修饰身型、松紧偏好与比例显高',
  },
  appearance: {
    key: 'appearance',
    label: '颜色/外观（色调）',
    shortLabel: '外观',
    description: '冷暖色调、多巴胺/莫兰迪与肤色及衣橱协调度',
  },
  style: {
    key: 'style',
    label: '个人风格（氛围/场合）',
    shortLabel: '风格',
    description: '韩系/美式/新中式/职场等风格是否契合你的日常审美',
  },
  value: {
    key: 'value',
    label: '价格/实用性',
    shortLabel: '价格',
    description: '结合心理价位、材质工艺与日常可穿率评估性价比',
  },
};

export const DEFAULT_PRIORITY_RANKING: readonly ScoreDimensionKey[] = [
  'fit',
  'style',
  'appearance',
  'fabric',
  'value',
  'warmth',
] as const;

// Sums strictly to 100%
export const RANK_WEIGHT_LADDER: readonly number[] = [30, 22, 18, 13, 10, 7] as const;

export const FABRIC_PREFERENCE_OPTIONS = [
  '纯棉',
  '羊毛/羊绒',
  '真丝/桑蚕丝',
  '亚麻',
  '天丝/莱赛尔',
  '莫代尔',
  '牛仔',
  '针织',
  '羽绒/抓绒',
] as const;

export const FIT_PREFERENCE_OPTIONS = [
  '修身显瘦',
  '合身利落',
  '微宽松',
  '宽松/Oversize',
] as const;

export const COLOR_TONE_PREFERENCE_OPTIONS = [
  '黑白灰中性色',
  '大地暖色调',
  '清爽冷色调',
  '低饱和莫兰迪',
  '多巴胺亮色',
] as const;

export const WARMTH_PREFERENCE_OPTIONS = [
  '轻薄透气',
  '四季适中',
  '加厚抗寒',
] as const;

export const STYLE_PREFERENCE_OPTIONS = [
  '韩系温柔',
  '美式复古',
  '港风复古',
  '新中式',
  '亚裔辣妹/ABG',
  '千禧Y2K',
  '森系/文艺',
  '运动休闲',
  '日常通勤',
  '职场干练',
  '极简高级',
  '法式慵懒',
  '学院风',
  '街头工装',
] as const;

export const BUDGET_PREFERENCE_OPTIONS = [
  '百元平价（≤199）',
  '主流性价比（200~499）',
  '轻奢品质（500~999）',
  '不设预算上限',
] as const;

export interface DimensionPreferences {
  fabricMaterials?: string[];
  fitPreference?: string | null;
  colorTones?: string[];
  warmthPreference?: string | null;
  styleTags?: string[];
  budgetRange?: string | null;
}

export interface DimensionRawScore {
  score: number;
  pros: string[];
  cons: string[];
}

export type DimensionRawScoreMap = Record<ScoreDimensionKey, DimensionRawScore>;

export interface ScoreBreakdownItem {
  key: ScoreDimensionKey;
  label: string;
  rank: number; // 1..6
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
const LEGACY_FIVE_KEYS = new Set<string>(['fabric', 'warmth', 'fit', 'appearance', 'value']);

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

export function isValidLegacyFiveRanking(input: unknown): boolean {
  if (!Array.isArray(input) || input.length !== 5) return false;
  const seen = new Set<string>();
  for (const item of input) {
    if (typeof item !== 'string' || !LEGACY_FIVE_KEYS.has(item) || seen.has(item)) {
      return false;
    }
    seen.add(item);
  }
  return seen.size === 5;
}

export function normalizeLegacyPriorityRanking(
  input: unknown,
): { ranking: ScoreDimensionKey[]; isPersonalized: boolean } {
  if (isValidPriorityRanking(input)) {
    return { ranking: [...input], isPersonalized: true };
  }
  if (isValidLegacyFiveRanking(input)) {
    // Preserve legacy 5-dimension user order and append `style` at rank 6.
    return { ranking: [...(input as ScoreDimensionKey[]), 'style'], isPersonalized: true };
  }
  return { ranking: [...DEFAULT_PRIORITY_RANKING], isPersonalized: false };
}

export function resolveRankingOrDefault(
  input: unknown,
): { ranking: ScoreDimensionKey[]; isPersonalized: boolean } {
  return normalizeLegacyPriorityRanking(input);
}

function sanitizeStringChipList(raw: unknown, maxCount: number, maxLen = 24): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cleaned = item.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= maxCount) break;
  }
  return out;
}

function sanitizeOptionalChipText(raw: unknown, maxLen = 24): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
  return cleaned || null;
}

const ALLOWED_FABRIC_SET = new Set<string>(FABRIC_PREFERENCE_OPTIONS);
const ALLOWED_FIT_SET = new Set<string>(FIT_PREFERENCE_OPTIONS);
const ALLOWED_COLOR_TONE_SET = new Set<string>(COLOR_TONE_PREFERENCE_OPTIONS);
const ALLOWED_WARMTH_SET = new Set<string>(WARMTH_PREFERENCE_OPTIONS);
const ALLOWED_BUDGET_SET = new Set<string>(BUDGET_PREFERENCE_OPTIONS);

export function sanitizeDimensionPreferences(input: unknown): DimensionPreferences | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return undefined;
  }
  const obj = input as Record<string, unknown>;
  const rawFabrics = sanitizeStringChipList(obj.fabricMaterials, 9);
  const rawFit = sanitizeOptionalChipText(obj.fitPreference);
  const rawTones = sanitizeStringChipList(obj.colorTones, 6);
  const rawWarmth = sanitizeOptionalChipText(obj.warmthPreference);
  const styleTags = sanitizeStringChipList(obj.styleTags, 12);
  const rawBudget = sanitizeOptionalChipText(obj.budgetRange);

  const fabricMaterials = rawFabrics?.filter(item => ALLOWED_FABRIC_SET.has(item));
  const fitPreference =
    rawFit === null ? null : rawFit && ALLOWED_FIT_SET.has(rawFit) ? rawFit : undefined;
  const colorTones = rawTones?.filter(item => ALLOWED_COLOR_TONE_SET.has(item));
  const warmthPreference =
    rawWarmth === null ? null : rawWarmth && ALLOWED_WARMTH_SET.has(rawWarmth) ? rawWarmth : undefined;
  const budgetRange =
    rawBudget === null ? null : rawBudget && ALLOWED_BUDGET_SET.has(rawBudget) ? rawBudget : undefined;

  const out: DimensionPreferences = {};
  if (fabricMaterials !== undefined) out.fabricMaterials = fabricMaterials;
  if (fitPreference !== undefined) out.fitPreference = fitPreference;
  if (colorTones !== undefined) out.colorTones = colorTones;
  if (warmthPreference !== undefined) out.warmthPreference = warmthPreference;
  if (styleTags !== undefined) out.styleTags = styleTags;
  if (budgetRange !== undefined) out.budgetRange = budgetRange;

  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Maps a 6-dimension ranking to integer percentages summing strictly to 100.
 * When `omitPrice` is true, `value` gets 0% and the remaining 5 weights are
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
    style: 0,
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
      fabric: 20,
      warmth: 20,
      fit: 20,
      appearance: 20,
      style: 20,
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
    style: 0,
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
