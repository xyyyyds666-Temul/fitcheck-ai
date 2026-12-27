import { NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/auth';
import { LooksValidationError, createUserLook, listUserLooks } from '@/lib/looks';
import { readBoundedJsonBody, verifySameOriginMutation } from '@/lib/security';

const MAX_CREATE_LOOK_JSON_BYTES = 64 * 1024; // 64 KB ceiling (metadata only, zero image binary)

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
};

export async function GET(request: Request) {
  const auth = await requireApiUser(request);
  if (auth.response) return auth.response;

  const url = new URL(request.url);
  const pkGroupName = url.searchParams.get('pkGroupName');
  const onlyFavorites = url.searchParams.get('onlyFavorites') === 'true';

  try {
    const looks = await listUserLooks(auth.user.id, { pkGroupName, onlyFavorites });
    return NextResponse.json({ looks }, { status: 200, headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: '读取试穿记录失败，请稍后重试' },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}

export async function POST(request: Request) {
  const csrfDenied = verifySameOriginMutation(request, { requireJsonContentType: true });
  if (csrfDenied) return csrfDenied;

  const auth = await requireApiUser(request);
  if (auth.response) return auth.response;

  const parsed = await readBoundedJsonBody(request, MAX_CREATE_LOOK_JSON_BYTES);
  if (!parsed.ok) return parsed.response;

  try {
    const look = await createUserLook(auth.user.id, parsed.data);
    return NextResponse.json({ ok: true, look }, { status: 201, headers: NO_STORE_HEADERS });
  } catch (err) {
    if (err instanceof LooksValidationError) {
      return NextResponse.json(
        { error: err.code, message: err.message },
        { status: err.statusCode, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: '保存试穿记录失败，请稍后重试' },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
