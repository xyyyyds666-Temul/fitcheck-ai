import { NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/auth';
import { ProfileValidationError, deleteWardrobeItem } from '@/lib/profile';
import { verifySameOriginMutation } from '@/lib/security';

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const csrfDenied = verifySameOriginMutation(request);
  if (csrfDenied) return csrfDenied;

  const auth = await requireApiUser();
  if (auth.response) return auth.response;

  const { id } = await params;

  try {
    await deleteWardrobeItem(auth.user.id, id);
    return NextResponse.json({ ok: true, deletedId: id }, { status: 200 });
  } catch (err) {
    if (err instanceof ProfileValidationError) {
      return NextResponse.json({ error: 'DELETE_WARDROBE_ERROR', message: err.message }, { status: err.statusCode });
    }
    return NextResponse.json({ error: 'INTERNAL_ERROR', message: '删除衣橱单品失败' }, { status: 500 });
  }
}
