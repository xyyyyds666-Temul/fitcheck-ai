import { NextResponse } from 'next/server';
import { SESSION_COOKIE_NAME, requireApiUser } from '@/lib/auth';
import {
  ProfileValidationError,
  assertAllowedTopLevelKeys,
  destroyUserAccountCompletely,
} from '@/lib/profile';
import { readBoundedJsonBody, verifySameOriginMutation } from '@/lib/security';

export async function POST(request: Request) {
  const csrfDenied = verifySameOriginMutation(request, { requireJsonContentType: true });
  if (csrfDenied) return csrfDenied;

  const auth = await requireApiUser(request);
  if (auth.response) return auth.response;

  const parsed = await readBoundedJsonBody(request);
  if (!parsed.ok) return parsed.response;

  try {
    assertAllowedTopLevelKeys(parsed.data, ['confirmText', 'expectedUserId']);
    const result = await destroyUserAccountCompletely(auth.user.id, parsed.data.confirmText, {
      expectedUserId: parsed.data.expectedUserId,
      requireExpectedUserId: true,
    });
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
