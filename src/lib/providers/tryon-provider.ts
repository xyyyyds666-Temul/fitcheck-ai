import { getPresetAvatarById } from '../preset-avatars';
import { type TryOnProviderKind, parseTryOnProviderEnv } from '../quota';
import type { TryOnAvatarSource, TryOnSlotKey, TryOnSpeedMode } from '../tryon-shared';
import { type ValidatedImagePayload, detectMimeFromMagicBytes } from './vlm-analyzer';

export const MOCK_TRYON_MODEL_ID = 'fitcheck-mock-tryon-v1';
export const DEFAULT_DASHSCOPE_FAST_TRYON_MODEL = 'aitryon';
export const DEFAULT_DASHSCOPE_TRYON_MODEL = 'aitryon-plus';
export const DEFAULT_VOLCENGINE_TRYON_MODEL = 'doubao-seedream-5-0-pro-260628';
export const DEFAULT_VOLCENGINE_IMAGE_SIZE = '1024x1536';

const ALLOWED_VOLCENGINE_IMAGE_SIZES = new Set([
  '1024x1536',
  '1024x1024',
  '1536x2048',
  '2K',
]);

export type VolcengineResponseFormat = 'url' | 'b64_json';

export function resolveVolcengineResponseFormat(override?: string | null): VolcengineResponseFormat {
  const raw = (override ?? process.env.TRYON_VOLCENGINE_RESPONSE_FORMAT ?? '').trim().toLowerCase();
  if (raw === 'url' || raw === 'b64_json') {
    return raw;
  }
  return 'b64_json';
}

export function resolveVolcengineImageSize(override?: string | null): string {
  const raw = (override ?? process.env.TRYON_IMAGE_SIZE ?? '').trim();
  if (raw && ALLOWED_VOLCENGINE_IMAGE_SIZES.has(raw)) {
    return raw;
  }
  return DEFAULT_VOLCENGINE_IMAGE_SIZE;
}

const DASHSCOPE_TRYON_SYNTHESIS_URL =
  'https://dashscope.aliyuncs.com/api/v1/services/aigc/image2image/image-synthesis';
const DASHSCOPE_TASK_STATUS_BASE_URL = 'https://dashscope.aliyuncs.com/api/v1/tasks/';
const VOLCENGINE_IMAGE_GENERATION_URL =
  'https://ark.cn-beijing.volces.com/api/v3/images/generations';

const MAX_RESULT_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB safety ceiling for fetched result image
const DEFAULT_TRYON_TIMEOUT_MS = 90_000;
const MIN_TRYON_TIMEOUT_MS = 10_000;
const MAX_TRYON_TIMEOUT_MS = 180_000;
const DEFAULT_MAX_POLL_ATTEMPTS = 12;

export function resolveTryOnTimeoutMs(overrideMs?: number): number {
  if (typeof overrideMs === 'number' && Number.isFinite(overrideMs)) {
    return Math.min(MAX_TRYON_TIMEOUT_MS, Math.max(100, Math.round(overrideMs)));
  }
  const raw = Number.parseInt(process.env.TRYON_TIMEOUT_MS ?? '', 10);
  if (Number.isFinite(raw) && raw >= MIN_TRYON_TIMEOUT_MS && raw <= MAX_TRYON_TIMEOUT_MS) {
    return raw;
  }
  return DEFAULT_TRYON_TIMEOUT_MS;
}

export class TryOnProviderError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly isClearlyUnbilled: boolean;

  constructor(
    code: string,
    message: string,
    statusCode = 400,
    options?: { isClearlyUnbilled?: boolean },
  ) {
    super(message);
    this.name = 'TryOnProviderError';
    this.code = code;
    this.statusCode = statusCode;
    this.isClearlyUnbilled = options?.isClearlyUnbilled ?? false;
  }
}

export interface TryOnSlotInput {
  slot: TryOnSlotKey;
  label: string;
  analysisId: string | null;
  image: ValidatedImagePayload | null;
}

export function computeDashScopePollDelayMs(
  attempt: number,
  explicitPollIntervalMs?: number,
): number {
  if (typeof explicitPollIntervalMs === 'number') {
    return explicitPollIntervalMs;
  }
  return attempt <= 3 ? 2_000 : 800;
}

export interface TryOnProviderRequest {
  avatarSource: TryOnAvatarSource;
  presetAvatarId: string | null;
  avatarImage: ValidatedImagePayload | null;
  activeSlots: TryOnSlotInput[];
  provider: TryOnProviderKind;
  byokApiKey: string | null;
  speedMode?: TryOnSpeedMode;
  timeoutMs?: number;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  fetchImpl?: typeof fetch;
}

export interface TryOnProviderTimings {
  upstreamSubmitMs: number;
  upstreamInferMs: number;
  resultDecodeMs: number;
}

export interface TryOnProviderResult {
  resultImageDataUrl: string;
  provider: TryOnProviderKind;
  model: string;
  usedByok: boolean;
  speedMode: TryOnSpeedMode;
  timings: TryOnProviderTimings;
}

function elapsedMsSince(startMs: number): number {
  return Math.max(0, Math.round(Date.now() - startMs));
}

export function resolveConfiguredTryOnProvider(): TryOnProviderKind {
  return parseTryOnProviderEnv(process.env.TRYON_PROVIDER);
}

export function resolveConfiguredTryOnModel(
  provider: TryOnProviderKind,
  speedMode: TryOnSpeedMode = 'quality',
): string {
  if (provider === 'dashscope') {
    if (speedMode === 'fast') {
      const fastCustom = process.env.TRYON_DASHSCOPE_FAST_MODEL?.trim();
      return fastCustom || DEFAULT_DASHSCOPE_FAST_TRYON_MODEL;
    }
    const custom = process.env.TRYON_DASHSCOPE_MODEL?.trim();
    return custom || DEFAULT_DASHSCOPE_TRYON_MODEL;
  }
  if (provider === 'volcengine') {
    if (speedMode === 'fast') {
      const fastCustom = process.env.TRYON_VOLCENGINE_FAST_MODEL?.trim();
      if (fastCustom) return fastCustom;
    }
    const custom = process.env.TRYON_VOLCENGINE_MODEL?.trim();
    return custom || DEFAULT_VOLCENGINE_TRYON_MODEL;
  }
  return MOCK_TRYON_MODEL_ID;
}

/**
 * Volcengine Seedream Flash / Lite models reject `optimize_prompt_options.mode = "fast"`
 * with HTTP 400 (`must be one of: standard`). Only send it for Pro / custom models.
 */
export function supportsVolcengineFastPromptOptimize(model: string): boolean {
  return !/-(?:flash|lite)(?:[-_]|$)/i.test(model.trim());
}

/**
 * Strictly isolated Try-On API Key resolution.
 * MUST NEVER fall back to VLM keys (`DASHSCOPE_API_KEY`, `ZHIPU_API_KEY`).
 */
export function resolveTryOnApiKey(
  provider: TryOnProviderKind,
  byokApiKey?: string | null,
): string | null {
  if (provider === 'mock') return null;

  const trimmedByok = byokApiKey?.trim();
  if (trimmedByok) return trimmedByok;

  if (provider === 'dashscope') {
    const envKey = process.env.TRYON_DASHSCOPE_API_KEY?.trim();
    return envKey || null;
  }
  if (provider === 'volcengine') {
    const envKey = process.env.TRYON_VOLCENGINE_API_KEY?.trim();
    return envKey || null;
  }
  return null;
}

export function assertTryOnApiKeyPresent(
  provider: TryOnProviderKind,
  byokApiKey?: string | null,
): string {
  if (provider === 'mock') return '';
  const apiKey = resolveTryOnApiKey(provider, byokApiKey);
  if (!apiKey) {
    const envName =
      provider === 'dashscope' ? 'TRYON_DASHSCOPE_API_KEY' : 'TRYON_VOLCENGINE_API_KEY';
    throw new TryOnProviderError(
      'MISSING_TRYON_API_KEY',
      `试穿服务尚未配置专用密钥（环境变量 ${envName}）。试穿密钥与识衣密钥完全隔离，不会自动复用识衣 Key。`,
      503,
      { isClearlyUnbilled: true },
    );
  }
  return apiKey;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function buildMockTryOnSvgDataUrl(input: TryOnProviderRequest): string {
  const avatarDesc =
    input.avatarSource === 'L1_PRESET'
      ? `L1 素体 · ${getPresetAvatarById(input.presetAvatarId).label}`
      : input.avatarSource === 'L2_BLUR_FACE'
        ? 'L2 本地遮脸全身照'
        : 'L3 本机真人全身照';

  const slotColorMap: Record<TryOnSlotKey, string> = {
    top: '#f97316',
    bottom: '#3b82f6',
    outerwear: '#10b981',
    accessory: '#a855f7',
  };
  const slotNameMap: Record<TryOnSlotKey, string> = {
    top: '上装',
    bottom: '下装',
    outerwear: '外套',
    accessory: '配饰',
  };

  const slotBadges = input.activeSlots
    .map((item, idx) => {
      const y = 306 + idx * 44;
      const color = slotColorMap[item.slot];
      const safeLabel = escapeXml(item.label.slice(0, 18));
      return `
        <g>
          <rect x="48" y="${y}" width="384" height="34" rx="10" fill="#ffffff" stroke="${color}" stroke-width="1.5"/>
          <rect x="58" y="${y + 7}" width="54" height="20" rx="6" fill="${color}"/>
          <text x="85" y="${y + 21}" text-anchor="middle" font-family="sans-serif" font-size="11" font-weight="700" fill="#ffffff">${slotNameMap[item.slot]}</text>
          <text x="124" y="${y + 22}" font-family="sans-serif" font-size="13" fill="#18181b">${safeLabel}</text>
        </g>`;
    })
    .join('\n');

  const safeAvatarDesc = escapeXml(avatarDesc);
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="480" height="600" viewBox="0 0 480 600">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#fafaf9"/>
      <stop offset="100%" stop-color="#f4f4f5"/>
    </linearGradient>
  </defs>
  <rect width="480" height="600" rx="24" fill="url(#bg)"/>
  <rect x="20" y="20" width="440" height="560" rx="18" fill="#ffffff" stroke="#e4e4e7" stroke-width="1.5"/>
  <rect x="36" y="36" width="210" height="26" rx="13" fill="#fef3c7" stroke="#f59e0b" stroke-width="1"/>
  <text x="141" y="53" text-anchor="middle" font-family="sans-serif" font-size="11" font-weight="700" fill="#92400e">Mock 零费用试穿示意图</text>
  <text x="442" y="53" text-anchor="end" font-family="sans-serif" font-size="11" fill="#71717a">防漂移 · 原始底座直合</text>

  <!-- Minimal silhouette preview -->
  <circle cx="240" cy="118" r="24" fill="#e4e4e7"/>
  <path d="M196 164 C196 150 284 150 284 164 L296 248 L266 250 L260 206 L220 206 L214 250 L184 248 Z" fill="#fdba74" opacity="0.88"/>
  <path d="M212 212 L268 212 L274 282 L246 282 L240 244 L234 282 L206 282 Z" fill="#93c5fd" opacity="0.9"/>

  <text x="240" y="294" text-anchor="middle" font-family="sans-serif" font-size="12" font-weight="600" fill="#3f3f46">底座：${safeAvatarDesc}</text>

  ${slotBadges}

  <rect x="36" y="502" width="408" height="58" rx="12" fill="#f4f4f5"/>
  <text x="240" y="527" text-anchor="middle" font-family="sans-serif" font-size="12" font-weight="700" fill="#18181b">本次未调用付费生图（开发/测试默认 Mock 通道）</text>
  <text x="240" y="546" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#71717a">服务端零落盘 · 成片仅存当前浏览器内存 / IndexedDB</text>
</svg>`;

  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'AbortError' || err.message.toLowerCase().includes('aborted'))
  );
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<{ status: number; ok: boolean; body: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (err) {
    clearTimeout(timer);
    if (isAbortError(err)) {
      throw new TryOnProviderError(
        'UPSTREAM_TIMEOUT',
        '试穿模型响应超时，本次计费状态不确定，已保守保留当日全局实模计数。',
        504,
        { isClearlyUnbilled: false },
      );
    }
    throw new TryOnProviderError(
      'UPSTREAM_NETWORK_ERROR',
      '无法连接到试穿模型服务，本次未计费。',
      502,
      { isClearlyUnbilled: true },
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    clearTimeout(timer);
    if (response.ok) {
      throw new TryOnProviderError(
        'UPSTREAM_INVALID_JSON_BODY',
        '试穿模型返回内容无法解析，计费状态不确定。',
        502,
        { isClearlyUnbilled: false },
      );
    }
    body = null;
  } finally {
    clearTimeout(timer);
  }

  return { status: response.status, ok: response.ok, body };
}

export interface UpstreamErrorDetail {
  code: string | null;
  param: string | null;
  type: string | null;
  message: string | null;
  requestId: string | null;
  isSafetyBlocked: boolean;
  isCopyrightBlocked: boolean;
}

const UPSTREAM_COPYRIGHT_BLOCK_RE = /PolicyViolation|copyright|版权|商标|知识产权/i;
const UPSTREAM_SAFETY_BLOCK_RE =
  /SensitiveContent|ContentFilter|PrivacyInformation|PolicyViolation|InappropriateContent|inappropriate\s+content|DataInspectionFailed|Safety|Risk|违规|敏感|审核/i;

export function sanitizeUpstreamErrorText(
  raw: string,
  maxLen = 220,
  knownSecrets?: ReadonlyArray<string | null | undefined>,
): string {
  let text = raw;
  if (knownSecrets && knownSecrets.length > 0) {
    for (const secret of knownSecrets) {
      const cleaned = secret?.trim();
      if (cleaned && cleaned.length >= 6) {
        text = text.replaceAll(cleaned, '[redacted-key]');
      }
    }
  }

  text = text
    .replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=_\-]+/gi, '[image-redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, 'Bearer [redacted]')
    .replace(/((?:api[_-]?key|authorization|x-api-key|token)\s*[:=]\s*["']?)[^\s"',;}\]]+/gi, '$1[redacted]')
    .replace(/\b(?:sk|ak|ark|key)[-_][A-Za-z0-9_\-]{8,}\b/gi, '[redacted]')
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[redacted]@')
    .replace(/(https?:\/\/[^\s?#]+)[?#][^\s]+/gi, '$1?[redacted]')
    .replace(/[A-Za-z0-9+/=_\-]{80,}/g, '[redacted]')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (text.length > maxLen) {
    text = `${text.slice(0, maxLen)}…`;
  }
  return text;
}

export function extractUpstreamErrorDetail(
  body: unknown,
  knownSecrets?: ReadonlyArray<string | null | undefined>,
): UpstreamErrorDetail {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {
      code: null,
      param: null,
      type: null,
      message: null,
      requestId: null,
      isSafetyBlocked: false,
      isCopyrightBlocked: false,
    };
  }

  const root = body as Record<string, unknown>;
  const errObj =
    root.error && typeof root.error === 'object' && !Array.isArray(root.error)
      ? (root.error as Record<string, unknown>)
      : null;

  const rawCode = typeof errObj?.code === 'string' ? errObj.code : typeof root.code === 'string' ? root.code : null;
  const rawParam = typeof errObj?.param === 'string' ? errObj.param : null;
  const rawType = typeof errObj?.type === 'string' ? errObj.type : null;
  const rawMessage =
    typeof errObj?.message === 'string'
      ? errObj.message
      : typeof root.message === 'string'
        ? root.message
        : null;

  let rawRequestId: string | null =
    typeof errObj?.request_id === 'string'
      ? errObj.request_id
      : typeof root.request_id === 'string'
        ? root.request_id
        : null;

  let cleanedRawMessage = rawMessage;
  if (rawMessage) {
    const reqMatch = /Request id:\s*([A-Za-z0-9_-]+)/i.exec(rawMessage);
    if (reqMatch) {
      if (!rawRequestId) rawRequestId = reqMatch[1];
      cleanedRawMessage = rawMessage.replace(/\s*Request id:\s*[A-Za-z0-9_-]+\.?\s*/gi, ' ').trim();
    }
  }

  const code = rawCode ? sanitizeUpstreamErrorText(rawCode, 80, knownSecrets) || null : null;
  const param = rawParam ? sanitizeUpstreamErrorText(rawParam, 80, knownSecrets) || null : null;
  const type = rawType ? sanitizeUpstreamErrorText(rawType, 60, knownSecrets) || null : null;
  const requestId = rawRequestId
    ? sanitizeUpstreamErrorText(rawRequestId, 80, knownSecrets) || null
    : null;
  const message = cleanedRawMessage
    ? sanitizeUpstreamErrorText(cleanedRawMessage, 220, knownSecrets) || null
    : null;

  const combined = [code, type, message].filter(Boolean).join(' ');
  const isCopyrightBlocked = UPSTREAM_COPYRIGHT_BLOCK_RE.test(combined);
  const isSafetyBlocked = UPSTREAM_SAFETY_BLOCK_RE.test(combined) || isCopyrightBlocked;

  return {
    code,
    param,
    type,
    message,
    requestId,
    isSafetyBlocked,
    isCopyrightBlocked,
  };
}

function mapUpstreamHttpFailure(
  status: number,
  contextLabel: string,
  body?: unknown,
  logMeta?: {
    provider: TryOnProviderKind;
    model: string;
    apiKey?: string | null;
    isClearlyUnbilledOverride?: boolean;
  },
): TryOnProviderError {
  const knownSecrets = logMeta?.apiKey ? [logMeta.apiKey] : undefined;
  const detail = extractUpstreamErrorDetail(body, knownSecrets);
  console.warn('[tryon-provider] upstream HTTP failure', {
    provider: logMeta?.provider ?? 'unknown',
    model: logMeta?.model ?? 'unknown',
    status,
    upstreamCode: detail.code,
    upstreamParam: detail.param,
    requestId: detail.requestId,
    upstreamMessage: detail.message,
  });

  const forceUncertain = logMeta?.isClearlyUnbilledOverride === false;
  const billingNote = forceUncertain
    ? '计费状态不确定，已保守保留当日额度计数'
    : '本次未扣除每日免费额度';

  if (status === 401 || status === 403) {
    const suffix = detail.code ? `（${detail.code}）` : '';
    const uncertainSuffix = forceUncertain ? `（${billingNote}）` : '';
    return new TryOnProviderError(
      'UPSTREAM_AUTH_FAILED',
      `${contextLabel}密钥无效或无权限${suffix}，请检查试穿专用 API Key。${uncertainSuffix}`,
      401,
      { isClearlyUnbilled: !forceUncertain },
    );
  }
  if (status === 429) {
    const suffix = detail.code ? `（${detail.code}）` : '';
    const uncertainSuffix = forceUncertain ? `（${billingNote}）` : '';
    return new TryOnProviderError(
      'UPSTREAM_RATE_LIMITED',
      `${contextLabel}触发限流${suffix}，请稍后再试。${uncertainSuffix}`,
      429,
      { isClearlyUnbilled: !forceUncertain },
    );
  }
  if (status >= 400 && status < 500) {
    if (detail.isCopyrightBlocked) {
      const codeTag = detail.code ? `（${detail.code}）` : '';
      const reason = detail.message || '输出画面可能涉及版权或品牌标识限制';
      return new TryOnProviderError(
        'UPSTREAM_BAD_REQUEST',
        `${contextLabel}触发版权或品牌标识审核拦截${codeTag}：${reason}。常见于单品含明显大牌 Logo / 卡通 IP / 电商水印，或底图命中版权模特图库；建议裁剪掉角落水印或更换无明显 Logo 的单品/自拍全身照后重试（${billingNote}）。`,
        502,
        { isClearlyUnbilled: !forceUncertain },
      );
    }
    if (detail.isSafetyBlocked) {
      const codeTag = detail.code ? `（${detail.code}）` : '';
      const reason = detail.message || '输入图片或生成画面未通过平台安全/隐私策略';
      return new TryOnProviderError(
        'UPSTREAM_BAD_REQUEST',
        `${contextLabel}触发内容/实人安全审核拦截${codeTag}：${reason}。请更换一张清晰正面、着装常规的全身照或商品图后重试（${billingNote}）。`,
        502,
        { isClearlyUnbilled: !forceUncertain },
      );
    }
    if (detail.code || detail.param || detail.message) {
      const tag = [detail.code, detail.param ? `param: ${detail.param}` : null]
        .filter(Boolean)
        .join(' / ');
      const suffix = tag ? `，${tag}` : '';
      const msgPart = detail.message ? `：${detail.message}` : '。';
      const uncertainSuffix = forceUncertain ? `（${billingNote}）` : '';
      return new TryOnProviderError(
        'UPSTREAM_BAD_REQUEST',
        `${contextLabel}拒绝了本次请求参数（HTTP ${status}${suffix}）${msgPart}${uncertainSuffix}`,
        502,
        { isClearlyUnbilled: !forceUncertain },
      );
    }
    return new TryOnProviderError(
      'UPSTREAM_BAD_REQUEST',
      `${contextLabel}拒绝了本次请求参数（HTTP ${status}）${forceUncertain ? `，${billingNote}。` : '。'}`,
      502,
      { isClearlyUnbilled: !forceUncertain },
    );
  }
  const suffix = detail.code ? `，${detail.code}` : '';
  return new TryOnProviderError(
    'UPSTREAM_HTTP_ERROR',
    `${contextLabel}服务异常（HTTP ${status}${suffix}），计费状态不确定。`,
    502,
    { isClearlyUnbilled: false },
  );
}

const ALLOWED_RESULT_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'application/octet-stream',
]);
const BASE64_DATA_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function assertValidResultDataUrl(dataUrl: string): string {
  const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
  if (!match) {
    throw new TryOnProviderError(
      'UPSTREAM_PARSE_ERROR',
      '试穿模型返回的图片 Data URL 格式无效。',
      502,
      { isClearlyUnbilled: false },
    );
  }
  const compactB64 = match[2].replace(/\s+/g, '');
  if (!BASE64_DATA_RE.test(compactB64)) {
    throw new TryOnProviderError(
      'UPSTREAM_PARSE_ERROR',
      '试穿模型返回的 Base64 数据损坏。',
      502,
      { isClearlyUnbilled: false },
    );
  }
  const decodedBytes = Buffer.from(compactB64, 'base64');
  if (decodedBytes.byteLength === 0 || decodedBytes.byteLength > MAX_RESULT_IMAGE_BYTES) {
    throw new TryOnProviderError(
      'UPSTREAM_RESULT_SIZE_INVALID',
      '试穿结果图体积异常，已拒绝返回。',
      502,
      { isClearlyUnbilled: false },
    );
  }
  const detectedMime = detectMimeFromMagicBytes(decodedBytes);
  if (!detectedMime) {
    throw new TryOnProviderError(
      'UPSTREAM_PARSE_ERROR',
      '试穿模型返回的图片文件头格式不受支持。',
      502,
      { isClearlyUnbilled: false },
    );
  }
  return `data:${detectedMime};base64,${compactB64}`;
}

async function fetchImageUrlAsDataUrl(
  imageUrl: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<string> {
  if (imageUrl.startsWith('data:')) {
    return assertValidResultDataUrl(imageUrl);
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(imageUrl);
  } catch {
    throw new TryOnProviderError(
      'UPSTREAM_PARSE_ERROR',
      '试穿模型返回的图片地址格式无效。',
      502,
      { isClearlyUnbilled: false },
    );
  }
  if (parsedUrl.protocol !== 'https:') {
    throw new TryOnProviderError(
      'UPSTREAM_PARSE_ERROR',
      '试穿模型返回的图片必须使用 HTTPS 协议。',
      502,
      { isClearlyUnbilled: false },
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(parsedUrl.toString(), {
      signal: controller.signal,
      redirect: 'error',
    });
    if (!res.ok) {
      throw new TryOnProviderError(
        'UPSTREAM_RESULT_FETCH_FAILED',
        `拉取试穿结果图失败（HTTP ${res.status}）。`,
        502,
        { isClearlyUnbilled: false },
      );
    }
    const contentType = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_RESULT_IMAGE_MIMES.has(contentType)) {
      throw new TryOnProviderError(
        'UPSTREAM_PARSE_ERROR',
        '试穿结果图 MIME 类型不受支持。',
        502,
        { isClearlyUnbilled: false },
      );
    }
    const arr = new Uint8Array(await res.arrayBuffer());
    if (arr.byteLength === 0 || arr.byteLength > MAX_RESULT_IMAGE_BYTES) {
      throw new TryOnProviderError(
        'UPSTREAM_RESULT_SIZE_INVALID',
        '试穿结果图体积异常，已拒绝返回。',
        502,
        { isClearlyUnbilled: false },
      );
    }
    const detectedMime = detectMimeFromMagicBytes(arr);
    if (!detectedMime) {
      throw new TryOnProviderError(
        'UPSTREAM_PARSE_ERROR',
        '试穿结果图文件头格式不受支持。',
        502,
        { isClearlyUnbilled: false },
      );
    }
    return `data:${detectedMime};base64,${Buffer.from(arr).toString('base64')}`;
  } catch (err) {
    if (err instanceof TryOnProviderError) throw err;
    throw new TryOnProviderError(
      'UPSTREAM_RESULT_FETCH_FAILED',
      '拉取试穿结果图超时或网络失败。',
      502,
      { isClearlyUnbilled: false },
    );
  } finally {
    clearTimeout(timer);
  }
}

async function runDashScopeTryOn(
  input: TryOnProviderRequest,
  apiKey: string,
  model: string,
): Promise<{ resultImageDataUrl: string; timings: TryOnProviderTimings }> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const timeoutMs = resolveTryOnTimeoutMs(input.timeoutMs);
  const maxPollAttempts = input.maxPollAttempts;
  const deadlineMs = Date.now() + timeoutMs;

  const hasAccessorySlot = input.activeSlots.some((s) => s.slot === 'accessory');
  const hasTopSlot = input.activeSlots.some((s) => s.slot === 'top');
  const hasOuterwearSlot = input.activeSlots.some((s) => s.slot === 'outerwear');
  if (hasAccessorySlot || (hasTopSlot && hasOuterwearSlot)) {
    throw new TryOnProviderError(
      'UNSUPPORTED_SLOT_FOR_PROVIDER',
      '阿里云百炼 aitryon 通道暂不支持同时叠加「上装+外套」或「配饰」槽位，请切换火山方舟通道或移除不支持的槽位。',
      400,
      { isClearlyUnbilled: true },
    );
  }

  const topSlot = input.activeSlots.find((s) => s.slot === 'top' || s.slot === 'outerwear');
  const bottomSlot = input.activeSlots.find((s) => s.slot === 'bottom');
  const personImageDataUrl = input.avatarImage?.canonicalDataUrl;
  if (!personImageDataUrl) {
    throw new TryOnProviderError(
      'AVATAR_IMAGE_REQUIRED',
      '调用阿里云百炼实模试穿需要有效的人物底座图片。',
      400,
      { isClearlyUnbilled: true },
    );
  }

  const requestBody: Record<string, unknown> = {
    model,
    input: {
      person_image_url: personImageDataUrl,
      ...(topSlot?.image?.canonicalDataUrl ? { top_garment_url: topSlot.image.canonicalDataUrl } : {}),
      ...(bottomSlot?.image?.canonicalDataUrl
        ? { bottom_garment_url: bottomSlot.image.canonicalDataUrl }
        : {}),
    },
    parameters: {
      resolution: -1,
      restore_face: true,
    },
  };

  const submitStartMs = Date.now();
  const submitRes = await fetchJsonWithTimeout(
    DASHSCOPE_TRYON_SYNTHESIS_URL,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'X-DashScope-Async': 'enable',
      },
      body: JSON.stringify(requestBody),
    },
    Math.max(100, deadlineMs - Date.now()),
    fetchImpl,
  );
  const upstreamSubmitMs = elapsedMsSince(submitStartMs);

  if (!submitRes.ok) {
    throw mapUpstreamHttpFailure(submitRes.status, '阿里云百炼', submitRes.body, {
      provider: 'dashscope',
      model,
      apiKey,
    });
  }

  const submitObj = (submitRes.body ?? {}) as { output?: { task_id?: string; image_url?: string } };
  if (submitObj.output?.image_url) {
    const decodeStartMs = Date.now();
    const resultImageDataUrl = await fetchImageUrlAsDataUrl(
      submitObj.output.image_url,
      Math.max(100, deadlineMs - Date.now()),
      fetchImpl,
    );
    return {
      resultImageDataUrl,
      timings: {
        upstreamSubmitMs,
        upstreamInferMs: 0,
        resultDecodeMs: elapsedMsSince(decodeStartMs),
      },
    };
  }

  const taskId = submitObj.output?.task_id;
  if (!taskId || typeof taskId !== 'string') {
    throw new TryOnProviderError(
      'UPSTREAM_PARSE_ERROR',
      '阿里云百炼未返回有效的试穿任务 ID，计费状态不确定。',
      502,
      { isClearlyUnbilled: false },
    );
  }

  // Once taskId is returned, upstream may already be billing; ALL poll failures MUST keep isClearlyUnbilled=false.
  const inferStartMs = Date.now();
  let attempt = 0;
  while (Date.now() < deadlineMs) {
    if (typeof maxPollAttempts === 'number' && attempt >= maxPollAttempts) break;
    attempt += 1;

    const remainingBeforeSleep = deadlineMs - Date.now();
    if (remainingBeforeSleep <= 0) break;
    const pollDelayMs = computeDashScopePollDelayMs(attempt, input.pollIntervalMs);
    if (pollDelayMs > 0) {
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(pollDelayMs, remainingBeforeSleep)),
      );
    }

    const remainingForFetch = deadlineMs - Date.now();
    if (remainingForFetch <= 0) break;

    let pollRes: { status: number; ok: boolean; body: unknown };
    try {
      pollRes = await fetchJsonWithTimeout(
        `${DASHSCOPE_TASK_STATUS_BASE_URL}${encodeURIComponent(taskId)}`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${apiKey}`,
          },
        },
        Math.max(100, remainingForFetch),
        fetchImpl,
      );
    } catch (err) {
      if (err instanceof TryOnProviderError) {
        throw new TryOnProviderError(err.code, err.message, err.statusCode, {
          isClearlyUnbilled: false,
        });
      }
      throw new TryOnProviderError(
        'UPSTREAM_POLL_ERROR',
        '查询阿里云百炼试穿任务状态失败，计费状态不确定，已保守保留当日全局计数。',
        502,
        { isClearlyUnbilled: false },
      );
    }

    if (!pollRes.ok) {
      throw mapUpstreamHttpFailure(pollRes.status, '阿里云百炼任务查询', pollRes.body, {
        provider: 'dashscope',
        model,
        apiKey,
        isClearlyUnbilledOverride: false,
      });
    }
    const pollObj = (pollRes.body ?? {}) as {
      output?: { task_status?: string; image_url?: string; message?: string };
    };
    const status = pollObj.output?.task_status;
    if (status === 'SUCCEEDED') {
      if (!pollObj.output?.image_url) {
        throw new TryOnProviderError(
          'UPSTREAM_PARSE_ERROR',
          '试穿任务已完成但未返回结果图地址。',
          502,
          { isClearlyUnbilled: false },
        );
      }
      const upstreamInferMs = elapsedMsSince(inferStartMs);
      const decodeStartMs = Date.now();
      const resultImageDataUrl = await fetchImageUrlAsDataUrl(
        pollObj.output.image_url,
        Math.max(100, deadlineMs - Date.now()),
        fetchImpl,
      );
      return {
        resultImageDataUrl,
        timings: {
          upstreamSubmitMs,
          upstreamInferMs,
          resultDecodeMs: elapsedMsSince(decodeStartMs),
        },
      };
    }
    if (status === 'FAILED' || status === 'CANCELED') {
      throw new TryOnProviderError(
        'UPSTREAM_TASK_FAILED',
        '阿里云百炼试穿任务执行失败，请检查图片清晰度或稍后重试。',
        502,
        { isClearlyUnbilled: false },
      );
    }
  }

  throw new TryOnProviderError(
    'UPSTREAM_TIMEOUT',
    '阿里云百炼试穿任务轮询超时，计费状态不确定。',
    504,
    { isClearlyUnbilled: false },
  );
}

/**
 * Strips generic clipboard placeholders and random hex/alphanumeric hash filenames
 * so they do not pollute the try-on image generation prompt.
 */
export function sanitizeTryOnPromptSlotLabel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (
    /^(image|pasted-screenshot|blob|img[_-]?\d+|screenshot([_\s-]+\d+.*)?|wx_camera_\d+|mmexport\d+|dsc[_-]?\d+|dcim[_-]?\d+|微信图片[_-]?\d.*)$/i.test(
      trimmed,
    )
  ) {
    return '';
  }
  if (/^[a-f0-9]{12,}$/i.test(trimmed)) {
    return '';
  }
  if (/^[a-z0-9_-]{16,}$/i.test(trimmed) && /\d/.test(trimmed)) {
    return '';
  }
  return trimmed;
}

async function runVolcengineTryOn(
  input: TryOnProviderRequest,
  apiKey: string,
  model: string,
  speedMode: TryOnSpeedMode,
): Promise<{ resultImageDataUrl: string; model: string; timings: TryOnProviderTimings }> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const timeoutMs = resolveTryOnTimeoutMs(input.timeoutMs);
  const personImageDataUrl = input.avatarImage?.canonicalDataUrl;
  if (!personImageDataUrl) {
    throw new TryOnProviderError(
      'AVATAR_IMAGE_REQUIRED',
      '调用火山方舟 Seedream 需要有效的人物底座图片。',
      400,
      { isClearlyUnbilled: true },
    );
  }

  const slotLabelZh: Record<TryOnSlotKey, string> = {
    top: '上装',
    bottom: '下装',
    outerwear: '外套',
    accessory: '帽子/首饰配饰',
  };

  // Always place the original avatar base image first (图1), followed by each slot's garment image (图2, 图3, ...).
  const referenceImages: string[] = [personImageDataUrl];
  const slotDescriptions: string[] = [];

  for (const s of input.activeSlots) {
    const cleanLabel = sanitizeTryOnPromptSlotLabel(s.label);
    const roleLabel = slotLabelZh[s.slot];
    if (s.image?.canonicalDataUrl) {
      referenceImages.push(s.image.canonicalDataUrl);
      const imgIndex = referenceImages.length;
      slotDescriptions.push(
        cleanLabel ? `将图${imgIndex}的${roleLabel}（${cleanLabel}）穿戴到图1人物身上` : `将图${imgIndex}的${roleLabel}穿戴到图1人物身上`,
      );
    } else if (cleanLabel) {
      slotDescriptions.push(`为图1人物搭配${roleLabel}（${cleanLabel}）`);
    } else {
      slotDescriptions.push(`为图1人物搭配${roleLabel}`);
    }
  }

  const prompt = `图1是原始人物底座。请严格保持图1人物的面部特征、发型、身材比例、姿势与背景环境完全不变，按真实穿着比例与自然光影完成换装叠穿：${slotDescriptions.join('；')}。仅参考各单品的版型、剪裁、主色调与面料质感，自动忽略并去除参考图中的品牌Logo、商标文字、吊牌与平台水印，保持画面干净无文字，不要美颜瘦身，不要改变人脸。`;

  const basePayload: Record<string, unknown> = {
    model,
    prompt,
    image: referenceImages.length === 1 ? referenceImages[0] : referenceImages,
    size: resolveVolcengineImageSize(),
    response_format: resolveVolcengineResponseFormat(),
    watermark: false,
  };
  const sendFastOptimize =
    speedMode === 'fast' && supportsVolcengineFastPromptOptimize(model);
  const initialPayload: Record<string, unknown> = sendFastOptimize
    ? { ...basePayload, optimize_prompt_options: { mode: 'fast' } }
    : basePayload;

  let effectiveModel = model;
  const inferStartMs = Date.now();
  let res = await fetchJsonWithTimeout(
    VOLCENGINE_IMAGE_GENERATION_URL,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(initialPayload),
    },
    timeoutMs,
    fetchImpl,
  );

  // Safe compatibility fallback: retry ONCE without optimize_prompt_options only on non-safety HTTP 400.
  if (!res.ok && res.status === 400 && sendFastOptimize) {
    const firstErr = extractUpstreamErrorDetail(res.body);
    if (!firstErr.isSafetyBlocked) {
      const remainingMs = Math.max(100, timeoutMs - elapsedMsSince(inferStartMs));
      res = await fetchJsonWithTimeout(
        VOLCENGINE_IMAGE_GENERATION_URL,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(basePayload),
        },
        remainingMs,
        fetchImpl,
      );
    }
  }

  // Safe Flash/Lite -> Pro fallback: only when an unbilled HTTP 400 safety/copyright block occurs on a Flash/Lite model.
  const fallbackQualityModel = resolveConfiguredTryOnModel('volcengine', 'quality');
  if (
    !res.ok &&
    res.status === 400 &&
    speedMode === 'fast' &&
    !supportsVolcengineFastPromptOptimize(effectiveModel) &&
    fallbackQualityModel !== effectiveModel
  ) {
    const firstErr = extractUpstreamErrorDetail(res.body, [apiKey]);
    const remainingMs = timeoutMs - elapsedMsSince(inferStartMs);
    if (firstErr.isSafetyBlocked && remainingMs >= 1_000) {
      console.warn('[tryon-provider] fast model safety/copyright block, falling back to quality model', {
        provider: 'volcengine',
        fromModel: effectiveModel,
        toModel: fallbackQualityModel,
        upstreamCode: firstErr.code,
        requestId: firstErr.requestId,
      });
      effectiveModel = fallbackQualityModel;
      res = await fetchJsonWithTimeout(
        VOLCENGINE_IMAGE_GENERATION_URL,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({ ...basePayload, model: effectiveModel }),
        },
        remainingMs,
        fetchImpl,
      );
    }
  }
  const upstreamInferMs = elapsedMsSince(inferStartMs);

  if (!res.ok) {
    throw mapUpstreamHttpFailure(res.status, '火山方舟', res.body, {
      provider: 'volcengine',
      model: effectiveModel,
      apiKey,
    });
  }

  const bodyObj = (res.body ?? {}) as {
    data?: Array<{ b64_json?: string; url?: string }>;
  };
  const first = bodyObj.data?.[0];
  if (first?.b64_json && typeof first.b64_json === 'string') {
    const decodeStartMs = Date.now();
    const cleanedB64 = first.b64_json.replace(/\s+/g, '');
    const rawBytes = Buffer.from(cleanedB64, 'base64');
    const detectedMime = detectMimeFromMagicBytes(rawBytes);
    if (!detectedMime) {
      throw new TryOnProviderError(
        'UPSTREAM_PARSE_ERROR',
        '火山方舟返回的图片格式不受支持，计费状态不确定。',
        502,
        { isClearlyUnbilled: false },
      );
    }
    const resultImageDataUrl = assertValidResultDataUrl(`data:${detectedMime};base64,${cleanedB64}`);
    return {
      resultImageDataUrl,
      model: effectiveModel,
      timings: {
        upstreamSubmitMs: 0,
        upstreamInferMs,
        resultDecodeMs: elapsedMsSince(decodeStartMs),
      },
    };
  }
  if (first?.url && typeof first.url === 'string') {
    const decodeStartMs = Date.now();
    const resultImageDataUrl = await fetchImageUrlAsDataUrl(first.url, timeoutMs, fetchImpl);
    return {
      resultImageDataUrl,
      model: effectiveModel,
      timings: {
        upstreamSubmitMs: 0,
        upstreamInferMs,
        resultDecodeMs: elapsedMsSince(decodeStartMs),
      },
    };
  }

  throw new TryOnProviderError(
    'UPSTREAM_PARSE_ERROR',
    '火山方舟返回结果缺少图片数据，计费状态不确定。',
    502,
    { isClearlyUnbilled: false },
  );
}

export async function generateTryOnWithProvider(
  input: TryOnProviderRequest,
): Promise<TryOnProviderResult> {
  const provider = input.provider;
  const speedMode: TryOnSpeedMode = input.speedMode === 'quality' ? 'quality' : 'fast';
  const model = resolveConfiguredTryOnModel(provider, speedMode);
  const usedByok = Boolean(input.byokApiKey?.trim());

  if (provider === 'mock') {
    return {
      resultImageDataUrl: buildMockTryOnSvgDataUrl(input),
      provider: 'mock',
      model,
      usedByok: false,
      speedMode,
      timings: {
        upstreamSubmitMs: 0,
        upstreamInferMs: 0,
        resultDecodeMs: 0,
      },
    };
  }

  const apiKey = assertTryOnApiKeyPresent(provider, input.byokApiKey);
  if (provider === 'dashscope') {
    const { resultImageDataUrl, timings } = await runDashScopeTryOn(input, apiKey, model);
    return { resultImageDataUrl, provider, model, usedByok, speedMode, timings };
  }

  const {
    resultImageDataUrl,
    model: resolvedModel,
    timings,
  } = await runVolcengineTryOn(input, apiKey, model, speedMode);
  return { resultImageDataUrl, provider, model: resolvedModel, usedByok, speedMode, timings };
}
