import { NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/auth';
import { ProfileValidationError, addWardrobeItem, listWardrobeItems } from '@/lib/profile';
import { readBoundedJsonBody, verifySameOriginMutation } from '@/lib/security';

export async function GET() {
  const auth = await requireApiUser();
  if (auth.response) return auth.response;

  try {
    const items = await listWardrobeItems(auth.user.id);
    return NextResponse.json(
      { items },
      { status: 200, headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  } catch (err) {
    if (err instanceof ProfileValidationError) {
      return NextResponse.json(
        { error: 'WARDROBE_ERROR', message: err.message },
        { status: err.statusCode },
      );
    }
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: '读取衣橱单品列表失败' },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const csrfDenied = verifySameOriginMutation(request, { requireJsonContentType: true });
  if (csrfDenied) return csrfDenied;

  const auth = await requireApiUser();
  if (auth.response) return auth.response;

  const parsed = await readBoundedJsonBody(request);
  if (!parsed.ok) return parsed.response;

  try {
    const item = await addWardrobeItem(auth.user.id, parsed.data);
    return NextResponse.json({ ok: true, item }, { status: 201 });
  } catch (err) {
    if (err instanceof ProfileValidationError) {
      return NextResponse.json(
        { error: 'VALIDATION_ERROR', message: err.message },
        { status: err.statusCode },
      );
    }
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: '添加衣橱单品失败' },
      { status: 500 },
    );
  }
}
