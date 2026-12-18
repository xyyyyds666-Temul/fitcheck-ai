import { NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/auth';
import {
  ProfileValidationError,
  assertAllowedTopLevelKeys,
  destroyUserAccountCompletely,
} from '@/lib/profile';
import { readBoundedJsonBody, verifySameOriginMutation } from '@/lib/security';
import { SESSION_COOKIE_NAME } from '@/lib/auth';

export async function POST(request: Request) {
  const csrfDenied = verifySameOriginMutation(request, { requireJsonContentType: true });
  if (csrfDenied) return csrfDenied;

  const auth = await requireApiUser();
  if (auth.response) return auth.response;

  const parsed = await readBoundedJsonBody(request);
  if (!parsed.ok) return parsed.response;

  try {
    assertAllowedTopLevelKeys(parsed.data, ['confirmText']);
    const result = await destroyUserAccountCompletely(auth.user.id, parsed.data.confirmText);
    const response = NextResponse.json({ ok: true, ...result }, { status: 200 });
    response.cookies.set(SESSION_COOKIE_NAME, '', {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 0,
    });
    return response;
  } catch (err) {
    if (err instanceof ProfileValidationError) {
      return NextResponse.json(
        { error: 'DESTROY_REJECTED', message: err.message },
        { status: err.statusCode },
      );
    }
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: '销毁账号记录失败，请稍后重试' },
      { status: 500 },
    );
  }
}
