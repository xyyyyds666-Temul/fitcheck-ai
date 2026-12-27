import type { WardrobeCategory } from './profile-shared';
import type { GarmentSizeRow, ParsedGarmentSpecs } from './providers/vlm-analyzer';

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
}

export interface FitStyleMemory {
  liked: string[];
  avoid: string[];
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

export function evaluateGarmentFit(
  specs: ParsedGarmentSpecs,
  bodyProfile: FitBodyProfileInput | null,
  wardrobeItems: FitWardrobeItemInput[],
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
  const { wardrobeScore, suggestions: wardrobeMatchSuggestions } = evaluateWardrobeMatch(
    specs,
    wardrobeItems,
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
    },
    wardrobeScore,
  };
}
