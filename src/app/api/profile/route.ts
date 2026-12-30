import { NextResponse } from 'next/server';
import { requireApiUser } from '@/lib/auth';
import {
  ProfileValidationError,
  getMemorySnapshot,
  updatePrivacySettings,
  upsertBodyProfileAndPrivacy,
} from '@/lib/profile';
import { readBoundedJsonBody, verifySameOriginMutation } from '@/lib/security';

export async function GET() {
  const auth = await requireApiUser();
  if (auth.response) return auth.response;

  try {
    const snapshot = await getMemorySnapshot(auth.user.id);
    return NextResponse.json(
      { snapshot },
      { status: 200, headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  } catch (err) {
    if (err instanceof ProfileValidationError) {
      return NextResponse.json(
        { error: 'PROFILE_ERROR', message: err.message },
        { status: err.statusCode },
      );
    }
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: '读取个人记忆库失败' },
      { status: 500 },
    );
  }
}

export async function PUT(request: Request) {
  const csrfDenied = verifySameOriginMutation(request, { requireJsonContentType: true });
  if (csrfDenied) return csrfDenied;

  const auth = await requireApiUser();
  if (auth.response) return auth.response;

  const parsed = await readBoundedJsonBody(request);
  if (!parsed.ok) return parsed.response;

  try {
    const snapshot = await upsertBodyProfileAndPrivacy(auth.user.id, parsed.data);
    return NextResponse.json({ ok: true, snapshot }, { status: 200 });
  } catch (err) {
    if (err instanceof ProfileValidationError) {
      return NextResponse.json(
        { error: 'VALIDATION_ERROR', message: err.message },
        { status: err.statusCode },
      );
    }
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: '保存身材档案失败' },
      { status: 500 },
    );
  }
}

export async function PATCH(request: Request) {
  const csrfDenied = verifySameOriginMutation(request, { requireJsonContentType: true });
  if (csrfDenied) return csrfDenied;

  const auth = await requireApiUser();
  if (auth.response) return auth.response;

  const parsed = await readBoundedJsonBody(request);
  if (!parsed.ok) return parsed.response;

  try {
    const result = await updatePrivacySettings(auth.user.id, parsed.data);
    return NextResponse.json({ ok: true, ...result }, { status: 200 });
  } catch (err) {
    if (err instanceof ProfileValidationError) {
      return NextResponse.json(
        { error: 'VALIDATION_ERROR', message: err.message },
        { status: err.statusCode },
      );
    }
    return NextResponse.json(
      { error: 'INTERNAL_ERROR', message: '更新隐私设置失败' },
      { status: 500 },
    );
  }
}
