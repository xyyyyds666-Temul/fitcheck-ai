import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { SESSION_COOKIE_NAME, revokeSessionByToken } from '@/lib/auth';
import { verifySameOriginMutation } from '@/lib/security';

export async function POST(request: Request) {
  const csrfDenied = verifySameOriginMutation(request);
  if (csrfDenied) return csrfDenied;

  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  try {
    await revokeSessionByToken(token);
  } catch {
    // Always clear client cookie even if DB cleanup encounters a transient error.
  }

  const response = NextResponse.json({ ok: true }, { status: 200 });
  response.cookies.set(SESSION_COOKIE_NAME, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 0,
  });
  return response;
}
