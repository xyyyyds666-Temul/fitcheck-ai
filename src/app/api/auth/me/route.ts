import { NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/auth';
import { buildQuotaSummary } from '@/lib/quota';

export async function GET(request: Request) {
  const auth = await requireApiUser(request);
  if (auth.response) return auth.response;

  return NextResponse.json(
    {
      user: auth.user,
      quota: buildQuotaSummary(auth.user),
    },
    {
      status: 200,
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    },
  );
}
