import { NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/auth';
import { tryAcquireUserGenerationLock } from '@/lib/inflight-lock';
import { TryOnProviderError, resolveTryOnTimeoutMs } from '@/lib/providers/tryon-provider';
import { runTryOnForUser } from '@/lib/tryon';
import { readBoundedJsonBody, verifySameOriginMutation } from '@/lib/security';

const MAX_TRYON_JSON_BYTES = 10 * 1024 * 1024; // 10 MB per API contract

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
};

export async function POST(request: Request) {
  const csrfDenied = verifySameOriginMutation(request, { requireJsonContentType: true });
  if (csrfDenied) return csrfDenied;

  const auth = await requireApiUser(request);
  if (auth.response) return auth.response;

  const parsed = await readBoundedJsonBody(request, MAX_TRYON_JSON_BYTES);
  if (!parsed.ok) return parsed.response;

  const lockTtlMs = resolveTryOnTimeoutMs() * 2 + 15_000;
  const inflightLock = tryAcquireUserGenerationLock('tryon', auth.user.id, lockTtlMs);
  if (!inflightLock) {
    return NextResponse.json(
      {
        error: 'GENERATION_IN_FLIGHT',
        message: '你当前有一张试穿效果图正在生成中，请等待完成后再试。',
      },
      { status: 429, headers: NO_STORE_HEADERS },
    );
  }

  const startedAt = Date.now();
  try {
    const result = await runTryOnForUser(auth.user.id, parsed.data);
    return NextResponse.json(
      { ...result, elapsedMs: Math.max(0, Date.now() - startedAt) },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    if (err instanceof TryOnProviderError) {
      return NextResponse.json(
        { error: err.code, message: err.message },
        { status: err.statusCode, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: '试穿生成失败，请稍后重试' },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  } finally {
    inflightLock.release();
  }
}
