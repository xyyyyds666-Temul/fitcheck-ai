import { createHash, randomBytes } from 'node:crypto';
import type { PrismaClient, User } from '@prisma/client';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import * as React from 'react';
import { getPrismaClient, isDefaultPrismaClient, prisma } from './db';
import { PasswordValidationError, hashPassword, verifyPassword } from './password';
import type { PrivacyMode } from './profile-shared';
import {
  captureGlobalEpoch,
  captureTokenEpoch,
  getCachedSession,
  invalidateSessionCacheByTokenHash,
  invalidateUserReadCache,
  isSessionTombstoned,
  setCachedSession,
} from './read-cache';

export type { PrivacyMode } from './profile-shared';

export const SESSION_COOKIE_NAME = 'fitcheck_session';
export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days

export interface PublicUser {
  id: string;
  username: string;
  email: string;
  freeTryOnCredits: number;
  privacyMode: PrivacyMode;
  createdAt: string;
  hasBodyProfile: boolean;
  wardrobeCount: number;
}

export class AuthInputError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'AuthInputError';
    this.statusCode = statusCode;
  }
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_PATTERN = /^[\p{L}\p{N}_-]{2,24}$/u;
// Precomputed dummy scrypt hash to equalize login timing when account does not exist.
const DUMMY_PASSWORD_HASH =
  'scrypt$0123456789abcdef0123456789abcdef$' + '0'.repeat(128);

export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function getInitialFreeCredits(): number {
  const raw = Number.parseInt(process.env.INITIAL_FREE_TRYON_CREDITS ?? '3', 10);
  if (!Number.isFinite(raw) || raw < 0 || raw > 50) return 3;
  return raw;
}

function toPrivacyMode(raw: string): PrivacyMode {
  if (raw === 'L2_BLUR_FACE' || raw === 'L3_FULL_LOCAL') return raw;
  return 'L1_PRESET';
}

export function sanitizeUser(
  user: User & {
    bodyProfile?: { id: string } | null;
    _count?: { wardrobeItems: number };
  },
): PublicUser {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    freeTryOnCredits: user.freeTryOnCredits,
    privacyMode: toPrivacyMode(user.privacyMode),
    createdAt: user.createdAt.toISOString(),
    hasBodyProfile: Boolean(user.bodyProfile),
    wardrobeCount: user._count?.wardrobeItems ?? 0,
  };
}

export async function registerAccount(
  input: { username: string; email?: string; password: string },
  db: PrismaClient = prisma,
): Promise<{ user: PublicUser; sessionToken: string; expiresAt: Date }> {
  const username = (input.username ?? '').trim();
  const rawEmail = (input.email ?? '').trim().toLowerCase();
  const password = input.password ?? '';

  if (!USERNAME_PATTERN.test(username)) {
    throw new AuthInputError('用户名需为 2~24 位中英文、数字、下划线或短横线', 400);
  }
  let email: string;
  if (rawEmail) {
    if (!EMAIL_PATTERN.test(rawEmail) || rawEmail.length > 120) {
      throw new AuthInputError('请输入有效的邮箱地址', 400);
    }
    email = rawEmail;
  } else {
    // Derive a stable unique internal identifier when registering with username + password only.
    const digest = createHash('sha256')
      .update(`fitcheck:username:${username.toLowerCase()}`, 'utf8')
      .digest('hex')
      .slice(0, 24);
    email = `u-${digest}@local.fitcheck.invalid`;
  }

  let passwordHash: string;
  try {
    passwordHash = await hashPassword(password);
  } catch (err) {
    if (err instanceof PasswordValidationError) {
      throw new AuthInputError(err.message, 400);
    }
    throw err;
  }

  const existing = await db.user.findFirst({
    where: {
      OR: [{ email }, { username }],
    },
    select: { email: true, username: true },
  });

  if (existing) {
    const conflictField = existing.email === email ? '该邮箱已被注册' : '该用户名已被占用';
    throw new AuthInputError(conflictField, 409);
  }

  const created = await db.user.create({
    data: {
      username,
      email,
      passwordHash,
      freeTryOnCredits: getInitialFreeCredits(),
      privacyMode: 'L1_PRESET',
    },
    include: {
      bodyProfile: { select: { id: true } },
      _count: { select: { wardrobeItems: true } },
    },
  });

  const { sessionToken, expiresAt } = await issueSession(created.id, db);
  invalidateUserReadCache(created.id);
  return { user: sanitizeUser(created), sessionToken, expiresAt };
}

export async function loginAccount(
  input: { identifier: string; password: string },
  db: PrismaClient = prisma,
): Promise<{ user: PublicUser; sessionToken: string; expiresAt: Date }> {
  const identifier = (input.identifier ?? '').trim();
  const password = input.password ?? '';

  if (!identifier || !password) {
    throw new AuthInputError('请输入用户名/邮箱与密码', 400);
  }
  if (identifier.length > 120 || password.length > 128) {
    throw new AuthInputError('账号或密码不正确', 401);
  }

  const normalizedEmail = identifier.toLowerCase();
  const found = await db.user.findFirst({
    where: {
      OR: [{ email: normalizedEmail }, { username: identifier }],
    },
    include: {
      bodyProfile: { select: { id: true } },
      _count: { select: { wardrobeItems: true } },
    },
  });

  if (!found) {
    await verifyPassword(password, DUMMY_PASSWORD_HASH);
    throw new AuthInputError('账号或密码不正确', 401);
  }

  const matched = await verifyPassword(password, found.passwordHash);
  if (!matched) {
    throw new AuthInputError('账号或密码不正确', 401);
  }

  const { sessionToken, expiresAt } = await issueSession(found.id, db);
  invalidateUserReadCache(found.id);
  return { user: sanitizeUser(found), sessionToken, expiresAt };
}

export async function issueSession(
  userId: string,
  db: PrismaClient = prisma,
  nowMs: number = Date.now(),
): Promise<{ sessionToken: string; expiresAt: Date }> {
  const sessionToken = randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(sessionToken);
  const nowDate = new Date(nowMs);
  const expiresAt = new Date(nowMs + SESSION_TTL_MS);

  await db.session.deleteMany({
    where: {
      userId,
      expiresAt: { lte: nowDate },
    },
  });

  await db.session.create({
    data: {
      tokenHash,
      userId,
      expiresAt,
    },
  });

  return { sessionToken, expiresAt };
}

interface SessionUserJoinRow {
  sessionId: string;
  sessionExpiresAt: Date;
  id: string;
  username: string;
  email: string;
  freeTryOnCredits: number;
  privacyMode: string;
  createdAt: Date;
  hasBodyProfile: boolean;
  wardrobeCount: number;
}

const requestCache: <T extends (...args: never[]) => unknown>(fn: T) => T =
  typeof React.cache === 'function' ? React.cache : (fn) => fn;

export interface ResolveSessionOptions {
  useReadCache?: boolean;
  forceCacheForTest?: boolean;
  cacheTtlMs?: number;
}

export async function resolveUserBySessionToken(
  rawToken: string | undefined | null,
  db: PrismaClient = prisma,
  nowMs: number = Date.now(),
  options: ResolveSessionOptions = {},
): Promise<PublicUser | null> {
  if (!rawToken || typeof rawToken !== 'string' || rawToken.length < 16) {
    return null;
  }

  const tokenHash = hashSessionToken(rawToken);
  const canUseCache =
    options.useReadCache === true &&
    (options.forceCacheForTest === true || isDefaultPrismaClient(db));

  let capturedTokenEpoch: number | undefined;
  let capturedGlobalEpoch: number | undefined;
  if (canUseCache) {
    if (isSessionTombstoned(tokenHash, nowMs)) {
      return null;
    }
    const cached = getCachedSession(tokenHash, nowMs);
    if (cached) {
      return cached.user;
    }
    capturedTokenEpoch = captureTokenEpoch(tokenHash);
    capturedGlobalEpoch = captureGlobalEpoch();
  }

  const rows = await db.$queryRaw<SessionUserJoinRow[]>`
    SELECT
      s."id" AS "sessionId",
      s."expiresAt" AS "sessionExpiresAt",
      u."id",
      u."username",
      u."email",
      u."freeTryOnCredits",
      u."privacyMode",
      u."createdAt",
      (bp."id" IS NOT NULL) AS "hasBodyProfile",
      (SELECT COUNT(*)::int FROM "WardrobeItem" wi WHERE wi."userId" = u."id") AS "wardrobeCount"
    FROM "Session" s
    INNER JOIN "User" u ON u."id" = s."userId"
    LEFT JOIN "BodyProfile" bp ON bp."userId" = u."id"
    WHERE s."tokenHash" = ${tokenHash}
    LIMIT 1
  `;

  const row = rows[0];
  if (!row) {
    if (canUseCache) {
      invalidateSessionCacheByTokenHash(tokenHash);
    }
    return null;
  }
  const expiresAtMs =
    row.sessionExpiresAt instanceof Date
      ? row.sessionExpiresAt.getTime()
      : new Date(row.sessionExpiresAt).getTime();
  if (expiresAtMs <= nowMs) {
    if (canUseCache) {
      invalidateSessionCacheByTokenHash(tokenHash);
    }
    await db.session.delete({ where: { id: row.sessionId } }).catch(() => {});
    return null;
  }

  const privacyMode: PrivacyMode =
    row.privacyMode === 'L2_BLUR_FACE' || row.privacyMode === 'L3_FULL_LOCAL'
      ? row.privacyMode
      : 'L1_PRESET';
  const createdAtIso =
    row.createdAt instanceof Date
      ? row.createdAt.toISOString()
      : new Date(row.createdAt).toISOString();

  const publicUser: PublicUser = {
    id: row.id,
    username: row.username,
    email: row.email,
    freeTryOnCredits: Number(row.freeTryOnCredits),
    privacyMode,
    createdAt: createdAtIso,
    hasBodyProfile: Boolean(row.hasBodyProfile),
    wardrobeCount: Number(row.wardrobeCount ?? 0),
  };

  if (canUseCache) {
    setCachedSession(tokenHash, publicUser, expiresAtMs, nowMs, options.cacheTtlMs, {
      expectedTokenEpoch: capturedTokenEpoch,
      expectedGlobalEpoch: capturedGlobalEpoch,
    });
  }

  return publicUser;
}

export async function revokeSessionByToken(
  rawToken: string | undefined | null,
  db: PrismaClient = prisma,
): Promise<void> {
  if (!rawToken || typeof rawToken !== 'string') return;
  const tokenHash = hashSessionToken(rawToken);
  invalidateSessionCacheByTokenHash(tokenHash, { tombstone: true });
  try {
    await db.session.deleteMany({ where: { tokenHash } });
  } finally {
    invalidateSessionCacheByTokenHash(tokenHash, { tombstone: true });
  }
}

function shouldUseSecureSessionCookie(): boolean {
  if (process.env.NODE_ENV !== 'production') {
    return false;
  }
  const configuredOrigin = process.env.APP_ORIGIN?.trim();
  if (!configuredOrigin) {
    return true;
  }
  try {
    return new URL(configuredOrigin).protocol !== 'http:';
  } catch {
    return true;
  }
}

export function buildSessionCookieOptions(expiresAt: Date) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: shouldUseSecureSessionCookie(),
    path: '/',
    expires: expiresAt,
  };
}

export function buildExpiredSessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: shouldUseSecureSessionCookie(),
    path: '/',
    maxAge: 0,
  };
}

export async function requireTokenUser(
  rawToken: string | undefined | null,
  db: PrismaClient = prisma,
): Promise<
  | { ok: true; user: PublicUser }
  | { ok: false; status: 401; body: { error: 'UNAUTHORIZED'; message: string } }
> {
  const user = await resolveUserBySessionToken(rawToken, db);
  if (!user) {
    return {
      ok: false,
      status: 401,
      body: { error: 'UNAUTHORIZED', message: '请先登录个人账号后再使用该功能' },
    };
  }
  return { ok: true, user };
}

function extractCookieFromHeader(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const segment of cookieHeader.split(';')) {
    const eqIndex = segment.indexOf('=');
    if (eqIndex === -1) continue;
    const key = segment.slice(0, eqIndex).trim();
    if (key !== name) continue;
    const rawValue = segment.slice(eqIndex + 1).trim();
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }
  return null;
}

const resolveCurrentUserForRequest = requestCache(async (): Promise<PublicUser | null> => {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  const db = getPrismaClient();
  return resolveUserBySessionToken(token, db, Date.now(), {
    useReadCache: isDefaultPrismaClient(db),
  });
});

export async function getCurrentUser(): Promise<PublicUser | null> {
  return resolveCurrentUserForRequest();
}

export async function requireApiUser(
  request?: Request,
  db: PrismaClient = getPrismaClient(),
): Promise<
  { user: PublicUser; response?: never } | { user?: never; response: NextResponse }
> {
  let token: string | undefined | null = null;
  try {
    const cookieStore = await cookies();
    token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  } catch {
    if (request) {
      token = extractCookieFromHeader(request.headers.get('cookie'), SESSION_COOKIE_NAME);
    }
  }

  const check = await requireTokenUser(token, db);
  if (!check.ok) {
    return {
      response: NextResponse.json(check.body, { status: check.status }),
    };
  }
  return { user: check.user };
}
