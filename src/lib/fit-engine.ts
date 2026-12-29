import type { WardrobeCategory } from './profile-shared';
import type {
  GarmentSizeRow,
  OutfitHarmonyReport,
  ParsedGarmentSpecs,
} from './providers/vlm-analyzer';
import {
  type DimensionPreferences,
  type DimensionRawScoreMap,
  SCORE_DIMENSION_KEYS,
  type ScoreBreakdown,
  type ScoreDimensionKey,
  clampScore,
  computeWeightedScoreBreakdown,
} from './scoring';

export const NO_SUITABLE_SIZE_LABEL = '无合适尺码';

export type FitDimensionKey = 'chest' | 'waist' | 'hip' | 'shoulder' | 'length';
export type FitVerdict = 'fit' | 'tight' | 'loose' | 'risky';

export interface FitDimensionCheck {
  dimension: FitDimensionKey;
  label: string;
  bodyCm: number;
  garmentCm: number;
  easeCm: number;
  verdict: FitVerdict;
  note: string;
}

export interface EvaluatedFitReport {
  schemaVersion: 1;
  stage: 'day3_specs_ready' | 'day4_evaluated';
  recommendedSize: string | null;
  summaryHeadline: string;
  roastWarnings: string[];
  sizeChartReady: boolean;
  isSimulatedData?: boolean;
  estimatedMeasurements?: boolean;
  dimensionChecks: FitDimensionCheck[];
  proportionNote: string | null;
  wardrobeMatchSuggestions: string[];
  styleMemoryHits: string[];
  scoreBreakdown?: ScoreBreakdown;
  directorVerdict?: string | null;
  upgradeTip?: string | null;
  outfitHarmony?: OutfitHarmonyReport | null;
  directorDegraded?: boolean;
}

export interface FitStyleMemory {
  liked: string[];
  avoid: string[];
  priorityRanking?: ScoreDimensionKey[];
  dimensionPreferences?: DimensionPreferences;
}

export interface FitBodyProfileInput {
  heightCm: number;
  weightKg: number;
  chestCm?: number | null;
  waistCm?: number | null;
  hipCm?: number | null;
  shoulderCm?: number | null;
  bodyShape?: string | null;
  skinTone?: string | null;
  styleMemory?: FitStyleMemory | null;
}

export interface FitWardrobeItemInput {
  id: string;
  name: string;
  category: WardrobeCategory;
  color: string;
  fitStyle: string;
  season?: string | null;
  summaryText: string;
}

export interface FitEvaluationOutput {
  fitReport: EvaluatedFitReport;
  wardrobeScore: number;
}

interface EffectiveBodyMeasurements {
  heightCm: number;
  weightKg: number;
  chestCm: number;
  waistCm: number;
  hipCm: number;
  shoulderCm: number;
  estimatedKeys: FitDimensionKey[];
}

interface EaseTarget {
  minWearable: number;
  ideal: number;
  fitMin: number;
  fitMax: number;
  excessive: number;
}

const NEUTRAL_COLOR_TOKENS = [
  '黑',
  '白',
  '灰',
  '米',
  '杏',
  '燕麦',
  '奶',
  '卡其',
  '驼',
  '棕',
  '浅蓝',
  '牛仔',
  '藏青',
  '深蓝',
  '炭',
];

const COMPLEMENTARY_CATEGORIES: Record<WardrobeCategory, WardrobeCategory[]> = {
  top: ['bottom', 'outerwear', 'accessory'],
  bottom: ['top', 'outerwear', 'accessory'],
  outerwear: ['top', 'bottom', 'dress', 'accessory'],
  dress: ['outerwear', 'accessory'],
  accessory: ['top', 'bottom', 'outerwear', 'dress'],
};

const SYNTHETIC_RISK_MATERIALS = [
  '聚酯纤维',
  '聚酯',
  '涤纶',
  'polyester',
  '腈纶',
  'acrylic',
  '锦纶',
  '尼龙',
  'nylon',
  '人造革',
  'pu',
  'faux leather',
];

const SIZE_LABEL_RANK: Record<string, number> = {
  XXS: 1,
  XS: 2,
  S: 3,
  M: 4,
  L: 5,
  XL: 6,
  XXL: 7,
  '2XL': 7,
  XXXL: 8,
  '3XL': 8,
  XXXXL: 9,
  '4XL': 9,
  '5XL': 10,
};

const SILHOUETTE_ZH: Record<string, string> = {
  slim: '修身',
  regular: '常规',
  loose: '宽松',
  oversized: '宽大',
};

const WAISTLINE_ZH: Record<string, string> = {
  high: '高腰',
  mid: '中腰',
  low: '低腰',
  natural: '自然腰线',
};

const LENGTH_ZH: Record<string, string> = {
  cropped: '短款',
  regular: '常规长',
  mid_long: '中长款',
  long: '长款',
};

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function uniquePush(list: string[], value: string, maxLen: number): void {
  const cleaned = value.trim();
  if (!cleaned || list.length >= maxLen) return;
  if (!list.includes(cleaned)) {
    list.push(cleaned);
  }
}

function isNeutralColor(color: string): boolean {
  const lower = color.toLowerCase();
  return NEUTRAL_COLOR_TOKENS.some(token => lower.includes(token));
}

function estimateBodyMeasurements(profile: FitBodyProfileInput): EffectiveBodyMeasurements {
  const heightM = Math.max(1.3, Math.min(2.2, profile.heightCm / 100));
  const bmi = profile.weightKg / (heightM * heightM);
  const bmiOffset = clamp(bmi - 20, -6, 16);
  const heightOffset = clamp(profile.heightCm - 163, -20, 30);
  const shape = profile.bodyShape ?? '';

  let estChest = 84 + bmiOffset * 3.1 + heightOffset * 0.12;
  let estWaist = 66 + bmiOffset * 3.0 + heightOffset * 0.08;
  let estHip = 90 + bmiOffset * 3.0 + heightOffset * 0.1;
  let estShoulder = 38.5 + bmiOffset * 0.65 + heightOffset * 0.12;

  if (shape.includes('梨形')) {
    estHip += 4;
    estWaist -= 1.5;
    estShoulder -= 0.5;
  } else if (shape.includes('苹果')) {
    estWaist += 4;
    estChest += 2;
  } else if (shape.includes('倒三角') || shape.includes('宽肩')) {
    estShoulder += 2.5;
    estChest += 1.5;
    estHip -= 1.5;
  } else if (shape.includes('沙漏')) {
    estChest += 2;
    estHip += 2.5;
    estWaist -= 2;
  }

  const estimatedKeys: FitDimensionKey[] = [];

  const chestCm =
    typeof profile.chestCm === 'number' && Number.isFinite(profile.chestCm)
      ? profile.chestCm
      : (estimatedKeys.push('chest'), round1(clamp(estChest, 68, 150)));
  const waistCm =
    typeof profile.waistCm === 'number' && Number.isFinite(profile.waistCm)
      ? profile.waistCm
      : (estimatedKeys.push('waist'), round1(clamp(estWaist, 50, 140)));
  const hipCm =
    typeof profile.hipCm === 'number' && Number.isFinite(profile.hipCm)
      ? profile.hipCm
      : (estimatedKeys.push('hip'), round1(clamp(estHip, 72, 160)));
  const shoulderCm =
    typeof profile.shoulderCm === 'number' && Number.isFinite(profile.shoulderCm)
      ? profile.shoulderCm
      : (estimatedKeys.push('shoulder'), round1(clamp(estShoulder, 32, 56)));

  return {
    heightCm: profile.heightCm,
    weightKg: profile.weightKg,
    chestCm,
    waistCm,
    hipCm,
    shoulderCm,
    estimatedKeys,
  };
}

function getEaseTarget(
  category: WardrobeCategory,
  silhouette: ParsedGarmentSpecs['silhouette'],
  dim: 'chest' | 'waist' | 'hip' | 'shoulder',
): EaseTarget {
  if (dim === 'chest') {
    if (silhouette === 'slim') return { minWearable: 0, ideal: 4.5, fitMin: 2, fitMax: 8, excessive: 22 };
    if (silhouette === 'loose') return { minWearable: 2, ideal: 14, fitMin: 9, fitMax: 22, excessive: 28 };
    if (silhouette === 'oversized') return { minWearable: 4, ideal: 22, fitMin: 14, fitMax: 30, excessive: 36 };
    return category === 'outerwear'
      ? { minWearable: 2, ideal: 10, fitMin: 6, fitMax: 16, excessive: 26 }
      : { minWearable: 0, ideal: 8, fitMin: 4, fitMax: 13, excessive: 24 };
  }

  if (dim === 'waist') {
    if (category === 'bottom') {
      if (silhouette === 'slim') return { minWearable: 0, ideal: 2, fitMin: 0, fitMax: 4, excessive: 12 };
      if (silhouette === 'loose') return { minWearable: 0, ideal: 5.5, fitMin: 2, fitMax: 9, excessive: 16 };
      if (silhouette === 'oversized') return { minWearable: 0, ideal: 7, fitMin: 3, fitMax: 12, excessive: 18 };
      return { minWearable: 0, ideal: 3.5, fitMin: 1, fitMax: 7, excessive: 14 };
    }
    if (silhouette === 'slim') return { minWearable: 0, ideal: 2.5, fitMin: 0, fitMax: 6, excessive: 14 };
    if (silhouette === 'loose') return { minWearable: 0, ideal: 10, fitMin: 5, fitMax: 18, excessive: 26 };
    if (silhouette === 'oversized') return { minWearable: 0, ideal: 15, fitMin: 8, fitMax: 24, excessive: 32 };
    return { minWearable: 0, ideal: 5, fitMin: 2, fitMax: 10, excessive: 18 };
  }

  if (dim === 'hip') {
    if (silhouette === 'slim') return { minWearable: 1, ideal: 3.5, fitMin: 1, fitMax: 6, excessive: 16 };
    if (silhouette === 'loose') return { minWearable: 2, ideal: 10, fitMin: 6, fitMax: 16, excessive: 24 };
    if (silhouette === 'oversized') return { minWearable: 2, ideal: 14, fitMin: 8, fitMax: 22, excessive: 28 };
    return { minWearable: 1, ideal: 6, fitMin: 3, fitMax: 11, excessive: 20 };
  }

  // shoulder
  if (silhouette === 'slim') return { minWearable: -2, ideal: 0.8, fitMin: -0.5, fitMax: 2.5, excessive: 9 };
  if (silhouette === 'loose' || silhouette === 'oversized') {
    return { minWearable: -1, ideal: 5.5, fitMin: 1.5, fitMax: 12, excessive: 18 };
  }
  return { minWearable: -2, ideal: 2, fitMin: 0, fitMax: 4.5, excessive: 10 };
}

function getRelevantGirthDimensions(
  category: WardrobeCategory,
): Array<'chest' | 'waist' | 'hip' | 'shoulder'> {
  if (category === 'bottom') return ['waist', 'hip'];
  if (category === 'dress') return ['chest', 'waist', 'hip', 'shoulder'];
  if (category === 'top' || category === 'outerwear') return ['chest', 'shoulder'];
  return [];
}

function getDimensionLabel(dim: 'chest' | 'waist' | 'hip' | 'shoulder'): string {
  if (dim === 'chest') return '胸围';
  if (dim === 'waist') return '腰围';
  if (dim === 'hip') return '臀围';
  return '肩宽';
}

function getGarmentDimValue(
  row: GarmentSizeRow,
  dim: 'chest' | 'waist' | 'hip' | 'shoulder',
): number | null {
  if (dim === 'chest') return row.chestCm;
  if (dim === 'waist') return row.waistCm;
  if (dim === 'hip') return row.hipCm;
  return row.shoulderCm;
}

function getBodyDimValue(
  body: EffectiveBodyMeasurements,
  dim: 'chest' | 'waist' | 'hip' | 'shoulder',
): number {
  if (dim === 'chest') return body.chestCm;
  if (dim === 'waist') return body.waistCm;
  if (dim === 'hip') return body.hipCm;
  return body.shoulderCm;
}

function buildDimensionCheck(
  dim: 'chest' | 'waist' | 'hip' | 'shoulder',
  bodyCm: number,
  garmentCm: number,
  target: EaseTarget,
): { check: FitDimensionCheck; isTooTight: boolean; isExcessive: boolean } {
  const easeCm = round1(garmentCm - bodyCm);
  const label = getDimensionLabel(dim);
  const isTooTight = easeCm < target.minWearable;
  const isExcessive = easeCm >= target.excessive;

  let verdict: FitVerdict = 'fit';
  let note = `${label}余量 ${easeCm >= 0 ? `+${easeCm}` : easeCm}cm，贴合度适中`;

  if (isTooTight) {
    verdict = 'tight';
    note = `${label}余量 ${easeCm >= 0 ? `+${easeCm}` : easeCm}cm，明显偏紧甚至卡住`;
  } else if (easeCm < target.fitMin) {
    verdict = 'tight';
    note = `${label}余量 ${easeCm >= 0 ? `+${easeCm}` : easeCm}cm，略偏紧贴身`;
  } else if (isExcessive) {
    verdict = 'risky';
    note = `${label}余量 +${easeCm}cm，明显偏大松垮`;
  } else if (easeCm > target.fitMax) {
    verdict = 'loose';
    note = `${label}余量 +${easeCm}cm，偏宽松留有活动空间`;
  }

  return {
    check: {
      dimension: dim,
      label,
      bodyCm: round1(bodyCm),
      garmentCm: round1(garmentCm),
      easeCm,
      verdict,
      note,
    },
    isTooTight,
    isExcessive,
  };
}

function computeProportionNote(
  specs: ParsedGarmentSpecs,
  body: FitBodyProfileInput | null,
  selectedRow: GarmentSizeRow | null,
): { note: string | null; heightRiskWarning: string | null } {
  const heightCm = body?.heightCm ?? null;
  const pantsLen = selectedRow?.pantsLengthCm ?? null;
  const garmentLen = selectedRow?.garmentLengthCm ?? null;

  if (specs.category === 'bottom' && pantsLen !== null && heightCm !== null) {
    const ratio = pantsLen / heightCm;
    if (ratio >= 0.625) {
      return {
        note: `裤长 ${pantsLen}cm 在你 ${heightCm}cm 身高上预计盖过脚面，配平底鞋可能略拖地`,
        heightRiskWarning:
          heightCm <= 162
            ? `裤长 ${pantsLen}cm 对 ${heightCm}cm 身高偏长，配平底鞋容易压脚面拖地`
            : null,
      };
    }
    if (ratio >= 0.57) {
      return {
        note: `裤长 ${pantsLen}cm 在你 ${heightCm}cm 身高上约至脚踝/鞋面位置，利落百搭`,
        heightRiskWarning: null,
      };
    }
    if (ratio >= 0.46) {
      return {
        note: `裤长 ${pantsLen}cm 在你 ${heightCm}cm 身高上预计为九分/八分露脚踝比例，显高利落`,
        heightRiskWarning: null,
      };
    }
    return {
      note: `裤长 ${pantsLen}cm 在你 ${heightCm}cm 身高上为短裤/五分裤比例，露出腿部比例较多`,
      heightRiskWarning: null,
    };
  }

  if (
    (specs.category === 'top' || specs.category === 'outerwear' || specs.category === 'dress') &&
    garmentLen !== null &&
    heightCm !== null
  ) {
    const ratio = garmentLen / heightCm;
    if ((specs.category === 'outerwear' || specs.category === 'dress') && ratio >= 0.68) {
      return {
        note: `衣长 ${garmentLen}cm 在你 ${heightCm}cm 身高上预计长至小腿肚甚至脚踝上方`,
        heightRiskWarning:
          heightCm <= 162
            ? `衣长 ${garmentLen}cm 对 ${heightCm}cm 小个子严重压身高，建议避雷或改选短款/高腰线`
            : null,
      };
    }
    if (ratio >= 0.58) {
      return {
        note: `衣长 ${garmentLen}cm 在你 ${heightCm}cm 身高上约及膝/过膝位置`,
        heightRiskWarning:
          heightCm <= 158 && specs.category !== 'dress'
            ? `衣长 ${garmentLen}cm 对 ${heightCm}cm 小个子偏长，容易拉低重心`
            : null,
      };
    }
    if (ratio >= 0.4) {
      return {
        note: `衣长 ${garmentLen}cm 在你 ${heightCm}cm 身高上约盖过臀部一半`,
        heightRiskWarning: null,
      };
    }
    return {
      note: `短款衣长 ${garmentLen}cm 在你 ${heightCm}cm 身高上位于腰线附近，利落显高`,
      heightRiskWarning: null,
    };
  }

  // Fallback proportion inference when no exact length number is present
  if (heightCm !== null && specs.category !== 'accessory') {
    if (
      (specs.category === 'outerwear' || specs.category === 'dress') &&
      specs.lengthClass === 'long' &&
      heightCm <= 162
    ) {
      return {
        note: `无精确衣长数字，按视觉判断为${LENGTH_ZH[specs.lengthClass] ?? '长款'}，在 ${heightCm}cm 身高上可能压身高`,
        heightRiskWarning: `长款版型对 ${heightCm}cm 小个子压身高风险较高，买前务必确认具体衣长厘米数`,
      };
    }
    return {
      note: `未提取到具体${specs.category === 'bottom' ? '裤长' : '衣长'}厘米数，当前按视觉『${LENGTH_ZH[specs.lengthClass] ?? '常规'}』估算比例`,
      heightRiskWarning: null,
    };
  }

  return { note: null, heightRiskWarning: null };
}

interface EvaluatedSizeCandidate {
  row: GarmentSizeRow;
  checks: FitDimensionCheck[];
  tooTightCount: number;
  excessiveCount: number;
  weightOutOfRange: boolean;
  score: number;
  isTooTightPrimary: boolean;
}

function evaluateSizeRow(
  row: GarmentSizeRow,
  specs: ParsedGarmentSpecs,
  body: EffectiveBodyMeasurements,
): EvaluatedSizeCandidate {
  const dims = getRelevantGirthDimensions(specs.category);
  const checks: FitDimensionCheck[] = [];
  let tooTightCount = 0;
  let excessiveCount = 0;
  let isTooTightPrimary = false;
  let penalty = 0;

  for (const dim of dims) {
    const garmentCm = getGarmentDimValue(row, dim);
    if (garmentCm === null || !Number.isFinite(garmentCm)) continue;

    const target = getEaseTarget(specs.category, specs.silhouette, dim);
    const bodyCm = getBodyDimValue(body, dim);
    const { check, isTooTight, isExcessive } = buildDimensionCheck(dim, bodyCm, garmentCm, target);
    checks.push(check);

    const isPrimary =
      (specs.category === 'bottom' && (dim === 'waist' || dim === 'hip')) ||
      ((specs.category === 'top' || specs.category === 'outerwear') && dim === 'chest') ||
      (specs.category === 'dress' && (dim === 'chest' || dim === 'waist' || dim === 'hip'));

    if (isTooTight) {
      tooTightCount += 1;
      // Treat any extracted relevant girth (including shoulder on tops/outerwear) below minWearable as disqualifying.
      isTooTightPrimary = true;
      penalty += 100 + Math.abs(check.easeCm - target.minWearable) * (isPrimary ? 12 : 9);
    } else {
      penalty += Math.abs(check.easeCm - target.ideal) * (isPrimary ? 2.2 : 1.0);
    }

    if (isExcessive) {
      excessiveCount += 1;
      penalty += 20;
    }
  }

  let weightOutOfRange = false;
  if (row.recommendedWeightKgRange) {
    const [minKg, maxKg] = row.recommendedWeightKgRange;
    if (body.weightKg >= minKg && body.weightKg <= maxKg) {
      penalty -= checks.length === 0 ? 15 : 4;
    } else {
      weightOutOfRange = true;
      const dist = body.weightKg < minKg ? minKg - body.weightKg : body.weightKg - maxKg;
      penalty += checks.length === 0 ? dist * 3.5 : dist * 1.2;
    }
  }

  // If the size chart row only has weight range (no girths), guard against extreme over/under weight.
  if (checks.length === 0 && row.recommendedWeightKgRange) {
    const [minKg, maxKg] = row.recommendedWeightKgRange;
    if (body.weightKg > maxKg + 4) {
      isTooTightPrimary = true;
      tooTightCount += 1;
    } else if (body.weightKg < minKg - 8) {
      excessiveCount += 1;
    }
  }

  return {
    row,
    checks,
    tooTightCount,
    excessiveCount,
    weightOutOfRange,
    score: penalty,
    isTooTightPrimary,
  };
}

function pickLargestCandidate(
  candidates: EvaluatedSizeCandidate[],
  category: WardrobeCategory,
): EvaluatedSizeCandidate {
  return [...candidates].sort((a, b) => {
    const rankA = SIZE_LABEL_RANK[a.row.size.trim().toUpperCase()] ?? 0;
    const rankB = SIZE_LABEL_RANK[b.row.size.trim().toUpperCase()] ?? 0;
    if (rankA > 0 && rankB > 0 && rankA !== rankB) {
      return rankB - rankA;
    }
    const girthA =
      category === 'bottom'
        ? (a.row.hipCm ?? a.row.waistCm ?? 0)
        : (a.row.chestCm ?? a.row.shoulderCm ?? a.row.hipCm ?? a.row.waistCm ?? 0);
    const girthB =
      category === 'bottom'
        ? (b.row.hipCm ?? b.row.waistCm ?? 0)
        : (b.row.chestCm ?? b.row.shoulderCm ?? b.row.hipCm ?? b.row.waistCm ?? 0);
    if (girthA !== girthB) return girthB - girthA;
    return 0;
  })[0]!;
}

function selectBestSize(
  specs: ParsedGarmentSpecs,
  body: EffectiveBodyMeasurements,
): {
  recommendedSize: string | null;
  selectedRow: GarmentSizeRow | null;
  checks: FitDimensionCheck[];
  headline: string;
  sizeWarnings: string[];
  usedEstimatedRelevantMeasurement: boolean;
} {
  const sizeWarnings: string[] = [];
  const relevantDims = getRelevantGirthDimensions(specs.category);
  const usedEstimatedRelevantMeasurement = relevantDims.some(dim =>
    body.estimatedKeys.includes(dim),
  );

  if (relevantDims.length === 0) {
    return {
      recommendedSize: null,
      selectedRow: null,
      checks: [],
      headline: '配饰类单品无需按胸腰臀选码，可重点参考风格与衣橱百搭分',
      sizeWarnings,
      usedEstimatedRelevantMeasurement: false,
    };
  }

  const candidates = specs.sizeChart.map(row => evaluateSizeRow(row, specs, body));
  if (candidates.length === 0) {
    return {
      recommendedSize: null,
      selectedRow: null,
      checks: [],
      headline: '当前未提取到有效尺码行，暂不推荐具体码数',
      sizeWarnings,
      usedEstimatedRelevantMeasurement: false,
    };
  }

  // If no row contains ANY relevant girth check or weight range, refuse to blindly guess the first row.
  const hasAnyMeasureOrWeight = candidates.some(
    c => c.checks.length > 0 || c.row.recommendedWeightKgRange !== null,
  );
  if (!hasAnyMeasureOrWeight) {
    const largest = pickLargestCandidate(candidates, specs.category);
    uniquePush(sizeWarnings, '尺码表缺少胸围/腰围/臀围等关键围度及建议体重，无法可靠选码', 8);
    return {
      recommendedSize: null,
      selectedRow: largest.row,
      checks: [],
      headline: '尺码表缺少关键围度数据，暂不盲推码数',
      sizeWarnings,
      usedEstimatedRelevantMeasurement: false,
    };
  }

  const viable = candidates.filter(c => !c.isTooTightPrimary);
  const largestCandidate = pickLargestCandidate(candidates, specs.category);

  if (viable.length === 0) {
    // User explicitly requested '无合适尺码' when exceeding the largest available size.
    const tightDetails = largestCandidate.checks
      .filter(c => c.verdict === 'tight')
      .map(c => `${c.label}余量 ${c.easeCm >= 0 ? `+${c.easeCm}` : c.easeCm}cm`)
      .join('、');

    const warningText = tightDetails
      ? `即使最大码 ${largestCandidate.row.size} 仍偏紧（${tightDetails}），强行购买容易卡住勒肉，建议直接放弃`
      : `当前体重 ${body.weightKg}kg 超出最大码 ${largestCandidate.row.size} 建议范围，建议放弃或换宽版款`;

    uniquePush(sizeWarnings, warningText, 8);

    return {
      recommendedSize: NO_SUITABLE_SIZE_LABEL,
      selectedRow: largestCandidate.row,
      checks: largestCandidate.checks,
      headline: `无合适尺码：最大码 ${largestCandidate.row.size} 仍偏紧，建议放弃`,
      sizeWarnings,
      usedEstimatedRelevantMeasurement,
    };
  }

  viable.sort((a, b) => a.score - b.score);
  const best = viable[0]!;

  if (best.excessiveCount > 0) {
    uniquePush(
      sizeWarnings,
      `即使最小可穿码 ${best.row.size} 也明显偏大松垮，上身可能显臃肿压比例`,
      8,
    );
  }

  // Detect hip/chest-driven upsize on bottoms/dresses (e.g. pear shape where smaller size fits waist but fails hip)
  if (specs.category === 'bottom' || specs.category === 'dress') {
    const hipCheck = best.checks.find(c => c.dimension === 'hip');
    const waistCheck = best.checks.find(c => c.dimension === 'waist');
    const skippedSmallerForHip = candidates.some(cand => {
      if (cand === best || !cand.isTooTightPrimary) return false;
      const candHip = cand.checks.find(c => c.dimension === 'hip');
      const candWaist = cand.checks.find(c => c.dimension === 'waist');
      return (
        candHip !== undefined &&
        candHip.verdict === 'tight' &&
        candWaist !== undefined &&
        candWaist.easeCm >= 0 &&
        candWaist.easeCm < (waistCheck?.easeCm ?? 0)
      );
    });
    if (skippedSmallerForHip && waistCheck && waistCheck.easeCm >= 4 && hipCheck) {
      uniquePush(
        sizeWarnings,
        `为迁就臀围选 ${best.row.size} 码，腰部约有 +${waistCheck.easeCm}cm 余量，可能需要系腰带或收腰扣`,
        8,
      );
    }
  }

  const primaryCheck =
    best.checks.find(c =>
      specs.category === 'bottom' ? c.dimension === 'waist' : c.dimension === 'chest',
    ) ?? best.checks[0];

  const estimateSuffix = usedEstimatedRelevantMeasurement
    ? '（基于身高体重估算围度，补充净胸/腰/臀围后更精准）'
    : '';

  if (usedEstimatedRelevantMeasurement) {
    uniquePush(
      sizeWarnings,
      '当前部分围度按身高体重估算，补充净胸围/腰围/臀围后选码更准确',
      8,
    );
  }

  const headline = primaryCheck
    ? `推荐 ${best.row.size} 码 · ${primaryCheck.label}余量 ${primaryCheck.easeCm >= 0 ? `+${primaryCheck.easeCm}` : primaryCheck.easeCm}cm${estimateSuffix}`
    : `推荐 ${best.row.size} 码${estimateSuffix}`;

  return {
    recommendedSize: best.row.size,
    selectedRow: best.row,
    checks: best.checks,
    headline,
    sizeWarnings,
    usedEstimatedRelevantMeasurement,
  };
}

function collectRoastAndMemory(
  specs: ParsedGarmentSpecs,
  body: FitBodyProfileInput | null,
  heightRiskWarning: string | null,
  sizeWarnings: string[],
): { roastWarnings: string[]; styleMemoryHits: string[] } {
  const roastWarnings: string[] = [];
  const styleMemoryHits: string[] = [];

  for (const w of sizeWarnings) {
    uniquePush(roastWarnings, w, 8);
  }
  if (heightRiskWarning) {
    uniquePush(roastWarnings, heightRiskWarning, 8);
  }

  const fabricNormalizedTokens = specs.fabricComposition.flatMap(f => {
    const m = f.material.toLowerCase();
    const tokens = [f.material];
    if (m.includes('polyester') || m.includes('聚酯') || m.includes('涤纶')) {
      tokens.push('聚酯纤维', '涤纶');
    }
    if (m.includes('nylon') || m.includes('锦纶') || m.includes('尼龙')) {
      tokens.push('锦纶', '尼龙');
    }
    return tokens;
  });

  const searchableText = [
    specs.garmentName,
    specs.subCategory,
    specs.primaryColor,
    ...specs.secondaryColors,
    specs.silhouette,
    SILHOUETTE_ZH[specs.silhouette] ?? '',
    specs.lengthClass,
    LENGTH_ZH[specs.lengthClass] ?? '',
    specs.neckline ?? '',
    specs.sleeveStyle ?? '',
    specs.waistline ?? '',
    specs.waistline ? WAISTLINE_ZH[specs.waistline] ?? '' : '',
    specs.fabricFeelSummary,
    ...fabricNormalizedTokens,
    ...specs.craftHighlights,
    ...specs.riskHintsFromVisual,
  ]
    .join(' ')
    .toLowerCase();

  // Fabric composition traps
  for (const fab of specs.fabricComposition) {
    const matLower = fab.material.toLowerCase();
    const isSynthetic = SYNTHETIC_RISK_MATERIALS.some(token => matLower.includes(token));
    if (isSynthetic && (fab.percentage === null || fab.percentage >= 65)) {
      const pctText = fab.percentage !== null ? ` ${fab.percentage}%` : '';
      uniquePush(
        roastWarnings,
        `高比例${fab.material}${pctText}透气性一般，易闷汗、起静电或起球显廉价`,
        8,
      );
    }
    if ((matLower.includes('亚麻') || matLower.includes('苎麻')) && (fab.percentage ?? 0) >= 40) {
      uniquePush(
        roastWarnings,
        `含 ${fab.material}${fab.percentage !== null ? ` ${fab.percentage}%` : ''}，上身易起皱需勤熨烫打理`,
        8,
      );
    }
  }

  // Body-shape specific roasts
  const shape = body?.bodyShape ?? '';
  const hasDropShoulder =
    searchableText.includes('落肩') ||
    searchableText.includes('泡泡袖') ||
    searchableText.includes('垫肩');
  if (hasDropShoulder) {
    if (
      shape.includes('倒三角') ||
      shape.includes('宽肩') ||
      (typeof body?.shoulderCm === 'number' && body.shoulderCm >= 41)
    ) {
      uniquePush(
        roastWarnings,
        '落肩/泡泡袖设计会进一步放大宽肩视觉，容易显得上身壮实',
        8,
      );
    } else {
      uniquePush(
        roastWarnings,
        '含落肩/泡泡袖元素，宽肩或骨架偏大穿容易显壮',
        8,
      );
    }
  }

  if (
    body &&
    body.heightCm <= 160 &&
    (specs.silhouette === 'oversized' || specs.silhouette === 'loose') &&
    (specs.lengthClass === 'mid_long' || specs.lengthClass === 'long')
  ) {
    uniquePush(
      roastWarnings,
      `宽大廓形叠加偏长版型，容易把 ${body.heightCm}cm 身材压成五五分`,
      8,
    );
  }

  if (shape.includes('梨形') && specs.category === 'bottom') {
    if (specs.waistline === 'low' || specs.silhouette === 'slim') {
      uniquePush(
        roastWarnings,
        '低腰或紧身下装容易暴露假胯宽，梨形身材建议优先高腰直筒/阔腿/A字版型',
        8,
      );
    }
  }

  if (
    shape.includes('苹果') &&
    (specs.category === 'top' || specs.category === 'dress') &&
    specs.silhouette === 'slim'
  ) {
    uniquePush(
      roastWarnings,
      '修身贴腰款容易突出腰腹轮廓，苹果型建议选略宽松且有垂感的版型',
      8,
    );
  }

  // Keep VLM visual hints after deterministic high-priority roasts
  for (const hint of specs.riskHintsFromVisual) {
    uniquePush(roastWarnings, hint, 8);
  }

  // Historical style memory matching (avoid & liked)
  const memory = body?.styleMemory;
  if (memory) {
    for (const term of memory.avoid) {
      const normalized = term.trim().toLowerCase();
      if (!normalized) continue;
      if (searchableText.includes(normalized)) {
        uniquePush(styleMemoryHits, `命中你历史避雷：『${term}』`, 6);
        uniquePush(roastWarnings, `历史雷区提醒：该单品命中你曾避雷的『${term}』`, 8);
      }
    }
    for (const term of memory.liked) {
      const normalized = term.trim().toLowerCase();
      if (!normalized) continue;
      if (searchableText.includes(normalized)) {
        uniquePush(styleMemoryHits, `契合你收藏偏好：『${term}』`, 6);
      }
    }
  }

  return { roastWarnings, styleMemoryHits };
}

function evaluateWardrobeMatch(
  specs: ParsedGarmentSpecs,
  wardrobe: FitWardrobeItemInput[],
): { wardrobeScore: number; suggestions: string[] } {
  if (wardrobe.length === 0) {
    const base = isNeutralColor(specs.primaryColor) ? 62 : 52;
    return {
      wardrobeScore: base,
      suggestions: ['去「个人记忆库」添加 3~5 件常穿主力单品，即可解锁真实衣橱搭配方案'],
    };
  }

  const targetCats = COMPLEMENTARY_CATEGORIES[specs.category] ?? [];
  const garmentNeutral = isNeutralColor(specs.primaryColor);
  const scoredMatches: Array<{ item: FitWardrobeItemInput; pts: number; reason: string }> = [];

  for (const item of wardrobe) {
    if (!targetCats.includes(item.category)) continue;

    let pts = 18;
    let reason = '色系与品类基础协调';
    const itemNeutral = isNeutralColor(item.color);
    const itemText = `${item.name} ${item.fitStyle} ${item.summaryText}`.toLowerCase();

    if (garmentNeutral || itemNeutral) {
      pts += 16;
      reason = '中性色耐看百搭，日常通勤好驾驭';
    } else if (item.color === specs.primaryColor) {
      pts += 10;
      reason = '同色系呼应显高级';
    }

    // Silhouette & proportion synergy bonus
    if (
      specs.category === 'top' &&
      item.category === 'bottom' &&
      (specs.lengthClass === 'cropped' || specs.silhouette === 'slim') &&
      (itemText.includes('高腰') || itemText.includes('直筒') || itemText.includes('阔腿'))
    ) {
      pts += 14;
      reason = '上短下高、松紧平衡，优化腿长比例';
    } else if (
      specs.category === 'bottom' &&
      item.category === 'top' &&
      (specs.waistline === 'high' || specs.silhouette === 'loose') &&
      (itemText.includes('短') || itemText.includes('修身') || itemText.includes('针织'))
    ) {
      pts += 14;
      reason = '上紧下松/高腰显比例，日常不出错';
    } else if (
      (specs.category === 'outerwear' && item.category === 'dress') ||
      (specs.category === 'dress' && item.category === 'outerwear')
    ) {
      pts += 10;
      reason = '内外叠穿层次分明，提升穿着率';
    }

    scoredMatches.push({ item, pts, reason });
  }

  scoredMatches.sort((a, b) => b.pts - a.pts);

  if (scoredMatches.length === 0) {
    const score = clamp(garmentNeutral ? 56 : 46, 0, 100);
    return {
      wardrobeScore: score,
      suggestions: ['你当前衣橱暂无可直接互补搭配的品类，买前留意是否需要额外配套购入'],
    };
  }

  const topTwo = scoredMatches.slice(0, 2);
  const bestPts = topTwo[0]!.pts;
  const multiMatchBonus = Math.min(20, (scoredMatches.length - 1) * 7);
  const versatileBonus = garmentNeutral ? 8 : 0;
  const wardrobeScore = clamp(Math.round(36 + bestPts + multiMatchBonus + versatileBonus), 0, 100);

  const suggestions = scoredMatches
    .slice(0, 3)
    .map(m => `可搭配你衣橱里的『${m.item.name}』——${m.reason}`);

  return { wardrobeScore, suggestions };
}

function buildHeuristicDimensionScores(
  specs: ParsedGarmentSpecs,
  bodyProfile: FitBodyProfileInput | null,
  wardrobeScoreLegacy: number,
  roastWarnings: string[],
  dimensionChecks: FitDimensionCheck[],
  recommendedSize: string | null,
  priceCny: number | null,
): DimensionRawScoreMap {
  const fabricText = [
    specs.fabricFeelSummary,
    ...specs.fabricComposition.map(f => `${f.material}${f.percentage ?? ''}%`),
    ...specs.craftHighlights,
    ...specs.riskHintsFromVisual,
    specs.garmentName,
    specs.subCategory,
  ]
    .join(' ')
    .toLowerCase();

  const prefs = bodyProfile?.styleMemory?.dimensionPreferences;

  // 1. Fabric (comfort & care)
  let fabricScore = 70;
  const fabricPros: string[] = [];
  const fabricCons: string[] = [];
  const naturalMatch = /(棉|真丝|桑蚕丝|亚麻|羊毛|羊绒|天丝|莱赛尔|莫代尔)/.exec(fabricText);
  const syntheticHeavy = specs.fabricComposition.some(
    f =>
      SYNTHETIC_RISK_MATERIALS.some(tok => f.material.toLowerCase().includes(tok)) &&
      (f.percentage ?? 0) >= 60,
  );
  if (naturalMatch) {
    fabricScore += 16;
    fabricPros.push(`含「${naturalMatch[1]}」成分，贴身亲肤透气性较好`);
  }
  if (prefs?.fabricMaterials?.length) {
    const hitMat = prefs.fabricMaterials.find(mat => {
      if (mat === '纯棉') {
        const hasCottonComp = specs.fabricComposition.some(
          f => f.material.includes('棉') && !f.material.includes('涤') && (f.percentage === null || f.percentage >= 50),
        );
        return hasCottonComp || fabricText.includes('纯棉') || fabricText.includes('全棉');
      }
      return mat.split('/').some(token => token && fabricText.includes(token.toLowerCase()));
    });
    if (hitMat) {
      fabricScore += 10;
      fabricPros.push(`命中你偏爱的面料「${hitMat}」`);
    } else if (specs.fabricComposition.length > 0) {
      fabricScore -= 6;
      fabricCons.push(`未命中你偏爱的面料（${prefs.fabricMaterials.slice(0, 2).join('、')}）`);
    }
  }
  if (fabricText.includes('垂') || fabricText.includes('抗皱') || fabricText.includes('挺括')) {
    fabricScore += 7;
    fabricPros.push('面料有垂感/挺括度，日常打理更省心');
  }
  if (syntheticHeavy || fabricText.includes('易起球') || fabricText.includes('闷汗')) {
    fabricScore -= 18;
    fabricCons.push('化纤占比偏高，存在闷汗或起球风险');
  }
  if (fabricText.includes('缩水') || fabricText.includes('不易清洗') || fabricText.includes('干洗')) {
    fabricScore -= 8;
    fabricCons.push('洗护要求较高，需留意缩水或打理成本');
  }
  if (fabricPros.length === 0) fabricPros.push('基础质感中规中矩，日常穿着可接受');

  // 2. Warmth
  let warmthScore = 60;
  const warmthPros: string[] = [];
  const warmthCons: string[] = [];
  if (/(羽绒|羊绒|毛呢|加厚|摇粒绒|羊羔|棉服|大衣)/.test(fabricText)) {
    warmthScore = 88;
    warmthPros.push('厚实锁温属性强，适合深秋/冬季保暖');
  } else if (/(羊毛|针织|毛衣|卫衣|风衣|西装|牛仔|长袖)/.test(fabricText)) {
    warmthScore = 72;
    warmthPros.push('适中厚薄，春秋单穿或冬季叠穿都顺手');
  } else if (/(真丝|亚麻|薄|雪纺|短袖|无袖|背心|吊带)/.test(fabricText)) {
    warmthScore = 44;
    warmthCons.push('偏轻薄透气，低温天气保暖力不足');
  }
  if (specs.category === 'outerwear') {
    warmthScore += 6;
    warmthPros.push('外套结构具备外层防风叠穿优势');
  }
  if (prefs?.warmthPreference) {
    if (prefs.warmthPreference === '加厚抗寒') {
      if (warmthScore >= 80) {
        warmthScore += 8;
        warmthPros.push('契合你「加厚抗寒」的保暖偏好');
      } else if (warmthScore < 60) {
        warmthScore -= 10;
        warmthCons.push('偏轻薄，低于你「加厚抗寒」的保暖预期');
      }
    } else if (prefs.warmthPreference === '轻薄透气') {
      if (warmthScore <= 55) {
        warmthScore = 82;
        warmthPros.push('轻薄透气属性契合你的穿着偏好');
      } else if (warmthScore >= 85) {
        warmthScore -= 12;
        warmthCons.push('厚重保暖款，与你「轻薄透气」偏好相反');
      }
    } else if (prefs.warmthPreference === '四季适中' && warmthScore >= 65 && warmthScore <= 80) {
      warmthScore += 8;
      warmthPros.push('适中厚薄，契合你「四季适中」偏好');
    }
  }
  if (warmthPros.length === 0 && warmthCons.length === 0) {
    warmthPros.push('常规四季过渡厚薄，按场景叠穿即可');
  }

  // 3. Fit / silhouette
  let fitScore = 72;
  const fitPros: string[] = [];
  const fitCons: string[] = [];
  if (recommendedSize === NO_SUITABLE_SIZE_LABEL) {
    fitScore -= 30;
    fitCons.push('当前尺码表无理想余量档位，极易买错码');
  } else if (recommendedSize) {
    const tightCount = dimensionChecks.filter(c => c.verdict === 'tight' || c.verdict === 'risky').length;
    if (tightCount === 0) {
      fitScore += 14;
      fitPros.push(`推荐 ${recommendedSize} 码，关键围度余量稳妥`);
    } else {
      fitScore -= tightCount * 8;
      fitCons.push(`${recommendedSize} 码仍有 ${tightCount} 处围度偏紧/偏风险`);
    }
  } else {
    fitCons.push('未提供尺码表，仅按版型特征做保守评估');
  }
  if (specs.silhouette === 'regular' || specs.waistline === 'high') {
    fitScore += 8;
    fitPros.push('常规/高腰剪裁容错率高，容易穿出利落比例');
  }
  if (roastWarnings.some(w => /显壮|显宽|压个子|显胖|显矮/.test(w))) {
    fitScore -= 14;
    fitCons.push('触发身型避雷提醒，上身有显壮/压个子风险');
  }
  if (prefs?.fitPreference) {
    const wantsLoose = /宽松|oversize/i.test(prefs.fitPreference);
    const wantsSlim = /修身/.test(prefs.fitPreference);
    if (wantsLoose && (specs.silhouette === 'loose' || specs.silhouette === 'oversized')) {
      fitScore += 10;
      fitPros.push(`契合你「${prefs.fitPreference}」的版型偏好`);
    } else if (wantsLoose && specs.silhouette === 'slim') {
      fitScore -= 10;
      fitCons.push(`偏修身剪裁，与你「${prefs.fitPreference}」偏好不符`);
    } else if (wantsSlim && specs.silhouette === 'slim') {
      fitScore += 10;
      fitPros.push(`契合你「${prefs.fitPreference}」的修身偏好`);
    } else if (wantsSlim && (specs.silhouette === 'loose' || specs.silhouette === 'oversized')) {
      fitScore -= 10;
      fitCons.push(`偏宽松版型，与你「${prefs.fitPreference}」偏好不符`);
    } else if (prefs.fitPreference === '合身利落' && specs.silhouette === 'regular') {
      fitScore += 8;
      fitPros.push('常规合身剪裁，符合你的版型偏好');
    }
  }
  if (fitPros.length === 0 && fitScore >= 65) fitPros.push('版型基础耐穿，日常容错度尚可');

  // 4. Appearance (color / style / skinTone / wardrobe harmony)
  let appearanceScore = clampScore(Math.round(wardrobeScoreLegacy * 0.7 + 20));
  const appearancePros: string[] = [];
  const appearanceCons: string[] = [];
  const neutral = isNeutralColor(specs.primaryColor);
  if (neutral) {
    appearanceScore += 6;
    appearancePros.push(`「${specs.primaryColor}」属耐看中性色，通勤与日常都好搭`);
  } else if (/(荧光|亮|玫红|电光)/.test(specs.primaryColor)) {
    appearanceScore -= 14;
    appearanceCons.push(`「${specs.primaryColor}」饱和度偏高，挑肤色且搭配门槛高`);
  }
  const skin = bodyProfile?.skinTone ?? '';
  if (skin.includes('暖') && /(米|杏|驼|棕|卡其|焦糖|奶)/.test(specs.primaryColor)) {
    appearanceScore += 8;
    appearancePros.push(`暖调色系与你的「${skin}」契合度高，更显气色`);
  } else if (skin.includes('冷') && /(黑|白|灰|蓝|藏青|炭)/.test(specs.primaryColor)) {
    appearanceScore += 8;
    appearancePros.push(`清爽冷中性色衬托你的「${skin}」，显白干净`);
  }
  if (prefs?.colorTones?.length) {
    const color = specs.primaryColor;
    const hitTone = prefs.colorTones.find(tone => {
      if (tone === '黑白灰中性色') return /(黑|白|灰|炭|银)/.test(color);
      if (tone === '大地暖色调') return /(米|杏|驼|棕|卡其|焦糖|燕麦|奶|褐|棕)/.test(color);
      if (tone === '清爽冷色调') return /(蓝|藏青|靛|绿|紫|冰|灰)/.test(color);
      if (tone === '低饱和莫兰迪') return /(雾|烟|豆沙|莫兰迪|灰粉|灰绿|米灰|浅)/.test(color);
      if (tone === '多巴胺亮色') return /(红|黄|橙|亮|粉|桃|玫|电光|翠|宝蓝)/.test(color);
      return false;
    });
    if (hitTone) {
      appearanceScore += 10;
      appearancePros.push(`命中你偏爱的「${hitTone}」`);
    } else {
      appearanceScore -= 6;
      appearanceCons.push(`主色「${color}」不在你偏爱的色调内`);
    }
  }
  if (appearancePros.length === 0) appearancePros.push(`主色「${specs.primaryColor}」辨识度适中`);

  // 5. Personal Style (vibe & occasion)
  let styleScore = 70;
  const stylePros: string[] = [];
  const styleCons: string[] = [];
  const fullGarmentText = [
    specs.garmentName,
    specs.subCategory,
    specs.silhouette,
    specs.fabricFeelSummary,
    ...specs.craftHighlights,
  ]
    .join(' ')
    .toLowerCase();
  if (prefs?.styleTags?.length) {
    const hitStyle = prefs.styleTags.find(tag => {
      if (fullGarmentText.includes(tag.toLowerCase())) return true;
      if (/韩系/.test(tag)) return /(针织|温柔|米|杏|奶|开衫|宽松|直筒|百褶)/.test(fullGarmentText);
      if (/美式/.test(tag)) return /(牛仔|卫衣|棒球|格子|工装|复古|夹克|oversized)/.test(fullGarmentText);
      if (/港风/.test(tag)) return /(复古|西装|牛仔|廓形|衬衣|衬衫|红|黑)/.test(fullGarmentText);
      if (/新中式|中式/.test(tag)) return /(盘扣|立领|国风|真丝|提花|刺绣|亚麻|新中式)/.test(fullGarmentText);
      if (/亚裔|abg/i.test(tag)) return /(修身|短款|cropped|slim|吊带|包臀|高腰)/.test(fullGarmentText);
      if (/千禧|y2k/i.test(tag)) return /(短款|低腰|印花|拉链|金属|亮|修身)/.test(fullGarmentText);
      if (/森系|文艺/.test(tag)) return /(棉|亚麻|宽松|格纹|碎花|长裙|燕麦|卡其)/.test(fullGarmentText);
      if (/运动/.test(tag)) return /(运动|卫衣|卫裤|速干|冲锋衣|连帽|抓绒|尼龙)/.test(fullGarmentText);
      if (/职场|通勤/.test(tag)) return /(西装|风衣|衬衫|大衣|直筒|阔腿|挺括|垂感|利落)/.test(fullGarmentText);
      if (/极简/.test(tag)) return /(纯色|基础|利落|黑|白|灰|米|驼|垂感)/.test(fullGarmentText);
      if (/法式/.test(tag)) return /(方领|v领|碎花|茶歇|针织|温柔|泡泡袖)/.test(fullGarmentText);
      if (/学院/.test(tag)) return /(针织|格纹|百褶|毛衣|马甲|衬衫|polo)/.test(fullGarmentText);
      if (/街头|工装/.test(tag)) return /(工装|阔腿|oversized|牛仔|夹克|连帽|多口袋)/.test(fullGarmentText);
      return false;
    });
    if (hitStyle) {
      styleScore = 88;
      stylePros.push(`气质契合你偏好的「${hitStyle}」风格`);
    } else {
      styleScore = 58;
      styleCons.push(`未明显命中你偏好的风格（${prefs.styleTags.slice(0, 2).join('、')}）`);
    }
  } else {
    stylePros.push('未设定具体风格标签，按日常百搭度中性打分');
  }

  // 5. Value (price / practicality)
  let valueScore = 68;
  const valuePros: string[] = [];
  const valueCons: string[] = [];
  if (priceCny && priceCny > 0) {
    const qualityBoost = naturalMatch ? 12 : syntheticHeavy ? -12 : 0;
    if (priceCny <= 149) {
      valueScore = 84 + qualityBoost;
      valuePros.push(`¥${priceCny} 价格亲民，试错成本低`);
    } else if (priceCny <= 399) {
      valueScore = 76 + qualityBoost;
      valuePros.push(`¥${priceCny} 属主流合理价位，结合面料可评估长期穿戴率`);
    } else if (priceCny <= 899) {
      valueScore = 64 + qualityBoost;
      if (syntheticHeavy) {
        valueCons.push(`¥${priceCny} 价位偏高，但高化纤面料性价比偏弱`);
      } else {
        valuePros.push(`¥${priceCny} 中高价位，更看重版型质感与高频实穿`);
      }
    } else {
      valueScore = 52 + qualityBoost;
      valueCons.push(`¥${priceCny} 单价较高，建议确认衣橱高频搭配率后再入手`);
    }
    if (prefs?.budgetRange) {
      if (prefs.budgetRange === '百元平价（≤199）') {
        if (priceCny <= 199) {
          valueScore += 10;
          valuePros.push('符合你「百元平价」的心理价位');
        } else {
          valueScore -= 14;
          valueCons.push(`¥${priceCny} 超出你设定的「百元平价（≤199）」预算`);
        }
      } else if (prefs.budgetRange === '主流性价比（200~499）') {
        if (priceCny >= 150 && priceCny <= 499) {
          valueScore += 8;
          valuePros.push('落在你「主流性价比（200~499）」预算内');
        } else if (priceCny > 499) {
          valueScore -= 12;
          valueCons.push(`¥${priceCny} 超出你设定的「200~499」预算`);
        }
      } else if (prefs.budgetRange === '轻奢品质（500~999）') {
        if (priceCny <= 999) {
          valueScore += 8;
          valuePros.push('落在你「轻奢品质（500~999）」预算内');
        } else {
          valueScore -= 10;
          valueCons.push(`¥${priceCny} 超出你设定的「500~999」预算`);
        }
      } else if (prefs.budgetRange === '不设预算上限') {
        valueScore = Math.max(valueScore, 76);
        valuePros.push('你已设定「不设预算上限」，更看重品质与喜欢程度');
      }
    }
  } else {
    valueCons.push('本次未填写价格，暂不计入最终加权分');
  }

  return {
    fabric: { score: clampScore(fabricScore), pros: fabricPros, cons: fabricCons },
    warmth: { score: clampScore(warmthScore), pros: warmthPros, cons: warmthCons },
    fit: { score: clampScore(fitScore), pros: fitPros, cons: fitCons },
    appearance: {
      score: clampScore(appearanceScore),
      pros: appearancePros,
      cons: appearanceCons,
    },
    style: { score: clampScore(styleScore), pros: stylePros, cons: styleCons },
    value: { score: clampScore(valueScore), pros: valuePros, cons: valueCons },
  };
}

export function evaluateGarmentFit(
  specs: ParsedGarmentSpecs,
  bodyProfile: FitBodyProfileInput | null,
  wardrobeItems: FitWardrobeItemInput[],
  options?: { priceCny?: number | null; forceHeuristicValue?: boolean },
): FitEvaluationOutput {
  const isSimulated =
    specs.analyzerMeta.provider === 'mock' || specs.sizeChartSource === 'mock_from_chart';
  const sizeChartReady =
    (specs.sizeChartSource === 'ocr_from_chart' || specs.sizeChartSource === 'mock_from_chart') &&
    specs.sizeChart.length > 0;

  let recommendedSize: string | null = null;
  let selectedRow: GarmentSizeRow | null = null;
  let dimensionChecks: FitDimensionCheck[] = [];
  let summaryHeadline = '';
  let sizeWarnings: string[] = [];
  let estimatedMeasurements = false;

  if (!bodyProfile) {
    summaryHeadline = '填写身高体重档案后，即可解锁厘米级选码与身材避雷测算';
  } else if (!sizeChartReady) {
    summaryHeadline =
      specs.sizeChartSource === 'chart_uploaded_unrecognized'
        ? '已传尺码图但未识别出有效尺码行，暂不瞎猜码数；以下为版型/面料/衣橱体检'
        : '本次未上传尺码表，暂不瞎猜具体码数；以下为版型/面料/衣橱体检';
  } else {
    const effectiveBody = estimateBodyMeasurements(bodyProfile);
    const sizeDecision = selectBestSize(specs, effectiveBody);
    estimatedMeasurements = sizeDecision.usedEstimatedRelevantMeasurement;
    recommendedSize = sizeDecision.recommendedSize;
    selectedRow = sizeDecision.selectedRow;
    dimensionChecks = sizeDecision.checks;
    summaryHeadline = sizeDecision.headline;
    sizeWarnings = sizeDecision.sizeWarnings;
  }

  const { note: proportionNote, heightRiskWarning } = computeProportionNote(
    specs,
    bodyProfile,
    selectedRow,
  );
  const { roastWarnings, styleMemoryHits } = collectRoastAndMemory(
    specs,
    bodyProfile,
    heightRiskWarning,
    sizeWarnings,
  );
  const { wardrobeScore: legacyWardrobeScore, suggestions: wardrobeMatchSuggestions } =
    evaluateWardrobeMatch(specs, wardrobeItems);

  const normalizedPrice =
    typeof options?.priceCny === 'number' && Number.isFinite(options.priceCny) && options.priceCny > 0
      ? options.priceCny
      : null;

  const heuristicScores = buildHeuristicDimensionScores(
    specs,
    bodyProfile,
    legacyWardrobeScore,
    roastWarnings,
    dimensionChecks,
    recommendedSize,
    normalizedPrice,
  );

  // Merge Stage 2 Fashion Director 6-dimension scores over deterministic heuristics when available.
  // When price changed on a cached record or price is omitted, always recompute `value` deterministically.
  // In mock mode, keep `appearance` responsive to live wardrobe updates on cache hits.
  const mergedDimensionScores = {} as DimensionRawScoreMap;
  const isMockSpecs = specs.analyzerMeta.provider === 'mock';
  for (const key of SCORE_DIMENSION_KEYS) {
    const vlmEntry = specs.dimensionScores?.[key];
    const shouldUseHeuristicForValue =
      key === 'value' && (options?.forceHeuristicValue === true || normalizedPrice === null);
    const shouldUseHeuristicForAppearance = key === 'appearance' && isMockSpecs;
    if (
      !shouldUseHeuristicForValue &&
      !shouldUseHeuristicForAppearance &&
      vlmEntry &&
      Number.isFinite(vlmEntry.score)
    ) {
      mergedDimensionScores[key] = {
        score: clampScore(vlmEntry.score),
        pros: vlmEntry.pros.length > 0 ? vlmEntry.pros : heuristicScores[key].pros,
        cons: vlmEntry.cons.length > 0 ? vlmEntry.cons : heuristicScores[key].cons,
      };
    } else {
      mergedDimensionScores[key] = heuristicScores[key];
    }
  }

  const scoreBreakdown = computeWeightedScoreBreakdown(
    mergedDimensionScores,
    bodyProfile?.styleMemory?.priorityRanking,
    { omitPrice: normalizedPrice === null },
  );

  return {
    fitReport: {
      schemaVersion: 1,
      stage: 'day4_evaluated',
      recommendedSize,
      summaryHeadline,
      roastWarnings,
      sizeChartReady,
      ...(isSimulated ? { isSimulatedData: true } : {}),
      ...(estimatedMeasurements ? { estimatedMeasurements: true } : {}),
      dimensionChecks,
      proportionNote,
      wardrobeMatchSuggestions,
      styleMemoryHits,
      scoreBreakdown,
    },
    wardrobeScore: scoreBreakdown.totalScore,
  };
}
