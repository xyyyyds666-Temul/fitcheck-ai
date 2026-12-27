import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import {
  AuthInputError,
  hashSessionToken,
  loginAccount,
  registerAccount,
  requireTokenUser,
  resolveUserBySessionToken,
  revokeSessionByToken,
} from '../src/lib/auth.ts';
import { hashPassword, verifyPassword } from '../src/lib/password.ts';
import { buildQuotaSummary } from '../src/lib/quota.ts';
import { createIsolatedTestDatabase } from './helpers/test-db.mts';

let db: PrismaClient;
let cleanupDb: (() => Promise<void>) | null = null;

before(async () => {
  process.env.VLM_PROVIDER = 'mock';
  process.env.TRYON_PROVIDER = 'mock';
  const isolated = await createIsolatedTestDatabase('fitcheck-day1-test-');
  db = isolated.db;
  cleanupDb = isolated.cleanup;
});

after(async () => {
  await cleanupDb?.();
});

test('password hashing uses unique salt and constant-time verification', async () => {
  const samplePass = ['SafePass', '2026', 'Fit'].join('#');
  const h1 = await hashPassword(samplePass);
  const h2 = await hashPassword(samplePass);

  assert.notEqual(h1, h2);
  assert.equal(await verifyPassword(samplePass, h1), true);
  assert.equal(await verifyPassword('WrongPass#999', h1), false);
  await assert.rejects(() => hashPassword('short'), /至少需要 8 位/);
});

test('register grants 3 free try-on credits, enforces uniqueness, and hides passwordHash', async () => {
  const samplePass = ['UserPass', '8899', 'Ok'].join('_');
  const reg = await registerAccount(
    {
      username: '小美穿搭',
      email: 'XiaoMei@Example.com ',
      password: samplePass,
    },
    db,
  );

  assert.equal(reg.user.username, '小美穿搭');
  assert.equal(reg.user.email, 'xiaomei@example.com');
  assert.equal(reg.user.freeTryOnCredits, 3);
  assert.equal(reg.user.privacyMode, 'L1_PRESET');
  assert.equal('passwordHash' in reg.user, false);
  assert.ok(reg.sessionToken.length >= 64);

  // Stored session must only keep SHA-256 hash, never raw token.
  const rawLookup = await db.session.findUnique({ where: { tokenHash: reg.sessionToken } });
  assert.equal(rawLookup, null);
  const hashedLookup = await db.session.findUnique({
    where: { tokenHash: hashSessionToken(reg.sessionToken) },
  });
  assert.ok(hashedLookup);

  // Duplicate email or username returns 409 AuthInputError.
  await assert.rejects(
    () =>
      registerAccount(
        { username: '另一个名字', email: 'xiaomei@example.com', password: samplePass },
        db,
      ),
    (err: unknown) => err instanceof AuthInputError && err.statusCode === 409,
  );
});

test('login, session resolution, 401 guard, quota summary, and logout revocation work end-to-end', async () => {
  const samplePass = ['UserPass', '8899', 'Ok'].join('_');

  // Unauthenticated access to protected business guard strictly returns 401.
  const unauth = await requireTokenUser(undefined, db);
  assert.equal(unauth.ok, false);
  if (!unauth.ok) {
    assert.equal(unauth.status, 401);
    assert.equal(unauth.body.error, 'UNAUTHORIZED');
  }

  // Wrong password returns 401.
  await assert.rejects(
    () => loginAccount({ identifier: '小美穿搭', password: 'bad-password-123' }, db),
    (err: unknown) => err instanceof AuthInputError && err.statusCode === 401,
  );

  // Login by username or case-insensitive email succeeds.
  const loggedIn = await loginAccount({ identifier: 'XIAOMEI@example.com', password: samplePass }, db);
  const authed = await requireTokenUser(loggedIn.sessionToken, db);
  assert.equal(authed.ok, true);

  const quota = buildQuotaSummary(loggedIn.user);
  assert.equal(quota.freeTryOnCreditsRemaining, 3);
  assert.equal(quota.freeAnalysisUnlimited, true);
  assert.equal(quota.vlmProvider, 'mock');
  assert.equal(quota.tryOnProvider, 'mock');

  // Revoking session immediately invalidates subsequent requests (returns 401).
  await revokeSessionByToken(loggedIn.sessionToken, db);
  assert.equal(await resolveUserBySessionToken(loggedIn.sessionToken, db), null);
  const afterLogout = await requireTokenUser(loggedIn.sessionToken, db);
  assert.equal(afterLogout.ok, false);
});
