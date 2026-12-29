import { NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/auth';
import { tryAcquireUserGenerationLock } from '@/lib/inflight-lock';
import { LooksValidationError } from '@/lib/looks';
import { recommendBestLookForUser } from '@/lib/pk-recommend';
import { readBoundedJsonBody, verifySameOriginMutation } from '@/lib/security';

const MAX_RECOMMEND_JSON_BYTES = 16 * 1024;

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
};

export async function POST(request: Request) {
  const csrfDenied = verifySameOriginMutation(request, { requireJsonContentType: true });
  if (csrfDenied) return csrfDenied;

  const auth = await requireApiUser(request);
  if (auth.response) return auth.response;

  const parsed = await readBoundedJsonBody(request, MAX_RECOMMEND_JSON_BYTES);
  if (!parsed.ok) return parsed.response;

  const lock = tryAcquireUserGenerationLock('pk-recommend', auth.user.id, 30_000);
  if (!lock) {
    return NextResponse.json(
      { error: 'TOO_MANY_REQUESTS', message: '正在为你评估当前组合，请稍候再试' },
      { status: 429, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const recommendation = await recommendBestLookForUser(auth.user.id, parsed.data);
    return NextResponse.json(
      { ok: true, recommendation },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    if (err instanceof LooksValidationError) {
      return NextResponse.json(
        { error: err.code, message: err.message },
        { status: err.statusCode, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: 'AI 综合推荐失败，请稍后重试' },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  } finally {
    lock.release();
  }
}
