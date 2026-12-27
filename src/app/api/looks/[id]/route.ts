import { NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/auth';
import { LooksValidationError, deleteUserLook, updateUserLook } from '@/lib/looks';
import { readBoundedJsonBody, verifySameOriginMutation } from '@/lib/security';

const MAX_PATCH_LOOK_JSON_BYTES = 32 * 1024; // 32 KB ceiling

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
};

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(request: Request, context: RouteContext) {
  const csrfDenied = verifySameOriginMutation(request, { requireJsonContentType: true });
  if (csrfDenied) return csrfDenied;

  const auth = await requireApiUser(request);
  if (auth.response) return auth.response;

  const parsed = await readBoundedJsonBody(request, MAX_PATCH_LOOK_JSON_BYTES);
  if (!parsed.ok) return parsed.response;

  const { id } = await context.params;

  try {
    const result = await updateUserLook(auth.user.id, id, parsed.data);
    return NextResponse.json(
      {
        ok: true,
        look: result.look,
        updatedStyleMemory: result.updatedStyleMemory,
        addedTags: result.addedTags,
        hasBodyProfile: result.hasBodyProfile,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    if (err instanceof LooksValidationError) {
      return NextResponse.json(
        { error: err.code, message: err.message },
        { status: err.statusCode, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: '更新试穿记录失败，请稍后重试' },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const csrfDenied = verifySameOriginMutation(request);
  if (csrfDenied) return csrfDenied;

  const auth = await requireApiUser(request);
  if (auth.response) return auth.response;

  const { id } = await context.params;

  try {
    const result = await deleteUserLook(auth.user.id, id);
    return NextResponse.json(
      {
        ok: true,
        deletedId: result.deletedId,
        localImageKey: result.localImageKey,
        canDeleteLocalImage: result.canDeleteLocalImage,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    if (err instanceof LooksValidationError) {
      return NextResponse.json(
        { error: err.code, message: err.message },
        { status: err.statusCode, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: '删除试穿记录失败，请稍后重试' },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
