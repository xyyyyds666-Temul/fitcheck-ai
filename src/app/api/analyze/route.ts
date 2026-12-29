import { NextResponse } from 'next/server';
import {
  analyzeGarmentForUser,
  deleteUserGarmentAnalysis,
  listUserGarmentAnalyses,
} from '@/lib/analyze';
import { requireApiUser } from '@/lib/auth';
import { VlmAnalyzerError } from '@/lib/providers/vlm-analyzer';
import { readBoundedJsonBody, verifySameOriginMutation } from '@/lib/security';

const MAX_ANALYZE_JSON_BYTES = 24 * 1024 * 1024; // 24 MB ceiling for primary + up to 3 outfit images + up to 4 size-chart Data URLs

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
};

export async function GET(request: Request) {
  const auth = await requireApiUser(request);
  if (auth.response) return auth.response;

  const url = new URL(request.url);
  const rawLimit = Number.parseInt(url.searchParams.get('limit') ?? '16', 10);
  const limit = Number.isFinite(rawLimit) ? rawLimit : 16;

  try {
    const analyses = await listUserGarmentAnalyses(auth.user.id, limit);
    return NextResponse.json({ analyses }, { status: 200, headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: '读取历史识衣记录失败' },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}

export async function POST(request: Request) {
  const csrfDenied = verifySameOriginMutation(request, { requireJsonContentType: true });
  if (csrfDenied) return csrfDenied;

  const auth = await requireApiUser(request);
  if (auth.response) return auth.response;

  const parsed = await readBoundedJsonBody(request, MAX_ANALYZE_JSON_BYTES);
  if (!parsed.ok) return parsed.response;

  try {
    const result = await analyzeGarmentForUser(auth.user.id, parsed.data);
    return NextResponse.json(
      {
        ok: true,
        cacheHit: result.cacheHit,
        analysis: result.analysis,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    if (err instanceof VlmAnalyzerError) {
      return NextResponse.json(
        { error: err.code, message: err.message },
        { status: err.statusCode, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: '商品截图解析失败，请稍后重试' },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}

export async function DELETE(request: Request) {
  const csrfDenied = verifySameOriginMutation(request);
  if (csrfDenied) return csrfDenied;

  const auth = await requireApiUser(request);
  if (auth.response) return auth.response;

  const url = new URL(request.url);
  const id = url.searchParams.get('id') ?? '';

  try {
    await deleteUserGarmentAnalysis(auth.user.id, id);
    return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE_HEADERS });
  } catch (err) {
    if (err instanceof VlmAnalyzerError) {
      return NextResponse.json(
        { error: err.code, message: err.message },
        { status: err.statusCode, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: '删除识衣记录失败' },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
