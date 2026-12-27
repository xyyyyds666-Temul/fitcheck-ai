import { NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/auth';
import { buildLiveQuotaSummary } from '@/lib/quota';

export async function GET(request: Request) {
  const auth = await requireApiUser(request);
  if (auth.response) return auth.response;

  const quota = await buildLiveQuotaSummary(auth.user);
  return NextResponse.json(
    {
      user: auth.user,
      quota,
    },
    {
      status: 200,
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    },
  );
}
