import { NextResponse } from 'next/server';
import {
  AuthInputError,
  SESSION_COOKIE_NAME,
  buildSessionCookieOptions,
  loginAccount,
} from '@/lib/auth';

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'INVALID_JSON', message: '请求数据格式不正确' }, { status: 400 });
  }

  const record = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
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
