import { NextResponse } from 'next/server';

export interface SameOriginOptions {
  requireJsonContentType?: boolean;
}

function collectTrustedOrigins(request: Request): Set<string> {
  const trusted = new Set<string>();

  const configuredOrigin = process.env.APP_ORIGIN?.trim();
  if (configuredOrigin) {
    try {
      trusted.add(new URL(configuredOrigin).origin.toLowerCase());
    } catch {
      // Ignore malformed env config and rely on request URL / Host below.
    }
  }

  try {
    const reqUrl = new URL(request.url);
    trusted.add(reqUrl.origin.toLowerCase());

    const hostHeader = request.headers.get('host')?.trim().toLowerCase();
    if (hostHeader && !hostHeader.includes('/') && !hostHeader.includes(' ')) {
      trusted.add(`${reqUrl.protocol.toLowerCase()}//${hostHeader}`);
    }
  } catch {
    // If request.url is non-standard, trusted remains limited to APP_ORIGIN.
  }

  return trusted;
}

/**
 * Strict fail-closed same-origin & CSRF defense for state-mutating endpoints (POST/PUT/PATCH/DELETE):
 * 1. Rejects any non-same-origin `Sec-Fetch-Site` (blocks both `cross-site` and cross-subdomain `same-site`).
 * 2. Requires full scheme+host+port match on `Origin` (or `Referer` fallback), never trusting client-spoofable `X-Forwarded-Host`.
 * 3. Fails closed (403) when `Origin`, `Referer`, and `Sec-Fetch-Site: same-origin` are all absent.
 * 4. Enforces `Content-Type: application/json` when `requireJsonContentType` is enabled.
 */
export function verifySameOriginMutation(
  request: Request,
  options: SameOriginOptions = {},
): NextResponse | null {
  if (options.requireJsonContentType) {
    const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
    if (!contentType.includes('application/json')) {
      return NextResponse.json(
        { error: 'UNSUPPORTED_MEDIA_TYPE', message: '状态修改接口仅接受 application/json 请求' },
        { status: 415 },
      );
    }
  }

  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return NextResponse.json(
      { error: 'FORBIDDEN_CROSS_ORIGIN', message: '拒绝非同源状态修改请求' },
      { status: 403 },
    );
  }

  const trustedOrigins = collectTrustedOrigins(request);
  if (trustedOrigins.size === 0) {
    return NextResponse.json(
      { error: 'ORIGIN_RESOLUTION_FAILED', message: '无法确认当前站点可信源' },
      { status: 403 },
    );
  }

  const originHeader = request.headers.get('origin')?.trim();
  if (originHeader) {
    let normalizedOrigin: string;
    try {
      normalizedOrigin = new URL(originHeader).origin.toLowerCase();
    } catch {
      return NextResponse.json(
        { error: 'INVALID_ORIGIN', message: '请求 Origin 格式无效' },
        { status: 403 },
      );
    }

    if (!trustedOrigins.has(normalizedOrigin)) {
      return NextResponse.json(
        { error: 'ORIGIN_MISMATCH', message: '请求来源与当前站点协议或域名不匹配，已拦截' },
        { status: 403 },
      );
    }
    return null;
  }

  const refererHeader = request.headers.get('referer')?.trim();
  if (refererHeader) {
    let refererOrigin: string;
    try {
      refererOrigin = new URL(refererHeader).origin.toLowerCase();
    } catch {
      return NextResponse.json(
        { error: 'INVALID_REFERER', message: '请求 Referer 格式无效' },
        { status: 403 },
      );
    }

    if (!trustedOrigins.has(refererOrigin)) {
      return NextResponse.json(
        { error: 'REFERER_MISMATCH', message: '请求来源与当前站点不匹配，已拦截' },
        { status: 403 },
      );
    }
    return null;
  }

  if (secFetchSite === 'same-origin') {
    return null;
  }

  return NextResponse.json(
    { error: 'MISSING_ORIGIN_PROOF', message: '缺少同源安全请求头，已拒绝执行写操作' },
    { status: 403 },
  );
}

/**
 * Streams `request.body` chunk-by-chunk and aborts immediately via `reader.cancel()`
 * the moment cumulative bytes exceed `maxBytes` (preventing chunked/spoofed-Content-Length OOM).
 */
export async function readBoundedJsonBody(
  request: Request,
  maxBytes = 32 * 1024,
): Promise<
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; response: NextResponse }
> {
  const declaredLen = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'PAYLOAD_TOO_LARGE', message: '请求数据体积超出安全上限' },
        { status: 413 },
      ),
    };
  }

  if (!request.body) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'INVALID_JSON', message: '请求体为空' },
        { status: 400 },
      ),
    };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          return {
            ok: false,
            response: NextResponse.json(
              { error: 'PAYLOAD_TOO_LARGE', message: '请求数据体积超出安全上限' },
              { status: 413 },
            ),
          };
        }
        chunks.push(value);
      }
    }
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'READ_BODY_FAILED', message: '读取请求体失败' },
        { status: 400 },
      ),
    };
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const rawText = new TextDecoder('utf-8', { fatal: false }).decode(merged);

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'INVALID_JSON', message: '请求体必须为合法 JSON 对象' },
        { status: 400 },
      ),
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'INVALID_PAYLOAD', message: '请求参数必须为 JSON 对象' },
        { status: 400 },
      ),
    };
  }

  return { ok: true, data: parsed as Record<string, unknown> };
}
