import { NextResponse } from 'next/server';
import {
  AuthInputError,
  SESSION_COOKIE_NAME,
  buildSessionCookieOptions,
  registerAccount,
} from '@/lib/auth';

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'INVALID_JSON', message: '请求数据格式不正确' }, { status: 400 });
  }

  const record = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const username = typeof record.username === 'string' ? record.username : '';
  const email = typeof record.email === 'string' ? record.email : '';
  const password = typeof record.password === 'string' ? record.password : '';

  try {
    const { user, sessionToken, expiresAt } = await registerAccount({ username, email, password });
    const response = NextResponse.json({ user }, { status: 201 });
    response.cookies.set(SESSION_COOKIE_NAME, sessionToken, buildSessionCookieOptions(expiresAt));
    return response;
  } catch (err) {
    if (err instanceof AuthInputError) {
      return NextResponse.json(
        { error: 'REGISTER_REJECTED', message: err.message },
        { status: err.statusCode },
      );
    }
    if (
      err &&
      typeof err === 'object' &&
      'code' in err &&
      (err as { code?: string }).code === 'P2002'
    ) {
      return NextResponse.json(
        { error: 'REGISTER_CONFLICT', message: '用户名或邮箱已被占用' },
        { status: 409 },
      );
    }
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: '注册服务暂时繁忙，请稍后重试' },
      { status: 500 },
    );
  }
}
