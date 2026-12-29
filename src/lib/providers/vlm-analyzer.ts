import { createHash } from 'node:crypto';
import { buildFashionDirectorPrompt } from '../fashion-trends';
import { assertSafeSourceDimensions, sniffImageHeaderDimensions } from '../image-privacy';
import { WARDROBE_CATEGORIES, type WardrobeCategory } from '../profile-shared';
import { type VlmProviderKind, parseVlmProviderEnv } from '../quota';
import {
  type DimensionPreferences,
  type DimensionRawScore,
  type DimensionRawScoreMap,
  SCORE_DIMENSION_KEYS,
  clampScore,
} from '../scoring';

export type AllowedVlmImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

export type GarmentSilhouette = 'slim' | 'regular' | 'loose' | 'oversized';
export type GarmentLengthClass = 'cropped' | 'regular' | 'mid_long' | 'long';
export type GarmentWaistline = 'high' | 'mid' | 'low' | 'natural';
export type SizeChartSource =
  | 'ocr_from_chart'
  | 'mock_from_chart'
  | 'chart_uploaded_unrecognized'
  | 'inferred_no_chart';

export const VLM_SPECS_PARSER_VERSION = 2;
export const MOCK_VLM_MODEL_ID = 'fitcheck-mock-vlm-v2';

export interface FabricCompositionItem {
  material: string;
  percentage: number | null;
}

export interface GarmentSizeRow {
  size: string;
  garmentLengthCm: number | null;
  pantsLengthCm: number | null;
  chestCm: number | null;
  waistCm: number | null;
  hipCm: number | null;
  shoulderCm: number | null;
  sleeveCm: number | null;
  recommendedWeightKgRange: [number, number] | null;
}

export interface ParsedGarmentSpecs {
  schemaVersion: 1;
  garmentName: string;
  category: WardrobeCategory;
  subCategory: string;
  primaryColor: string;
  secondaryColors: string[];
  silhouette: GarmentSilhouette;
  lengthClass: GarmentLengthClass;
  neckline: string | null;
  sleeveStyle: string | null;
  waistline: GarmentWaistline | null;
  fabricComposition: FabricCompositionItem[];
  fabricFeelSummary: string;
  craftHighlights: string[];
  riskHintsFromVisual: string[];
  hasSizeChartImage: boolean;
  sizeChartSource: SizeChartSource;
  sizeChartUnit: 'cm';
  sizeChart: GarmentSizeRow[];
  dimensionScores?: Partial<DimensionRawScoreMap>;
  analyzerMeta: {
    provider: VlmProviderKind;
    model: string;
    parserVersion?: number;
    analyzedAt: string;
    usedByok?: boolean;
  };
}

export interface ValidatedImagePayload {
  mime: AllowedVlmImageMime;
  bytes: Uint8Array;
  sha256: string;
  canonicalDataUrl: string;
  width: number | null;
  height: number | null;
}

export const MAX_SIZE_CHART_IMAGES = 4;
export const MAX_OUTFIT_EXTRA_IMAGES = 3; // primary garment + up to 3 extra = 4 total images

export const OUTFIT_HARMONY_KEYS = [
  'trend',
  'color',
  'proportion',
  'silhouette',
  'fabricMix',
] as const;

export type OutfitHarmonyKey = (typeof OUTFIT_HARMONY_KEYS)[number];

export interface OutfitHarmonyItem {
  score: number;
  note: string;
}

export type OutfitHarmonyReport = Record<OutfitHarmonyKey, OutfitHarmonyItem>;

export interface FashionDirectorEvaluation {
  directorVerdict: string | null;
  upgradeTip: string | null;
  dimensionScores?: Partial<DimensionRawScoreMap>;
  outfitHarmony: OutfitHarmonyReport | null;
  meta: {
    provider: VlmProviderKind;
    model: string;
    stage: 'director';
    evaluatedAt: string;
  };
}

export interface FashionDirectorInput {
  garmentImage: ValidatedImagePayload;
  outfitImages?: ValidatedImagePayload[]; // extra slot images (0..3)
  specs: ParsedGarmentSpecs;
  scoringContext?: VlmScoringContext | null;
  provider?: VlmProviderKind;
  byokApiKey?: string | null;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: Date;
}

export interface VlmScoringContext {
  priceCny?: number | null;
  heightCm?: number | null;
  weightKg?: number | null;
  bodyShape?: string | null;
  skinTone?: string | null;
  wardrobeSummary?: string[];
  dimensionPreferences?: DimensionPreferences | null;
}

export interface VlmAnalyzeInput {
  garmentImage: ValidatedImagePayload;
  sizeChartImage?: ValidatedImagePayload | null;
  sizeChartImages?: ValidatedImagePayload[];
  clientHintColor?: string | null;
  scoringContext?: VlmScoringContext | null;
  provider?: VlmProviderKind;
  byokApiKey?: string | null;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class VlmAnalyzerError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = 'VlmAnalyzerError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export const MAX_SINGLE_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB binary per compressed image
const MAX_DATA_URL_CHARS = Math.ceil((MAX_SINGLE_IMAGE_BYTES * 4) / 3) + 256;
const MIN_IMAGE_BYTES = 24;

const ZHIPU_CHAT_COMPLETIONS_URL = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
const DASHSCOPE_COMPAT_CHAT_URL =
  'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';

const VALID_SILHOUETTES = new Set<GarmentSilhouette>(['slim', 'regular', 'loose', 'oversized']);
const VALID_LENGTH_CLASSES = new Set<GarmentLengthClass>([
  'cropped',
  'regular',
  'mid_long',
  'long',
]);
const VALID_WAISTLINES = new Set<GarmentWaistline>(['high', 'mid', 'low', 'natural']);
const VALID_CATEGORIES = new Set<WardrobeCategory>(WARDROBE_CATEGORIES);

const BASE64_PAYLOAD_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

export function computeCompositeAnalysisSha256(
  garmentSha256: string,
  sizeChartSha256s?: string | string[] | null,
): string {
  const normalizedGarment = garmentSha256.trim().toLowerCase();
  const list = Array.isArray(sizeChartSha256s)
    ? sizeChartSha256s
    : sizeChartSha256s
      ? [sizeChartSha256s]
      : [];
  const normalizedCharts = list
    .map(item => item.trim().toLowerCase())
    .filter(item => item.length > 0);
  if (normalizedCharts.length === 0) {
    return sha256Hex(`${normalizedGarment}:no-chart`);
  }
  return sha256Hex(`${normalizedGarment}:${normalizedCharts.join(':')}`);
}

export function resolveSizeChartImages(input: VlmAnalyzeInput): ValidatedImagePayload[] {
  if (Array.isArray(input.sizeChartImages) && input.sizeChartImages.length > 0) {
    return input.sizeChartImages.slice(0, MAX_SIZE_CHART_IMAGES);
  }
  return input.sizeChartImage ? [input.sizeChartImage] : [];
}

export function detectMimeFromMagicBytes(bytes: Uint8Array): AllowedVlmImageMime | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }

  return null;
}

/**
 * Validates a Base64 Data URL image in memory:
 * 1. Enforces strict MIME allowlist (JPEG / PNG / WebP) and bounded size (<= 2MB binary).
 * 2. Verifies magic bytes match a genuine image container and checks header dimensions against decompression bombs.
 * 3. Emits a clean canonical Data URL and SHA-256 digest over raw binary bytes.
 */
export function parseAndValidateImageDataUrl(
  raw: unknown,
  fieldLabel = '商品截图',
): ValidatedImagePayload {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new VlmAnalyzerError('INVALID_IMAGE_DATA', `请上传有效的${fieldLabel}`, 400);
  }

  const trimmed = raw.trim();
  if (trimmed.length > MAX_DATA_URL_CHARS) {
    throw new VlmAnalyzerError(
      'IMAGE_TOO_LARGE',
      `${fieldLabel}压缩后体积仍超过 2MB 上限，请裁剪后重试`,
      413,
    );
  }

  const commaIdx = trimmed.indexOf(',');
  if (commaIdx <= 5 || !trimmed.slice(0, commaIdx).toLowerCase().startsWith('data:image/')) {
    throw new VlmAnalyzerError(
      'INVALID_DATA_URL',
      `${fieldLabel}格式无效，仅支持 JPG、PNG 或 WebP 截图`,
      400,
    );
  }

  const header = trimmed.slice(0, commaIdx).toLowerCase();
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64$/.exec(header);
  if (!match) {
    throw new VlmAnalyzerError(
      'UNSUPPORTED_IMAGE_MIME',
      `${fieldLabel}仅支持 Base64 编码的 JPG、PNG 或 WebP 图片`,
      400,
    );
  }

  const compactBase64 = trimmed.slice(commaIdx + 1).replace(/\s+/g, '');
  if (
    compactBase64.length === 0 ||
    compactBase64.length % 4 !== 0 ||
    !BASE64_PAYLOAD_RE.test(compactBase64)
  ) {
    throw new VlmAnalyzerError('CORRUPT_BASE64', `${fieldLabel}编码损坏，请重新粘贴或选择图片`, 400);
  }

  const buf = Buffer.from(compactBase64, 'base64');
  if (buf.byteLength < MIN_IMAGE_BYTES) {
    throw new VlmAnalyzerError('IMAGE_TOO_SMALL', `${fieldLabel}文件内容不完整或已损坏`, 400);
  }
  if (buf.byteLength > MAX_SINGLE_IMAGE_BYTES) {
    throw new VlmAnalyzerError(
      'IMAGE_TOO_LARGE',
      `${fieldLabel}体积超过 2MB 安全上限，请重新上传`,
      413,
    );
  }

  const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  const detectedMime = detectMimeFromMagicBytes(bytes);
  if (!detectedMime) {
    throw new VlmAnalyzerError(
      'INVALID_IMAGE_MAGIC',
      `${fieldLabel}不是合法的 JPG/PNG/WebP 图像文件`,
      400,
    );
  }

  const declaredMime = match[1] === 'image/jpg' ? 'image/jpeg' : match[1];
  if (declaredMime !== detectedMime) {
    throw new VlmAnalyzerError(
      'IMAGE_MIME_MISMATCH',
      `${fieldLabel}声明的类型 (${declaredMime}) 与实际文件头 (${detectedMime}) 不一致`,
      400,
    );
  }

  const dims = sniffImageHeaderDimensions(bytes);
  if (dims) {
    try {
      assertSafeSourceDimensions(dims.width, dims.height);
    } catch (err) {
      throw new VlmAnalyzerError(
        'UNSAFE_IMAGE_DIMENSIONS',
        err instanceof Error ? err.message : `${fieldLabel}像素尺寸异常`,
        400,
      );
    }
  }

  const cleanBase64 = buf.toString('base64');
  return {
    mime: detectedMime,
    bytes,
    sha256: sha256Hex(bytes),
    canonicalDataUrl: `data:${detectedMime};base64,${cleanBase64}`,
    width: dims?.width ?? null,
    height: dims?.height ?? null,
  };
}

export function resolveConfiguredVlmProvider(override?: string | null): VlmProviderKind {
  return parseVlmProviderEnv(override);
}

export function resolveConfiguredVlmModel(provider: VlmProviderKind): string {
  if (provider === 'mock') {
    return MOCK_VLM_MODEL_ID;
  }
  if (provider === 'zhipu') {
    return process.env.ZHIPU_VLM_MODEL?.trim() || 'glm-4v-flash';
  }
  return process.env.DASHSCOPE_VLM_MODEL?.trim() || 'qwen-vl-plus';
}

export function assertVlmApiKeyPresent(
  provider: VlmProviderKind,
  byokApiKey?: string | null,
): void {
  if (provider === 'mock') return;
  const isZhipu = provider === 'zhipu';
  const envKey = isZhipu
    ? process.env.ZHIPU_API_KEY?.trim()
    : process.env.DASHSCOPE_API_KEY?.trim();
  const effectiveKey = byokApiKey?.trim() || envKey || '';
  if (!effectiveKey) {
    const keyEnvName = isZhipu ? 'ZHIPU_API_KEY' : 'DASHSCOPE_API_KEY';
    const providerLabel = isZhipu ? '智谱 GLM-4V-Flash' : '阿里云百炼 Qwen-VL';
    throw new VlmAnalyzerError(
      'MISSING_VLM_API_KEY',
      `当前多模态通道为 ${providerLabel}，但尚未配置 ${keyEnvName}（可在 .env 中填写、在页面填入 BYOK 密钥，或将 VLM_PROVIDER 设为 mock）`,
      503,
    );
  }
}

/**
 * Extracts the first balanced JSON object `{ ... }` from an LLM response string,
 * stripping optional Markdown fences (` ```json ... ``` `) and prose preambles.
 */
export function extractFirstJsonObject(rawText: string): Record<string, unknown> {
  const stripped = rawText
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .trim();

  const start = stripped.indexOf('{');
  if (start === -1) {
    throw new VlmAnalyzerError(
      'UPSTREAM_PARSE_ERROR',
      '多模态模型未返回有效的 JSON 结构，请重试或更换更清晰的商品截图',
      502,
    );
  }

  let depth = 0;
  let inString = false;
  let escaped = false;
  let end = -1;

  for (let i = start; i < stripped.length; i++) {
    const ch = stripped[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }

  if (end === -1) {
    throw new VlmAnalyzerError(
      'UPSTREAM_PARSE_ERROR',
      '多模态模型返回的 JSON 结构不完整（括号未闭合），请重试',
      502,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped.slice(start, end + 1));
  } catch {
    throw new VlmAnalyzerError(
      'UPSTREAM_PARSE_ERROR',
      '多模态模型返回的内容无法解析为合法 JSON，请重试',
      502,
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new VlmAnalyzerError(
      'UPSTREAM_PARSE_ERROR',
      '多模态模型返回的顶层数据不是 JSON 对象',
      502,
    );
  }

  return parsed as Record<string, unknown>;
}

function cleanText(val: unknown, fallback: string, maxLen = 80): string {
  if (typeof val !== 'string') return fallback;
  const cleaned = val.replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, maxLen) : fallback;
}

function cleanNullableText(val: unknown, maxLen = 40): string | null {
  if (typeof val !== 'string') return null;
  const cleaned = val.replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.toLowerCase() === 'null' || cleaned === '无' || cleaned === '未知') {
    return null;
  }
  return cleaned.slice(0, maxLen);
}

function cleanStringArray(val: unknown, maxItems: number, maxItemLen = 48): string[] {
  if (!Array.isArray(val)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of val) {
    if (typeof item !== 'string') continue;
    const cleaned = item.replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxItemLen);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

function parseBoundedNumber(val: unknown, min: number, max: number): number | null {
  if (val === null || val === undefined || val === '') return null;
  let num: number;
  if (typeof val === 'number') {
    num = val;
  } else if (typeof val === 'string') {
    const match = /-?\d+(?:\.\d+)?/.exec(val.trim());
    if (!match) return null;
    num = Number(match[0]);
  } else {
    return null;
  }

  if (!Number.isFinite(num) || num < min || num > max) {
    return null;
  }
  return Math.round(num * 10) / 10;
}

const PLACEHOLDER_TOKENS = new Set([
  'null',
  'undefined',
  'none',
  'n/a',
  'na',
  'unknown',
  '无',
  '未知',
  '未识别',
  '暂无',
]);

function isMeaningfulTextValue(val: unknown): boolean {
  if (typeof val !== 'string') return false;
  const cleaned = val.replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return false;
  return !PLACEHOLDER_TOKENS.has(cleaned.toLowerCase());
}

/**
 * Recognizes garment category with compound-first matching order so full category names
 * like `连体裤` (`dress`) are matched BEFORE generic single-character patterns like `裤` (`bottom`),
 * and garment names like `连帽卫衣` or `包臀裙` are never misclassified as `accessory`.
 */
export function tryRecognizeCategory(raw: unknown): WardrobeCategory | null {
  if (typeof raw !== 'string') return null;
  const lower = raw.trim().toLowerCase();
  if (!lower || PLACEHOLDER_TOKENS.has(lower)) return null;

  if (VALID_CATEGORIES.has(lower as WardrobeCategory)) {
    return lower as WardrobeCategory;
  }

  // 1. Full-body / one-piece garments first (must precede generic `裤` / `裙` / `衣`)
  if (/连衣裙|连体裤|连身裤|连体衣|连体短裤|背带裙|茶歇裙|吊带裙|礼服裙|旗袍|套装/.test(lower)) {
    return 'dress';
  }

  // 2. Bottoms (checked before outerwear so `西装裤` / `牛仔裤` / `羽绒裤` stay `bottom`, while `连体裤` already matched `dress`)
  if (
    /西装裤|牛仔裤|阔腿裤|直筒裤|休闲裤|运动裤|工装裤|羽绒裤|冲锋裤|短裤|长裤|九分裤|喇叭裤|卫裤|打底裤|裤|半身裙|半裙|短裙|百褶裙|包臀裙|a字裙|伞裙|长裙/.test(
      lower,
    )
  ) {
    return 'bottom';
  }

  // 3. Outerwear
  if (
    /外套|风衣|大衣|夹克|西装|西服|羽绒服|羽绒|棉服|棉衣|冲锋衣|皮衣|防晒衣|大廓形开衫外套|棒球服|牛仔衣/.test(
      lower,
    )
  ) {
    return 'outerwear';
  }

  // 4. Tops (checked before single-char accessory tokens so `连帽卫衣` / `包芯纱毛衣` stay `top`)
  if (
    /上衣|上装|t恤|tee|衬衫|衬衣|卫衣|毛衣|针织衫|针织开衫|开衫|背心|吊带|抹胸|打底衫|polo|雪纺衫|罩衫|短袖|长袖衫|马甲/.test(
      lower,
    )
  ) {
    return 'top';
  }

  // 5. Accessories
  if (
    /帽子|渔夫帽|棒球帽|鸭舌帽|贝雷帽|针织帽|手提包|单肩包|斜挎包|双肩包|托特包|背包|鞋子|运动鞋|皮鞋|靴|凉鞋|高跟鞋|乐福鞋|耳环|耳钉|项链|手链|手镯|戒指|胸针|首饰|腰带|皮带|围巾|丝巾|披肩|墨镜|眼镜|发箍|发夹|手表|袜|配饰|饰品/.test(
      lower,
    ) ||
    /^(?:帽|包|鞋)$/.test(lower)
  ) {
    return 'accessory';
  }

  return null;
}

export function normalizeCategory(raw: unknown): WardrobeCategory {
  return tryRecognizeCategory(raw) ?? 'top';
}

/**
 * Validates that an upstream VLM JSON object carries genuine recognized garment attributes
 * BEFORE `sanitizeParsedGarmentSpecs` fills fallback defaults, preventing `{}` or unrelated JSON
 * from being saved and cached as `"百搭中性色时尚单品"`.
 */
export function assertMeaningfulUpstreamGarmentObject(raw: Record<string, unknown>): void {
  const hasNameOrSub =
    isMeaningfulTextValue(raw.garmentName) || isMeaningfulTextValue(raw.subCategory);
  const recognizedCategory =
    tryRecognizeCategory(raw.category) ??
    tryRecognizeCategory(raw.subCategory) ??
    tryRecognizeCategory(raw.garmentName);

  if (!hasNameOrSub || recognizedCategory === null) {
    throw new VlmAnalyzerError(
      'UPSTREAM_EMPTY_SPECS',
      '多模态模型未识别出有效的服装品类与款式信息，请确认上传的是清晰的商品截图后重试',
      502,
    );
  }
}

function normalizeSilhouette(raw: unknown): GarmentSilhouette {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (VALID_SILHOUETTES.has(lower as GarmentSilhouette)) {
      return lower as GarmentSilhouette;
    }
    if (/修身|紧身|收腰贴身/.test(lower)) return 'slim';
    if (/oversize|廓形|超大|宽大/.test(lower)) return 'oversized';
    if (/宽松|休闲微松|直筒偏松/.test(lower)) return 'loose';
  }
  return 'regular';
}

function normalizeLengthClass(raw: unknown): GarmentLengthClass {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (VALID_LENGTH_CLASSES.has(lower as GarmentLengthClass)) {
      return lower as GarmentLengthClass;
    }
    if (/短款|露脐|高腰短/.test(lower)) return 'cropped';
    if (/中长|盖臀|及膝/.test(lower)) return 'mid_long';
    if (/长款|超长|过膝|拖地|及踝/.test(lower)) return 'long';
  }
  return 'regular';
}

function normalizeWaistline(raw: unknown): GarmentWaistline | null {
  if (typeof raw !== 'string') return null;
  const lower = raw.trim().toLowerCase();
  if (VALID_WAISTLINES.has(lower as GarmentWaistline)) {
    return lower as GarmentWaistline;
  }
  if (/高腰/.test(lower)) return 'high';
  if (/中腰/.test(lower)) return 'mid';
  if (/低腰/.test(lower)) return 'low';
  if (/自然腰|常规腰/.test(lower)) return 'natural';
  return null;
}

function sanitizeFabricComposition(raw: unknown): FabricCompositionItem[] {
  if (!Array.isArray(raw)) {
    return [{ material: '常规混纺面料（待核实水洗标）', percentage: null }];
  }

  const out: FabricCompositionItem[] = [];
  for (const entry of raw) {
    if (typeof entry === 'string') {
      const text = cleanText(entry, '', 36);
      if (text) {
        const pctMatch = /(\d+(?:\.\d+)?)\s*%/.exec(text);
        const pct = pctMatch ? parseBoundedNumber(pctMatch[1], 0.1, 100) : null;
        const matName = cleanText(text.replace(/\d+(?:\.\d+)?\s*%/g, ''), text, 32);
        out.push({ material: matName, percentage: pct });
      }
    } else if (entry && typeof entry === 'object') {
      const obj = entry as Record<string, unknown>;
      const material = cleanText(obj.material ?? obj.name, '', 32);
      if (!material) continue;
      const percentage = parseBoundedNumber(obj.percentage ?? obj.percent ?? obj.ratio, 0.1, 100);
      out.push({ material, percentage });
    }
    if (out.length >= 8) break;
  }

  return out.length > 0
    ? out
    : [{ material: '常规混纺面料（视觉推断）', percentage: null }];
}

type WeightUnitKind = 'kg' | 'jin';

function detectExplicitWeightUnit(text: string): WeightUnitKind | null {
  // Strip `公斤` before checking `斤` so `60-70公斤` is NEVER misclassified as `斤`!
  const withoutGongjin = text.replace(/公斤/g, ' ');
  const hasKg = /公斤|千克|kg/i.test(text);
  const hasJin = /市?斤/.test(withoutGongjin);

  if (hasKg && !hasJin) return 'kg';
  if (hasJin && !hasKg) return 'jin';
  if (hasKg) return 'kg';
  return null;
}

function parseScalarWeightValueAndUnit(item: unknown): {
  value: number;
  unit: WeightUnitKind | null;
} | null {
  if (typeof item === 'number') {
    return Number.isFinite(item) ? { value: item, unit: null } : null;
  }
  if (typeof item === 'string') {
    const trimmed = item.trim();
    const match = /-?\d+(?:\.\d+)?/.exec(trimmed);
    if (!match) return null;
    const value = Number(match[0]);
    if (!Number.isFinite(value)) return null;
    return {
      value,
      unit: detectExplicitWeightUnit(trimmed),
    };
  }
  return null;
}

/**
 * Normalizes weight range recommendations from strings or 2-element arrays into `[minKg, maxKg]`:
 * - Recognizes `公斤`, `千克`, and `kg` BEFORE `斤` / `市斤` so `"60-70公斤"` -> `[60, 70]`.
 * - Converts `斤` (`1 斤 = 0.5 kg`) uniformly across both string (`"120-140斤"`) and array (`["120斤","140斤"]` or `["120","140斤"]`) forms.
 * - Pure numeric tuples stored in DB (`[60, 70]`) carry no `斤` unit and remain idempotent on re-read.
 */
export function parseWeightRangeToKg(raw: unknown): [number, number] | null {
  if (Array.isArray(raw) && raw.length >= 2) {
    const first = parseScalarWeightValueAndUnit(raw[0]);
    const second = parseScalarWeightValueAndUnit(raw[1]);
    if (!first || !second) return null;

    const sharedFallbackUnit: WeightUnitKind = first.unit ?? second.unit ?? 'kg';
    const factorA = (first.unit ?? sharedFallbackUnit) === 'jin' ? 0.5 : 1;
    const factorB = (second.unit ?? sharedFallbackUnit) === 'jin' ? 0.5 : 1;

    const a = parseBoundedNumber(first.value * factorA, 25, 220);
    const b = parseBoundedNumber(second.value * factorB, 25, 220);
    if (a !== null && b !== null) {
      return a <= b ? [a, b] : [b, a];
    }
    return null;
  }

  if (typeof raw === 'string') {
    const globalUnit = detectExplicitWeightUnit(raw) ?? 'kg';
    // Match positive numbers together with any immediate trailing unit token
    const tokenRe = /(\d+(?:\.\d+)?)\s*(公斤|千克|kg|市斤|斤)?/gi;
    const parsedTokens: Array<{ value: number; unit: WeightUnitKind }> = [];
    let m: RegExpExecArray | null = tokenRe.exec(raw);
    while (m !== null && parsedTokens.length < 2) {
      const prefixTrimmed = raw.slice(0, m.index).trimEnd();
      // For the 1st number, any immediately preceding `-` is a minus sign (e.g. "体重: -50~60kg");
      // for the 2nd number, a single `-` is a range separator ("60-70公斤"), whereas `--` or `~ -` is a negative 2nd bound.
      if (parsedTokens.length === 0 && prefixTrimmed.endsWith('-')) {
        return null;
      }
      if (parsedTokens.length === 1 && /[-~～至到]\s*-\s*$/.test(prefixTrimmed)) {
        return null;
      }
      const val = Number(m[1]);
      if (Number.isFinite(val)) {
        const tokenUnit = m[2] ? (detectExplicitWeightUnit(m[2]) ?? globalUnit) : globalUnit;
        parsedTokens.push({ value: val, unit: tokenUnit });
      }
      m = tokenRe.exec(raw);
    }

    if (parsedTokens.length >= 2) {
      const factor0 = parsedTokens[0].unit === 'jin' ? 0.5 : 1;
      const factor1 = parsedTokens[1].unit === 'jin' ? 0.5 : 1;
      const a = parseBoundedNumber(parsedTokens[0].value * factor0, 25, 220);
      const b = parseBoundedNumber(parsedTokens[1].value * factor1, 25, 220);
      if (a !== null && b !== null) {
        return a <= b ? [a, b] : [b, a];
      }
    }
  }

  return null;
}

function sanitizeWeightRange(raw: unknown): [number, number] | null {
  return parseWeightRangeToKg(raw);
}

function sanitizeSizeChart(
  raw: unknown,
  category: WardrobeCategory,
  allowHalfInference = true,
): GarmentSizeRow[] {
  if (!Array.isArray(raw)) return [];
  const rows: GarmentSizeRow[] = [];
  const seenSizes = new Set<string>();

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const size = cleanText(obj.size ?? obj.label, '', 16).toUpperCase();
    if (!size || seenSizes.has(size)) continue;

    let chestCm = parseBoundedNumber(obj.chestCm ?? obj.bustCm, 36, 220);
    const halfChestCm = parseBoundedNumber(obj.halfChestCm, 34, 110);
    if (allowHalfInference && chestCm === null && halfChestCm !== null) {
      chestCm = Math.round(halfChestCm * 2 * 10) / 10;
    } else if (
      allowHalfInference &&
      chestCm !== null &&
      chestCm >= 36 &&
      chestCm <= 62 &&
      (category === 'top' || category === 'outerwear' || category === 'dress')
    ) {
      // Adult flat-lay half-chest (36~62cm) -> full circumference (72~124cm); strictly disjoint from >= 64cm full-chest floor
      chestCm = Math.round(chestCm * 2 * 10) / 10;
    }

    let waistCm = parseBoundedNumber(obj.waistCm, 25, 195);
    const halfWaistCm = parseBoundedNumber(obj.halfWaistCm, 24, 96);
    if (allowHalfInference && waistCm === null && halfWaistCm !== null) {
      waistCm = Math.round(halfWaistCm * 2 * 10) / 10;
    } else if (allowHalfInference && waistCm !== null && waistCm >= 25 && waistCm <= 46) {
      // Adult flat-lay half-waist (25~46cm) -> full circumference (50~92cm); strictly disjoint from >= 48cm full-waist floor
      waistCm = Math.round(waistCm * 2 * 10) / 10;
    }

    const row: GarmentSizeRow = {
      size,
      garmentLengthCm: parseBoundedNumber(obj.garmentLengthCm ?? obj.lengthCm, 15, 180),
      pantsLengthCm: parseBoundedNumber(obj.pantsLengthCm ?? obj.trouserLengthCm, 20, 145),
      chestCm: parseBoundedNumber(chestCm, 64, 220),
      waistCm: parseBoundedNumber(waistCm, 48, 195),
      hipCm: parseBoundedNumber(obj.hipCm, 60, 210),
      shoulderCm: parseBoundedNumber(obj.shoulderCm, 24, 85),
      sleeveCm: parseBoundedNumber(obj.sleeveCm, 8, 105),
      recommendedWeightKgRange: sanitizeWeightRange(
        obj.recommendedWeightKgRange ?? obj.weightKgRange,
      ),
    };

    const hasAnyMetric =
      row.garmentLengthCm !== null ||
      row.pantsLengthCm !== null ||
      row.chestCm !== null ||
      row.waistCm !== null ||
      row.hipCm !== null ||
      row.shoulderCm !== null ||
      row.sleeveCm !== null ||
      row.recommendedWeightKgRange !== null;

    if (!hasAnyMetric) continue;

    seenSizes.add(size);
    rows.push(row);
    if (rows.length >= 10) break;
  }

  return rows;
}

export function resolveSizeChartSource(options: {
  provider: VlmProviderKind;
  hasSizeChartImage: boolean;
  extractedRowCount: number;
}): SizeChartSource {
  if (!options.hasSizeChartImage) {
    return 'inferred_no_chart';
  }
  if (options.extractedRowCount <= 0) {
    return 'chart_uploaded_unrecognized';
  }
  return options.provider === 'mock' ? 'mock_from_chart' : 'ocr_from_chart';
}

function sanitizeDimensionScores(raw: unknown): Partial<DimensionRawScoreMap> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: Partial<DimensionRawScoreMap> = {};
  let hasAny = false;

  for (const key of SCORE_DIMENSION_KEYS) {
    const entry = obj[key];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const item = entry as { score?: unknown; pros?: unknown; cons?: unknown };
    let num: number;
    if (typeof item.score === 'number') {
      num = item.score;
    } else if (typeof item.score === 'string' && item.score.trim() !== '') {
      num = Number(item.score.trim());
    } else {
      continue;
    }
    if (!Number.isFinite(num)) continue;
    const sanitized: DimensionRawScore = {
      score: clampScore(num),
      pros: cleanStringArray(item.pros, 3, 60),
      cons: cleanStringArray(item.cons, 3, 60),
    };
    out[key] = sanitized;
    hasAny = true;
  }

  return hasAny ? out : undefined;
}

  export function sanitizeParsedGarmentSpecs(
  raw: Record<string, unknown>,
  context: {
    hasSizeChartImage: boolean;
    provider: VlmProviderKind;
    model: string;
    parserVersion?: number;
    clientHintColor?: string | null;
    allowHalfMeasurementInference?: boolean;
    usedByok?: boolean;
  },
): ParsedGarmentSpecs {
  const category =
    tryRecognizeCategory(raw.category) ??
    tryRecognizeCategory(raw.subCategory) ??
    tryRecognizeCategory(raw.garmentName) ??
    'top';
  const defaultColor = cleanText(context.clientHintColor, '百搭中性色', 24);
  const primaryColor = cleanText(raw.primaryColor, defaultColor, 24);
  const sizeChart = sanitizeSizeChart(
    raw.sizeChart,
    category,
    context.allowHalfMeasurementInference ?? true,
  );
  const sizeChartSource = resolveSizeChartSource({
    provider: context.provider,
    hasSizeChartImage: context.hasSizeChartImage,
    extractedRowCount: sizeChart.length,
  });
  const keepRows =
    sizeChartSource === 'ocr_from_chart' || sizeChartSource === 'mock_from_chart';

  let defaultFabricSummary = '基于商品款式截图视觉推断大致面料质感（未上传水洗标/尺码图）';
  if (sizeChartSource === 'mock_from_chart') {
    defaultFabricSummary = '【模拟模板】当前展示内置演示面料与平铺尺码模板（非真实 OCR 提取）';
  } else if (sizeChartSource === 'chart_uploaded_unrecognized') {
    defaultFabricSummary = '已上传尺码/面料附图但未识别出有效尺码行，当前基于款式图推断材质特征';
  } else if (sizeChartSource === 'ocr_from_chart') {
    defaultFabricSummary = '已结合款式与尺码面料图 OCR 提取材质特征';
  }

  return {
    schemaVersion: 1,
    garmentName: cleanText(raw.garmentName, `${primaryColor}时尚单品`, 80),
    category,
    subCategory: cleanText(raw.subCategory, '日常单品', 32),
    primaryColor,
    secondaryColors: cleanStringArray(raw.secondaryColors, 4, 24),
    silhouette: normalizeSilhouette(raw.silhouette),
    lengthClass: normalizeLengthClass(raw.lengthClass),
    neckline: cleanNullableText(raw.neckline, 32),
    sleeveStyle: cleanNullableText(raw.sleeveStyle, 32),
    waistline: normalizeWaistline(raw.waistline),
    fabricComposition: sanitizeFabricComposition(raw.fabricComposition),
    fabricFeelSummary: cleanText(raw.fabricFeelSummary, defaultFabricSummary, 160),
    craftHighlights: cleanStringArray(raw.craftHighlights, 8, 40),
    riskHintsFromVisual: cleanStringArray(raw.riskHintsFromVisual, 6, 60),
    hasSizeChartImage: context.hasSizeChartImage,
    sizeChartSource,
    sizeChartUnit: 'cm',
    sizeChart: keepRows ? sizeChart : [],
    ...(sanitizeDimensionScores(raw.dimensionScores)
      ? { dimensionScores: sanitizeDimensionScores(raw.dimensionScores) }
      : {}),
    analyzerMeta: {
      provider: context.provider,
      model: context.model,
      parserVersion: context.parserVersion ?? VLM_SPECS_PARSER_VERSION,
      analyzedAt: new Date().toISOString(),
      ...(context.usedByok ? { usedByok: true } : {}),
    },
  };
}

interface MockTemplateSeed {
  garmentNameSuffix: string;
  category: WardrobeCategory;
  subCategory: string;
  defaultColor: string;
  silhouette: GarmentSilhouette;
  lengthClass: GarmentLengthClass;
  neckline: string | null;
  sleeveStyle: string | null;
  waistline: GarmentWaistline | null;
  fabricWithChart: FabricCompositionItem[];
  fabricWithoutChart: FabricCompositionItem[];
  fabricFeelWithChart: string;
  fabricFeelWithoutChart: string;
  craftHighlights: string[];
  riskHintsFromVisual: string[];
  sizeChart: GarmentSizeRow[];
}

const MOCK_TEMPLATES: readonly MockTemplateSeed[] = [
  {
    garmentNameSuffix: '软糯圆领落肩针织开衫',
    category: 'top',
    subCategory: '针织开衫',
    defaultColor: '米白/杏色',
    silhouette: 'loose',
    lengthClass: 'regular',
    neckline: '圆领',
    sleeveStyle: '落肩长袖',
    waistline: null,
    fabricWithChart: [
      { material: '聚酯纤维', percentage: 64 },
      { material: '腈纶', percentage: 24 },
      { material: '锦纶', percentage: 9 },
      { material: '羊毛', percentage: 3 },
    ],
    fabricWithoutChart: [{ material: '混纺毛圈针织（视觉推断）', percentage: null }],
    fabricFeelWithChart: '中厚软糯毛织手感，微弹，但高比例聚酯纤维+腈纶连续摩擦易起球',
    fabricFeelWithoutChart: '视觉呈蓬松粗针毛织肌理，推断为化纤与少量毛混纺，偏休闲慵懒',
    craftHighlights: ['落肩宽松袖笼', '复古单排树脂扣', '罗纹收口下摆'],
    riskHintsFromVisual: [
      '落肩膨胀感针织对厚背或宽肩身型易显壮',
      '高比例合成纤维袖口与腋下易摩擦起球',
    ],
    sizeChart: [
      {
        size: 'S',
        garmentLengthCm: 56,
        pantsLengthCm: null,
        chestCm: 102,
        waistCm: null,
        hipCm: null,
        shoulderCm: 51,
        sleeveCm: 48,
        recommendedWeightKgRange: [42, 50],
      },
      {
        size: 'M',
        garmentLengthCm: 58,
        pantsLengthCm: null,
        chestCm: 106,
        waistCm: null,
        hipCm: null,
        shoulderCm: 53,
        sleeveCm: 49,
        recommendedWeightKgRange: [50, 57.5],
      },
      {
        size: 'L',
        garmentLengthCm: 60,
        pantsLengthCm: null,
        chestCm: 110,
        waistCm: null,
        hipCm: null,
        shoulderCm: 55,
        sleeveCm: 50,
        recommendedWeightKgRange: [57.5, 65],
      },
      {
        size: 'XL',
        garmentLengthCm: 62,
        pantsLengthCm: null,
        chestCm: 114,
        waistCm: null,
        hipCm: null,
        shoulderCm: 57,
        sleeveCm: 51,
        recommendedWeightKgRange: [65, 72.5],
      },
    ],
  },
  {
    garmentNameSuffix: '复古水洗高腰直筒阔腿牛仔裤',
    category: 'bottom',
    subCategory: '直筒牛仔裤',
    defaultColor: '浅蓝色',
    silhouette: 'loose',
    lengthClass: 'long',
    neckline: null,
    sleeveStyle: null,
    waistline: 'high',
    fabricWithChart: [
      { material: '棉', percentage: 86 },
      { material: '聚酯纤维', percentage: 12 },
      { material: '莱赛尔', percentage: 2 },
    ],
    fabricWithoutChart: [{ material: '斜纹水洗牛仔布（视觉推断）', percentage: null }],
    fabricFeelWithChart: '高含棉挺括牛仔，无弹力支撑感强，修饰腿型但坐姿腰腹余量需留足',
    fabricFeelWithoutChart: '视觉骨感挺括无明显氨纶光泽，推断为无弹或微弹棉质牛仔布',
    craftHighlights: ['高腰收腹剪裁', '直筒阔腿修饰假胯宽', '复古怀旧水洗猫须'],
    riskHintsFromVisual: [
      '无弹牛仔面料腰围若卡码坐下易勒腹',
      '裤长偏长（101~105cm），小个子平底鞋易堆褶拖地',
    ],
    sizeChart: [
      {
        size: 'S',
        garmentLengthCm: null,
        pantsLengthCm: 100,
        chestCm: null,
        waistCm: 64,
        hipCm: 94,
        shoulderCm: null,
        sleeveCm: null,
        recommendedWeightKgRange: [42.5, 49],
      },
      {
        size: 'M',
        garmentLengthCm: null,
        pantsLengthCm: 102,
        chestCm: null,
        waistCm: 68,
        hipCm: 98,
        shoulderCm: null,
        sleeveCm: null,
        recommendedWeightKgRange: [49, 55],
      },
      {
        size: 'L',
        garmentLengthCm: null,
        pantsLengthCm: 104,
        chestCm: null,
        waistCm: 72,
        hipCm: 102,
        shoulderCm: null,
        sleeveCm: null,
        recommendedWeightKgRange: [55, 62],
      },
      {
        size: 'XL',
        garmentLengthCm: null,
        pantsLengthCm: 105,
        chestCm: null,
        waistCm: 76,
        hipCm: 106,
        shoulderCm: null,
        sleeveCm: null,
        recommendedWeightKgRange: [62, 69],
      },
    ],
  },
  {
    garmentNameSuffix: '英伦双排扣廓形过膝长款风衣',
    category: 'outerwear',
    subCategory: '中长款风衣',
    defaultColor: '卡其/棕色',
    silhouette: 'oversized',
    lengthClass: 'long',
    neckline: '西装翻驳领',
    sleeveStyle: '插肩长袖',
    waistline: 'natural',
    fabricWithChart: [
      { material: '聚酯纤维', percentage: 72 },
      { material: '棉', percentage: 28 },
    ],
    fabricWithoutChart: [{ material: '防风斜纹嘎巴甸混纺（视觉推断）', percentage: null }],
    fabricFeelWithChart: '挺括抗皱混纺斜纹布，带全里衬，垂坠感较好但透气性一般',
    fabricFeelWithoutChart: '表面平整挺括有筋骨感，推断为涤棉混纺防风风衣面料',
    craftHighlights: ['经典双排扣枪挡设计', '插肩袖包容肩线', '可拆卸同色系腰带'],
    riskHintsFromVisual: [
      '衣长 110cm+ 对 160cm 以下小个子易压身高，需束腰带提腰线',
      '大廓形双排扣敞开穿横向体积感较强',
    ],
    sizeChart: [
      {
        size: 'S',
        garmentLengthCm: 109,
        pantsLengthCm: null,
        chestCm: 112,
        waistCm: null,
        hipCm: null,
        shoulderCm: null,
        sleeveCm: 69,
        recommendedWeightKgRange: [44, 53],
      },
      {
        size: 'M',
        garmentLengthCm: 112,
        pantsLengthCm: null,
        chestCm: 116,
        waistCm: null,
        hipCm: null,
        shoulderCm: null,
        sleeveCm: 70.5,
        recommendedWeightKgRange: [53, 61],
      },
      {
        size: 'L',
        garmentLengthCm: 115,
        pantsLengthCm: null,
        chestCm: 120,
        waistCm: null,
        hipCm: null,
        shoulderCm: null,
        sleeveCm: 72,
        recommendedWeightKgRange: [61, 70],
      },
    ],
  },
  {
    garmentNameSuffix: '法式方领收腰泡泡袖A字茶歇连衣裙',
    category: 'dress',
    subCategory: '收腰连衣裙',
    defaultColor: '鹅黄色',
    silhouette: 'regular',
    lengthClass: 'mid_long',
    neckline: '法式方领',
    sleeveStyle: '松紧泡泡短袖',
    waistline: 'high',
    fabricWithChart: [
      { material: '聚酯纤维', percentage: 100 },
    ],
    fabricWithoutChart: [{ material: '轻薄雪纺/仿真丝面料（视觉推断）', percentage: null }],
    fabricFeelWithChart: '100% 聚酯纤维雪纺配内衬，不易皱易打理，盛夏高温贴肤透气度偏弱',
    fabricFeelWithoutChart: '裙摆轻盈飘逸，推断为聚酯雪纺或粘纤混纺薄款面料',
    craftHighlights: ['大方领露锁骨显瘦', '高腰省道收腰A字摆', '侧边隐形拉链'],
    riskHintsFromVisual: [
      '外扩泡泡袖对肩宽 > 40cm 用户有横向显肩宽风险',
      '100% 聚酯纤维夏季户外暴晒易闷汗起静电',
    ],
    sizeChart: [
      {
        size: 'S',
        garmentLengthCm: 112,
        pantsLengthCm: null,
        chestCm: 84,
        waistCm: 66,
        hipCm: 96,
        shoulderCm: 35,
        sleeveCm: 27,
        recommendedWeightKgRange: [42, 48],
      },
      {
        size: 'M',
        garmentLengthCm: 114,
        pantsLengthCm: null,
        chestCm: 88,
        waistCm: 70,
        hipCm: 100,
        shoulderCm: 36,
        sleeveCm: 28,
        recommendedWeightKgRange: [48, 54],
      },
      {
        size: 'L',
        garmentLengthCm: 116,
        pantsLengthCm: null,
        chestCm: 92,
        waistCm: 74,
        hipCm: 104,
        shoulderCm: 37,
        sleeveCm: 29,
        recommendedWeightKgRange: [54, 60],
      },
    ],
  },
  {
    garmentNameSuffix: '重磅正肩纯棉圆领短袖T恤',
    category: 'top',
    subCategory: '正肩短袖T恤',
    defaultColor: '白色',
    silhouette: 'regular',
    lengthClass: 'regular',
    neckline: '二本针加固圆领',
    sleeveStyle: '正肩短袖',
    waistline: null,
    fabricWithChart: [{ material: '棉', percentage: 100 }],
    fabricWithoutChart: [{ material: '高克重紧密纺棉质针织（视觉推断）', percentage: null }],
    fabricFeelWithChart: '240g 重磅 100% 纯棉，亲肤吸汗不透肉，水洗后有约 1~2cm 自然缩水率',
    fabricFeelWithoutChart: '领口挺括不松垮，布面哑光厚实，推断为重磅棉质针织面料',
    craftHighlights: ['正肩线修饰斜方肌', '高克重防凸点不透肉', '领口防变形压条'],
    riskHintsFromVisual: ['100% 纯棉烘干易缩水，卡码建议选大一码', '浅白色领口需注意防晒霜染黄'],
    sizeChart: [
      {
        size: 'S',
        garmentLengthCm: 61,
        pantsLengthCm: null,
        chestCm: 94,
        waistCm: null,
        hipCm: null,
        shoulderCm: 40,
        sleeveCm: 19,
        recommendedWeightKgRange: [42.5, 50],
      },
      {
        size: 'M',
        garmentLengthCm: 63,
        pantsLengthCm: null,
        chestCm: 98,
        waistCm: null,
        hipCm: null,
        shoulderCm: 41.5,
        sleeveCm: 20,
        recommendedWeightKgRange: [50, 57.5],
      },
      {
        size: 'L',
        garmentLengthCm: 65,
        pantsLengthCm: null,
        chestCm: 102,
        waistCm: null,
        hipCm: null,
        shoulderCm: 43,
        sleeveCm: 21,
        recommendedWeightKgRange: [57.5, 65],
      },
      {
        size: 'XL',
        garmentLengthCm: 67,
        pantsLengthCm: null,
        chestCm: 106,
        waistCm: null,
        hipCm: null,
        shoulderCm: 44.5,
        sleeveCm: 22,
        recommendedWeightKgRange: [65, 75],
      },
    ],
  },
];

function analyzeWithMockEngine(input: VlmAnalyzeInput): ParsedGarmentSpecs {
  const hashByte = Number.parseInt(input.garmentImage.sha256.slice(0, 2), 16) || 0;
  const seed = MOCK_TEMPLATES[hashByte % MOCK_TEMPLATES.length];
  const hasChart = resolveSizeChartImages(input).length > 0;
  const resolvedColor = cleanText(input.clientHintColor, seed.defaultColor, 24);

  return sanitizeParsedGarmentSpecs(
    {
      garmentName: `${resolvedColor}${seed.garmentNameSuffix}`,
      category: seed.category,
      subCategory: seed.subCategory,
      primaryColor: resolvedColor,
      secondaryColors: [],
      silhouette: seed.silhouette,
      lengthClass: seed.lengthClass,
      neckline: seed.neckline,
      sleeveStyle: seed.sleeveStyle,
      waistline: seed.waistline,
      fabricComposition: hasChart ? seed.fabricWithChart : seed.fabricWithoutChart,
      fabricFeelSummary: hasChart ? seed.fabricFeelWithChart : seed.fabricFeelWithoutChart,
      craftHighlights: seed.craftHighlights,
      riskHintsFromVisual: seed.riskHintsFromVisual,
      sizeChart: hasChart ? seed.sizeChart : [],
    },
    {
      hasSizeChartImage: hasChart,
      provider: 'mock',
      model: resolveConfiguredVlmModel('mock'),
      parserVersion: VLM_SPECS_PARSER_VERSION,
      clientHintColor: resolvedColor,
    },
  );
}

function buildVlmExtractionPrompt(
  sizeChartCount: number,
  clientHintColor?: string | null,
): string {
  const colorHintClause = clientHintColor
    ? `前端画布测得的图像中心参考色调为「${cleanText(clientHintColor, '', 20)}」，请以图片真实服装主体颜色为准。`
    : '';

  const hasSizeChartImage = sizeChartCount > 0;
  const chartInstruction = hasSizeChartImage
    ? sizeChartCount === 1
      ? '第 1 张图是商品款式图，第 2 张图是商家的「尺码表 / 面料成分截图」。请务必 OCR 提取第 2 张图中的真实平铺尺码矩阵（统一换算为厘米 cm；若标注半胸围/1/2胸围请乘以 2 转为整圈周长 cm；若建议体重单位为“斤”请除以 2 转为 kg）以及真实面料成分百分比。'
      : `第 1 张图是商品款式图，第 2~${sizeChartCount + 1} 张图共 ${sizeChartCount} 张均为商家的「尺码表 / 面料成分 / 水洗标截图」。请综合全部附图 OCR 合并提取完整的真实平铺尺码矩阵（统一换算为厘米 cm；若标注半胸围/1/2胸围请乘以 2 转为整圈周长 cm；若建议体重单位为“斤”请除以 2 转为 kg）以及真实面料成分百分比。`
    : '本次仅提供第 1 张商品款式图（用户跳过了尺码表）。请根据款式图准确识别品类、版型、领型袖型、颜色、工艺细节及大致面料质感，并将 sizeChart 置为空数组 `[]`。';

  return [
    '你是中立客观的电商服饰工艺与版型结构化解析专家（本阶段只负责事实提取与 OCR，不要做主观穿搭打分）。',
    chartInstruction,
    colorHintClause,
    '请严格只输出一个合法 JSON 对象（不要输出任何 Markdown 代码块标记或多余解释），字段定义如下：',
    JSON.stringify(
      {
        garmentName: '简洁中文商品名（含颜色与核心款式，如 米杏色圆领落肩针织开衫）',
        category: '只能取 top | bottom | outerwear | dress | accessory 之一',
        subCategory: '具体细分子品类（如 针织开衫 / 直筒牛仔裤 / 中长风衣 / 连衣裙）',
        primaryColor: '主色调中文名（如 米杏色 / 浅蓝色 / 黑色）',
        secondaryColors: ['辅色列表，无则空数组'],
        silhouette: '只能取 slim | regular | loose | oversized 之一',
        lengthClass: '只能取 cropped | regular | mid_long | long 之一',
        neckline: '领型（如 圆领 / V领 / 方领 / 翻驳领，下装填 null）',
        sleeveStyle: '袖型（如 正肩短袖 / 落肩长袖 / 泡泡袖，下装填 null）',
        waistline: '腰线位置：high | mid | low | natural | null',
        fabricComposition: [{ material: '聚酯纤维', percentage: 65 }],
        fabricFeelSummary: '面料厚度、弹力、垂坠感与打理/起球/透气性客观简评（60字内）',
        craftHighlights: ['工艺与版型特征标签，最多6条，如 落肩剪裁、高腰直筒'],
        riskHintsFromVisual: ['客观潜在踩雷点，最多4条，如 落肩泡泡袖易显肩宽、高涤纶易起球'],
        sizeChart: hasSizeChartImage
          ? [
              {
                size: 'M',
                garmentLengthCm: 62,
                pantsLengthCm: null,
                chestCm: 104,
                waistCm: null,
                hipCm: null,
                shoulderCm: 42,
                sleeveCm: 56,
                recommendedWeightKgRange: [48, 55],
              },
            ]
          : [],
      },
      null,
      2,
    ),
  ]
    .filter(Boolean)
    .join('\n');
}

function extractAssistantTextFromChatCompletion(payload: unknown): string {
  if (!payload || typeof payload !== 'object') {
    throw new VlmAnalyzerError('UPSTREAM_EMPTY_RESPONSE', '多模态模型返回为空', 502);
  }
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new VlmAnalyzerError('UPSTREAM_EMPTY_CHOICES', '多模态模型未返回候选结果', 502);
  }

  const first = choices[0] as {
    message?: { content?: unknown };
  };
  const content = first?.message?.content;
  if (typeof content === 'string' && content.trim()) {
    return content;
  }
  if (Array.isArray(content)) {
    const joined = content
      .map(part => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text;
        }
        return '';
      })
      .join('\n')
      .trim();
    if (joined) return joined;
  }

  throw new VlmAnalyzerError('UPSTREAM_EMPTY_CONTENT', '多模态模型未返回文本解析内容', 502);
}

async function analyzeWithOpenAiCompatibleVlm(
  provider: 'zhipu' | 'dashscope',
  input: VlmAnalyzeInput,
): Promise<ParsedGarmentSpecs> {
  const isZhipu = provider === 'zhipu';
  const endpoint = isZhipu ? ZHIPU_CHAT_COMPLETIONS_URL : DASHSCOPE_COMPAT_CHAT_URL;
  const model = resolveConfiguredVlmModel(provider);

  const envKey = isZhipu ? process.env.ZHIPU_API_KEY?.trim() : process.env.DASHSCOPE_API_KEY?.trim();
  const apiKey = input.byokApiKey?.trim() || envKey || '';

  if (!apiKey) {
    const keyEnvName = isZhipu ? 'ZHIPU_API_KEY' : 'DASHSCOPE_API_KEY';
    const providerLabel = isZhipu ? '智谱 GLM-4V-Flash' : '阿里云百炼 Qwen-VL';
    throw new VlmAnalyzerError(
      'MISSING_VLM_API_KEY',
      `当前多模态通道为 ${providerLabel}，但尚未配置 ${keyEnvName}（可在 .env 中填写、在页面填入 BYOK 密钥，或将 VLM_PROVIDER 设为 mock）`,
      503,
    );
  }

  const chartImages = resolveSizeChartImages(input);
  const hasChart = chartImages.length > 0;
  const contentParts: Array<
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string } }
  > = [
    {
      type: 'text',
      text: buildVlmExtractionPrompt(chartImages.length, input.clientHintColor),
    },
    {
      type: 'image_url',
      image_url: { url: input.garmentImage.canonicalDataUrl },
    },
  ];

  for (const chartImg of chartImages) {
    contentParts.push({
      type: 'image_url',
      image_url: { url: chartImg.canonicalDataUrl },
    });
  }

  const fetchFn = input.fetchImpl ?? globalThis.fetch;
  const timeoutMs = Math.max(3000, Math.min(60000, input.timeoutMs ?? 25000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let jsonPayload: unknown;
  try {
    let response: Response;
    try {
      response = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          messages: [
            {
              role: 'user',
              content: contentParts,
            },
          ],
        }),
        signal: controller.signal,
      });
    } catch (err) {
      if ((err instanceof Error && err.name === 'AbortError') || controller.signal.aborted) {
        throw new VlmAnalyzerError(
          'UPSTREAM_TIMEOUT',
          '国内多模态识衣服务响应超时，请稍后重试或检查网络连接',
          504,
        );
      }
      throw new VlmAnalyzerError(
        'UPSTREAM_NETWORK_ERROR',
        '连接国内多模态识衣接口失败，请检查网络或切换至 Mock 模式',
        502,
      );
    }

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new VlmAnalyzerError(
          'UPSTREAM_AUTH_FAILED',
          '多模态模型 API Key 鉴权未通过，请检查服务端密钥或 BYOK 密钥是否有效',
          401,
        );
      }
      if (response.status === 429) {
        throw new VlmAnalyzerError(
          'UPSTREAM_RATE_LIMITED',
          '多模态模型触发并发或频率限制，请稍等几秒后重试',
          429,
        );
      }
      throw new VlmAnalyzerError(
        'UPSTREAM_HTTP_ERROR',
        `多模态识衣上游返回异常状态码 (${response.status})，请稍后重试`,
        502,
      );
    }

    try {
      jsonPayload = await response.json();
    } catch (err) {
      if ((err instanceof Error && err.name === 'AbortError') || controller.signal.aborted) {
        throw new VlmAnalyzerError(
          'UPSTREAM_BODY_TIMEOUT',
          '国内多模态识衣服务已响应但读取响应体超时，请稍后重试',
          504,
        );
      }
      throw new VlmAnalyzerError(
        'UPSTREAM_INVALID_JSON_BODY',
        '多模态识衣上游返回了非 JSON 响应体',
        502,
      );
    }
  } finally {
    clearTimeout(timer);
  }

  const assistantText = extractAssistantTextFromChatCompletion(jsonPayload);
  const extractedObject = extractFirstJsonObject(assistantText);
  assertMeaningfulUpstreamGarmentObject(extractedObject);

  return sanitizeParsedGarmentSpecs(extractedObject, {
    hasSizeChartImage: hasChart,
    provider,
    model,
    parserVersion: VLM_SPECS_PARSER_VERSION,
    clientHintColor: input.clientHintColor,
    usedByok: Boolean(input.byokApiKey?.trim()),
  });
}

export async function analyzeGarmentWithVlm(input: VlmAnalyzeInput): Promise<ParsedGarmentSpecs> {
  const provider = input.provider ?? resolveConfiguredVlmProvider();
  if (provider === 'mock') {
    return analyzeWithMockEngine(input);
  }
  return analyzeWithOpenAiCompatibleVlm(provider, input);
}

export function sanitizeOutfitHarmony(raw: unknown): OutfitHarmonyReport | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const out: Partial<OutfitHarmonyReport> = {};

  for (const key of OUTFIT_HARMONY_KEYS) {
    const entry = obj[key];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const item = entry as { score?: unknown; note?: unknown };
    let num: number;
    if (typeof item.score === 'number') {
      num = item.score;
    } else if (typeof item.score === 'string' && item.score.trim() !== '') {
      num = Number(item.score.trim());
    } else {
      return null;
    }
    if (!Number.isFinite(num)) return null;
    out[key] = {
      score: clampScore(num),
      note: cleanText(item.note, '结构与质感匹配待进一步上身确认', 60),
    };
  }

  return out as OutfitHarmonyReport;
}

export function sanitizeFashionDirectorEvaluation(
  raw: Record<string, unknown>,
  options: {
    isOutfitMode: boolean;
    provider: VlmProviderKind;
    model: string;
  },
): FashionDirectorEvaluation {
  const dimensionScores = sanitizeDimensionScores(raw.dimensionScores);
  const directorVerdict = cleanNullableText(raw.directorVerdict, 120);
  const upgradeTip = cleanNullableText(raw.upgradeTip, 120);
  const outfitHarmony = options.isOutfitMode ? sanitizeOutfitHarmony(raw.outfitHarmony) : null;

  if (!dimensionScores && !directorVerdict && !upgradeTip && !outfitHarmony) {
    throw new VlmAnalyzerError('UPSTREAM_PARSE_ERROR', '时尚总监阶段未返回有效评分与点评字段', 502);
  }

  return {
    directorVerdict,
    upgradeTip,
    ...(dimensionScores ? { dimensionScores } : {}),
    outfitHarmony,
    meta: {
      provider: options.provider,
      model: options.model,
      stage: 'director',
      evaluatedAt: new Date().toISOString(),
    },
  };
}

function buildGarmentFactSummary(specs: ParsedGarmentSpecs): string {
  const fabricDesc =
    specs.fabricComposition.length > 0
      ? specs.fabricComposition
          .map(f => `${f.material}${f.percentage !== null ? `${f.percentage}%` : ''}`)
          .join('/')
      : specs.fabricFeelSummary;
  return [
    specs.garmentName,
    `品类:${specs.subCategory}`,
    `主色:${specs.primaryColor}`,
    `版型:${specs.silhouette}`,
    `衣长:${specs.lengthClass}`,
    specs.waistline ? `腰线:${specs.waistline}` : '',
    `面料:${fabricDesc}`,
  ]
    .filter(Boolean)
    .join('；');
}

function evaluateWithMockDirector(input: FashionDirectorInput): FashionDirectorEvaluation {
  const extraImages = (input.outfitImages ?? []).slice(0, MAX_OUTFIT_EXTRA_IMAGES);
  const isOutfitMode = extraImages.length > 0;
  const hashVal = Number.parseInt(input.garmentImage.sha256.slice(0, 2), 16) || 0;
  const spread = (hashVal % 18) - 8; // -8..+9 for differentiated mock demo scores
  const color = input.specs.primaryColor;
  const silhouette = input.specs.silhouette;
  const isLoose = silhouette === 'loose' || silhouette === 'oversized';

  const directorVerdict = isOutfitMode
    ? `【Mock演示】${color}${input.specs.subCategory}与下装搭出清晰松紧层次，视觉重心稳在腰线以上，通勤出街都有完整度。`
    : `【Mock演示】${color}${input.specs.subCategory}轮廓干净利落，但${isLoose ? '肩背放量偏大，容易横向膨胀' : '领口与材质对比度偏弱'}，靠内搭提亮才能穿出高级感。`;

  const upgradeTip = isOutfitMode
    ? '把鞋履换成尖头深咖短靴或厚底乐福鞋，延伸脚背线条，整套利落度立刻抬升一档。'
    : `内搭换成炭灰或奶白细坑条修身针织，拉开明度与材质肌理对比，比单穿更能凸显${input.specs.subCategory}轮廓。`;

  const dimensionScores: Partial<DimensionRawScoreMap> = {
    fabric: {
      score: clampScore(78 + spread),
      pros: [`${input.specs.subCategory}表面纹理紧实，上镜不易显廉价折痕`],
      cons: ['混纺占比偏高部位长期摩擦仍需防范起球'],
    },
    warmth: {
      score: clampScore(68 + (hashVal % 24) - 6),
      pros: ['可作秋冬内搭或春季单穿的叠穿厚度'],
      cons: ['大风低温天气单穿领口与袖口漏风明显'],
    },
    fit: {
      score: clampScore(74 + spread),
      pros: [isLoose ? '廓形留白足，对腰腹包容度高' : '肩线利落，上身不显拖沓'],
      cons: [isLoose ? '小个子不塞衣角易把五五分放大' : '肩宽或手臂偏圆润需留足余量'],
    },
    appearance: {
      score: clampScore(82 - (hashVal % 15)),
      pros: [`${color}明度克制，与暖驼/炭灰等冬季色系容易拉开层次`],
      cons: ['若全身同明度平铺，容易缺少视觉焦点'],
    },
    style: {
      score: clampScore(76 + (hashVal % 20) - 8),
      pros: ['剪裁克制，靠配饰即可切换通勤与松弛约会氛围'],
      cons: ['缺少标志性细节设计，平替辨识度偏弱'],
    },
    value: {
      score: clampScore(
        typeof input.scoringContext?.priceCny === 'number' && input.scoringContext.priceCny > 500
          ? 62 + (hashVal % 12)
          : 79 + (hashVal % 12) - 5,
      ),
      pros: ['单品跨季节利用率高，能高频进入日常衣橱轮换'],
      cons: ['若只为单次场合购入，回本周期偏长'],
    },
  };

  const outfitHarmony: OutfitHarmonyReport | null = isOutfitMode
    ? {
        trend: { score: clampScore(84 + spread % 6), note: '符合当季静奢/松弛感叠穿主线' },
        color: { score: clampScore(81 - (hashVal % 10)), note: '主色压阵稳妥，建议加一处小面积亮色呼应' },
        proportion: { score: clampScore(77 + (hashVal % 14) - 5), note: '突出高腰线后腿长比例更显修长' },
        silhouette: { score: clampScore(80 + spread % 7), note: '松紧对比明确，不会上下同时膨胀' },
        fabricMix: { score: clampScore(75 + (hashVal % 16) - 6), note: '挺括外层与柔软内搭形成清晰肌理反差' },
      }
    : null;

  return {
    directorVerdict,
    upgradeTip,
    dimensionScores,
    outfitHarmony,
    meta: {
      provider: 'mock',
      model: resolveConfiguredVlmModel('mock'),
      stage: 'director',
      evaluatedAt: new Date().toISOString(),
    },
  };
}

/**
 * Stage 2: Lightweight Fashion Director call (`temperature: 0.65`, default timeout 20s).
 * Supports 1 garment image or up to 4 outfit images (primary + up to 3 extra slot garments).
 */
export async function evaluateWithFashionDirector(
  input: FashionDirectorInput,
): Promise<FashionDirectorEvaluation> {
  const provider = input.provider ?? resolveConfiguredVlmProvider();
  if (provider === 'mock') {
    return evaluateWithMockDirector(input);
  }

  const extraImages = (input.outfitImages ?? []).slice(0, MAX_OUTFIT_EXTRA_IMAGES);
  const allImages = [input.garmentImage, ...extraImages];
  const isOutfitMode = allImages.length >= 2;

  const model = resolveConfiguredVlmModel(provider);
  const endpoint =
    provider === 'zhipu' ? ZHIPU_CHAT_COMPLETIONS_URL : DASHSCOPE_COMPAT_CHAT_URL;
  const isZhipu = provider === 'zhipu';
  const envKey = isZhipu ? process.env.ZHIPU_API_KEY?.trim() : process.env.DASHSCOPE_API_KEY?.trim();
  const apiKey = input.byokApiKey?.trim() || envKey || '';
  if (!apiKey) {
    throw new VlmAnalyzerError(
      'MISSING_VLM_API_KEY',
      '缺少多模态 API Key，跳过时尚总监第二阶段点评',
      503,
    );
  }

  const promptText = buildFashionDirectorPrompt({
    imageCount: allImages.length,
    garmentSummary: buildGarmentFactSummary(input.specs),
    priceCny: input.scoringContext?.priceCny,
    heightCm: input.scoringContext?.heightCm,
    weightKg: input.scoringContext?.weightKg,
    bodyShape: input.scoringContext?.bodyShape,
    skinTone: input.scoringContext?.skinTone,
    wardrobeSummary: input.scoringContext?.wardrobeSummary,
    dimensionPreferences: input.scoringContext?.dimensionPreferences,
    now: input.now,
  });

  const contentParts: Array<
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string } }
  > = [{ type: 'text', text: promptText }];
  for (const img of allImages) {
    contentParts.push({
      type: 'image_url',
      image_url: { url: img.canonicalDataUrl },
    });
  }

  const fetchFn = input.fetchImpl ?? globalThis.fetch;
  const timeoutMs = Math.max(3000, Math.min(45000, input.timeoutMs ?? 20000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let jsonPayload: unknown;
  try {
    let response: Response;
    try {
      response = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.65,
          messages: [{ role: 'user', content: contentParts }],
        }),
        signal: controller.signal,
      });
    } catch (err) {
      if ((err instanceof Error && err.name === 'AbortError') || controller.signal.aborted) {
        throw new VlmAnalyzerError('UPSTREAM_TIMEOUT', '时尚总监点评响应超时', 504);
      }
      throw new VlmAnalyzerError('UPSTREAM_NETWORK_ERROR', '连接时尚总监点评接口失败', 502);
    }

    if (!response.ok) {
      throw new VlmAnalyzerError(
        'UPSTREAM_HTTP_ERROR',
        `时尚总监点评上游返回异常状态码 (${response.status})`,
        502,
      );
    }

    try {
      jsonPayload = await response.json();
    } catch (err) {
      if ((err instanceof Error && err.name === 'AbortError') || controller.signal.aborted) {
        throw new VlmAnalyzerError('UPSTREAM_BODY_TIMEOUT', '读取时尚总监点评响应体超时', 504);
      }
      throw new VlmAnalyzerError('UPSTREAM_INVALID_JSON_BODY', '时尚总监点评返回非 JSON', 502);
    }
  } finally {
    clearTimeout(timer);
  }

  const assistantText = extractAssistantTextFromChatCompletion(jsonPayload);
  const extractedObject = extractFirstJsonObject(assistantText);

  return sanitizeFashionDirectorEvaluation(extractedObject, {
    isOutfitMode,
    provider,
    model,
  });
}
