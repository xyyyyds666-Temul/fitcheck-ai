import { NextResponse } from 'next/server';
import {
  AuthInputError,
  SESSION_COOKIE_NAME,
  buildSessionCookieOptions,
  loginAccount,
} from '@/lib/auth';
import { readBoundedJsonBody, verifySameOriginMutation } from '@/lib/security';

export async function POST(request: Request) {
  const csrfDenied = verifySameOriginMutation(request, { requireJsonContentType: true });
  if (csrfDenied) return csrfDenied;

  const parsed = await readBoundedJsonBody(request, 16 * 1024);
  if (!parsed.ok) return parsed.response;

  const record = parsed.data;
  const identifier = typeof record.identifier === 'string' ? record.identifier : '';
  const password = typeof record.password === 'string' ? record.password : '';

  try {
    const { user, sessionToken, expiresAt } = await loginAccount({ identifier, password });
    const response = NextResponse.json({ user }, { status: 200 });
    response.cookies.set(SESSION_COOKIE_NAME, sessionToken, buildSessionCookieOptions(expiresAt));
    return response;
  } catch (err) {
    if (err instanceof AuthInputError) {
      return NextResponse.json(
        { error: 'LOGIN_REJECTED', message: err.message },
        { status: err.statusCode },
      );
    }
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: '登录服务暂时繁忙，请稍后重试' },
      { status: 500 },
    );
  }
}
