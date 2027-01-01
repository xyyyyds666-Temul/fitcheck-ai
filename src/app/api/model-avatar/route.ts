import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/auth';
import { getPrismaClient } from '@/lib/db';
import {
  DEFAULT_VOLCENGINE_TRYON_MODEL,
  TryOnProviderError,
  resolveTryOnApiKey,
  resolveTryOnTimeoutMs,
  resolveVolcengineImageSize,
} from '@/lib/providers/tryon-provider';
import { tryAcquireUserGenerationLock } from '@/lib/inflight-lock';
import {
  VlmAnalyzerError,
  detectMimeFromMagicBytes,
  parseAndValidateImageDataUrl,
} from '@/lib/providers/vlm-analyzer';
import {
  formatShanghaiDayKey,
  getDailyLiveTryOnCap,
  parseTryOnProviderEnv,
} from '@/lib/quota';
import { readBoundedJsonBody, verifySameOriginMutation } from '@/lib/security';

const MAX_MODEL_AVATAR_JSON_BYTES = 10 * 1024 * 1024;
const MAX_RESULT_IMAGE_BYTES = 8 * 1024 * 1024;
const PER_USER_DAILY_MODEL_AVATAR_LIMIT = 5;
const ALLOWED_RESULT_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'application/octet-stream',
]);
const VOLCENGINE_IMAGE_GENERATION_URL =
  'https://ark.cn-beijing.volces.com/api/v3/images/generations';

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
};

function isModelAvatarEnabled(): boolean {
  return process.env.MODEL_AVATAR_ENABLED?.trim().toLowerCase() === 'true';
}

function escapeXml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function buildMockModelAvatarSvgDataUrl(input: {
  heightCm?: number | null;
  weightKg?: number | null;
  bodyShape?: string | null;
}): string {
  const heightText = input.heightCm ? `${input.heightCm}cm` : '标准身高';
  const weightText = input.weightKg ? `${input.weightKg}kg` : '标准体重';
  const shapeText = escapeXml(input.bodyShape || '均衡身型');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="768" viewBox="0 0 512 768">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#f7f5f2"/>
        <stop offset="100%" stop-color="#e9e4dc"/>
      </linearGradient>
    </defs>
    <rect width="512" height="768" fill="url(#bg)"/>
    <circle cx="256" cy="148" r="54" fill="#d6c5b3"/>
    <path d="M196 226 Q256 205 316 226 L342 418 Q304 426 256 426 Q208 426 170 418 Z" fill="#f3f4f6" stroke="#d4d4d8" stroke-width="2"/>
    <path d="M196 422 L316 422 L302 688 L266 688 L256 510 L246 688 L210 688 Z" fill="#d4d4d8" stroke="#a1a1aa" stroke-width="2"/>
    <rect x="76" y="704" width="360" height="44" rx="22" fill="#18181b" fill-opacity="0.82"/>
    <text x="256" y="732" text-anchor="middle" font-family="sans-serif" font-size="15" fill="#fef3c7">专属试衣模特（Mock 演示）· ${escapeXml(heightText)} / ${escapeXml(weightText)} · ${shapeText}</text>
  </svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

async function tryAcquireSlot(scopeKey: string, maxLimit: number): Promise<boolean> {
  if (maxLimit <= 0) return false;
  const db = getPrismaClient();
  const nowDate = new Date();
  await db.$executeRaw`
    INSERT INTO "LiveUsageCounter" ("scopeKey", "usedCount", "updatedAt")
    VALUES (${scopeKey}, 0, ${nowDate})
    ON CONFLICT("scopeKey") DO NOTHING
  `;
  const affected = await db.$executeRaw`
    UPDATE "LiveUsageCounter"
    SET "usedCount" = "usedCount" + 1, "updatedAt" = ${nowDate}
    WHERE "scopeKey" = ${scopeKey} AND "usedCount" < ${maxLimit}
  `;
  return Number(affected) > 0;
}

async function releaseSlot(scopeKey: string): Promise<void> {
  const db = getPrismaClient();
  const nowDate = new Date();
  await db.$executeRaw`
    UPDATE "LiveUsageCounter"
    SET "usedCount" = CASE WHEN "usedCount" > 0 THEN "usedCount" - 1 ELSE 0 END,
        "updatedAt" = ${nowDate}
    WHERE "scopeKey" = ${scopeKey}
  `;
}

async function fetchUpstreamImageSafely(
  rawUrl: string,
  signal: AbortSignal,
): Promise<string | null> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;

  const imgRes = await fetch(parsed.toString(), {
    method: 'GET',
    redirect: 'error',
    signal,
  });
  if (!imgRes.ok) return null;

  const mime = imgRes.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ALLOWED_RESULT_MIMES.has(mime)) return null;

  const declaredLength = Number(imgRes.headers.get('content-length') ?? '0');
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESULT_IMAGE_BYTES) return null;

  const buf = Buffer.from(await imgRes.arrayBuffer());
  if (buf.byteLength === 0 || buf.byteLength > MAX_RESULT_IMAGE_BYTES) return null;
  const detectedMime = detectMimeFromMagicBytes(buf);
  if (!detectedMime) return null;
  return `data:${detectedMime};base64,${buf.toString('base64')}`;
}

export async function POST(request: Request) {
  const csrfDenied = verifySameOriginMutation(request, { requireJsonContentType: true });
  if (csrfDenied) return csrfDenied;

  const auth = await requireApiUser(request);
  if (auth.response) return auth.response;

  if (!isModelAvatarEnabled()) {
    return NextResponse.json(
      {
        error: 'MODEL_AVATAR_DISABLED',
        message: '专属 AI 模特生成已关闭，请直接上传个人全身照作为试衣底座（零等待、不消耗每日试穿额度）。',
      },
      { status: 410, headers: NO_STORE_HEADERS },
    );
  }

  const parsed = await readBoundedJsonBody(request, MAX_MODEL_AVATAR_JSON_BYTES);
  if (!parsed.ok) return parsed.response;

  const body = parsed.data;
  const allowedKeys = new Set([
    'photoImageDataUrl',
    'heightCm',
    'weightKg',
    'bodyShape',
    'byokApiKey',
  ]);
  for (const key of Object.keys(body)) {
    if (!allowedKeys.has(key)) {
      return NextResponse.json(
        { error: 'UNEXPECTED_FIELD', message: `不支持的参数字段: ${key}` },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
  }

  let rawByok: string | null = null;
  if (body.byokApiKey !== undefined && body.byokApiKey !== null && body.byokApiKey !== '') {
    if (typeof body.byokApiKey !== 'string') {
      return NextResponse.json(
        { error: 'INVALID_BYOK_KEY', message: '个人 API Key 必须为字符串。' },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    const cleanedKey = body.byokApiKey.trim();
    if (
      cleanedKey.length < 8 ||
      cleanedKey.length > 256 ||
      /[\s\r\n\u0000-\u001f\u007f]/.test(cleanedKey)
    ) {
      return NextResponse.json(
        { error: 'INVALID_BYOK_KEY', message: '个人 API Key 格式无效（需 8~256 位且无空格或控制字符）。' },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }
    rawByok = cleanedKey;
  }

  let validatedPhoto;
  try {
    validatedPhoto = parseAndValidateImageDataUrl(body.photoImageDataUrl, '个人照片');
  } catch (err) {
    if (err instanceof VlmAnalyzerError) {
      return NextResponse.json(
        { error: err.code, message: err.message },
        { status: err.statusCode, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(
      { error: 'INVALID_IMAGE_DATA', message: '个人照片格式无效，请上传 JPG/PNG/WebP 图片。' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const heightCm =
    typeof body.heightCm === 'number' && Number.isFinite(body.heightCm)
      ? Math.max(120, Math.min(230, body.heightCm))
      : null;
  const weightKg =
    typeof body.weightKg === 'number' && Number.isFinite(body.weightKg)
      ? Math.max(25, Math.min(250, body.weightKg))
      : null;
  const bodyShape =
    typeof body.bodyShape === 'string' && body.bodyShape.trim()
      ? body.bodyShape.trim().slice(0, 24)
      : null;

  const configuredProvider = parseTryOnProviderEnv(process.env.TRYON_PROVIDER);
  const useMock = configuredProvider === 'mock' && !rawByok;

  if (useMock) {
    return NextResponse.json(
      {
        ok: true,
        modelImageDataUrl: buildMockModelAvatarSvgDataUrl({ heightCm, weightKg, bodyShape }),
        provider: 'mock',
        model: 'fitcheck-mock-avatar-v1',
        usedByok: false,
        elapsedMs: 0,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  }

  const apiKey = resolveTryOnApiKey('volcengine', rawByok);
  if (!apiKey) {
    return NextResponse.json(
      {
        error: 'MISSING_TRYON_API_KEY',
        message:
          '未配置火山方舟试穿 API Key（TRYON_VOLCENGINE_API_KEY），请前往「个人 API 密钥」配置后再生成专属模特，或先用上传原图作为默认形象。',
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const timeoutMs = resolveTryOnTimeoutMs();
  const inflightLock = tryAcquireUserGenerationLock('model-avatar', auth.user.id, timeoutMs + 15_000);
  if (!inflightLock) {
    return NextResponse.json(
      {
        error: 'GENERATION_IN_FLIGHT',
        message: '你当前有一张专属模特正在生成中，请等待完成后再试。',
      },
      { status: 429, headers: NO_STORE_HEADERS },
    );
  }

  let reservedUser = false;
  let reservedGlobal = false;
  let billingUncertain = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const dayKey = formatShanghaiDayKey();
  const userDigest = createHash('sha256')
    .update(`fitcheck:avatar:email:${auth.user.email.trim().toLowerCase()}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
  const userScopeKey = `avatar:user:${userDigest}:${dayKey}`;
  const globalCapKey = `tryon:global:volcengine:${dayKey}`;
  const startedAt = Date.now();

  try {
    if (!rawByok) {
      reservedUser = await tryAcquireSlot(userScopeKey, PER_USER_DAILY_MODEL_AVATAR_LIMIT);
      if (!reservedUser) {
        return NextResponse.json(
          {
            error: 'DAILY_MODEL_AVATAR_LIMIT_REACHED',
            message: `今日专属模特免费生成次数已达上限（${PER_USER_DAILY_MODEL_AVATAR_LIMIT} 次/日），可前往「个人 API 密钥」配置火山方舟 Key 后继续或先使用上传原图。`,
          },
          { status: 429, headers: NO_STORE_HEADERS },
        );
      }

      reservedGlobal = await tryAcquireSlot(globalCapKey, getDailyLiveTryOnCap());
      if (!reservedGlobal) {
        return NextResponse.json(
          {
            error: 'LIVE_TRYON_DAILY_CAP_REACHED',
            message: '平台今日公共生图次数已达保护上限，请在「个人 API 密钥」配置火山方舟 Key 或先使用上传原图。',
          },
          { status: 429, headers: NO_STORE_HEADERS },
        );
      }
    }

    const model = process.env.TRYON_VOLCENGINE_MODEL?.trim() || DEFAULT_VOLCENGINE_TRYON_MODEL;
    const profileDesc = [
      heightCm ? `身高约${heightCm}cm` : '',
      weightKg ? `体重约${weightKg}kg` : '',
      bodyShape ? `${bodyShape}身材特征` : '',
    ]
      .filter(Boolean)
      .join('，');

    const prompt = `图1是用户的个人参考照片。请生成一张用于虚拟试衣的干净全身标准模特照：严格保留图1人物的面部特征、发型与真实自然肤色，${profileDesc ? `符合${profileDesc}，` : ''}穿着极简修身的浅灰/米白色基础打底上衣与长裤，正面自然站立，双臂轻垂，背景为纯净柔和的浅米灰摄影棚背景，光影均匀真实，不要过度美颜瘦身。`;

    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), timeoutMs);
    const upstreamRes = await fetch(VOLCENGINE_IMAGE_GENERATION_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        prompt,
        image: validatedPhoto.canonicalDataUrl,
        size: resolveVolcengineImageSize(),
        response_format: 'b64_json',
        watermark: false,
      }),
      signal: controller.signal,
    });

    if (!upstreamRes.ok) {
      const status = upstreamRes.status;
      if (status === 401 || status === 403) {
        return NextResponse.json(
          { error: 'UPSTREAM_AUTH_FAILED', message: '火山方舟 API Key 无效或未开通 Seedream 模型。' },
          { status: 401, headers: NO_STORE_HEADERS },
        );
      }
      if (status === 429) {
        return NextResponse.json(
          { error: 'UPSTREAM_RATE_LIMITED', message: '火山方舟请求限流或账户余额不足，请检查费用中心。' },
          { status: 429, headers: NO_STORE_HEADERS },
        );
      }
      return NextResponse.json(
        { error: 'UPSTREAM_HTTP_ERROR', message: `火山方舟生成专属模特失败（HTTP ${status}）。` },
        { status: 502, headers: NO_STORE_HEADERS },
      );
    }

    // Past HTTP 200 upstream: billing status is uncertain if parsing/downloading fails.
    billingUncertain = true;
    const bodyObj = (await upstreamRes.json().catch(() => null)) as {
      data?: Array<{ b64_json?: string; url?: string }>;
    } | null;
    const first = bodyObj?.data?.[0];

    if (first?.b64_json && typeof first.b64_json === 'string') {
      const cleanedB64 = first.b64_json.replace(/\s+/g, '');
      if (
        cleanedB64.length > 0 &&
        /^[A-Za-z0-9+/=]+$/.test(cleanedB64) &&
        Math.floor((cleanedB64.length * 3) / 4) <= MAX_RESULT_IMAGE_BYTES
      ) {
        const rawBytes = Buffer.from(cleanedB64, 'base64');
        const detectedMime = detectMimeFromMagicBytes(rawBytes);
        if (rawBytes.byteLength > 0 && detectedMime) {
          return NextResponse.json(
            {
              ok: true,
              modelImageDataUrl: `data:${detectedMime};base64,${cleanedB64}`,
              provider: 'volcengine',
              model,
              usedByok: Boolean(rawByok),
              elapsedMs: Math.max(0, Date.now() - startedAt),
            },
            { status: 200, headers: NO_STORE_HEADERS },
          );
        }
      }
    }

    if (first?.url && typeof first.url === 'string') {
      const safeDataUrl = await fetchUpstreamImageSafely(first.url, controller.signal);
      if (safeDataUrl) {
        return NextResponse.json(
          {
            ok: true,
            modelImageDataUrl: safeDataUrl,
            provider: 'volcengine',
            model,
            usedByok: Boolean(rawByok),
            elapsedMs: Math.max(0, Date.now() - startedAt),
          },
          { status: 200, headers: NO_STORE_HEADERS },
        );
      }
    }

    return NextResponse.json(
      { error: 'UPSTREAM_PARSE_ERROR', message: '火山方舟返回结果无效或图片体积超限，请稍后重试。' },
      { status: 502, headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    if (err instanceof TryOnProviderError) {
      return NextResponse.json(
        { error: err.code, message: err.message },
        { status: err.statusCode, headers: NO_STORE_HEADERS },
      );
    }
    const isAbort = err instanceof Error && err.name === 'AbortError';
    if (isAbort) billingUncertain = true;
    return NextResponse.json(
      {
        error: isAbort ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_NETWORK_ERROR',
        message: isAbort
          ? '生成专属试衣模特超时，请稍后重试或先用上传原图作为默认形象。'
          : '连接火山方舟服务异常，请检查网络后重试。',
      },
      { status: isAbort ? 504 : 502, headers: NO_STORE_HEADERS },
    );
  } finally {
    if (timer) clearTimeout(timer);
    inflightLock.release();
    if (!billingUncertain) {
      if (reservedGlobal) await releaseSlot(globalCapKey).catch(() => {});
      if (reservedUser) await releaseSlot(userScopeKey).catch(() => {});
    }
  }
}
