import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { PrismaClient } from '@prisma/client';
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

let tempDir = '';
let db: PrismaClient;

before(async () => {
  tempDir = mkdtempSync(join(tmpdir(), 'fitcheck-day1-test-'));
  const dbPath = join(tempDir, 'test.db').replace(/\\/g, '/');
  db = new PrismaClient({
    datasources: {
      db: { url: `file:${dbPath}` },
    },
  });

  await db.$executeRawUnsafe(`
    CREATE TABLE "User" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "username" TEXT NOT NULL,
      "email" TEXT NOT NULL,
      "passwordHash" TEXT NOT NULL,
      "freeTryOnCredits" INTEGER NOT NULL DEFAULT 3,
      "privacyMode" TEXT NOT NULL DEFAULT 'L1_PRESET',
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL
    );
  `);
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX "User_username_key" ON "User"("username");`);
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX "User_email_key" ON "User"("email");`);

  await db.$executeRawUnsafe(`
    CREATE TABLE "Session" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "tokenHash" TEXT NOT NULL,
      "userId" TEXT NOT NULL,
      "expiresAt" DATETIME NOT NULL,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    );
  `);
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX "Session_tokenHash_key" ON "Session"("tokenHash");`);

  await db.$executeRawUnsafe(`
    CREATE TABLE "BodyProfile" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "userId" TEXT NOT NULL,
      "heightCm" REAL NOT NULL,
      "weightKg" REAL NOT NULL,
      "chestCm" REAL,
      "waistCm" REAL,
      "hipCm" REAL,
      "shoulderCm" REAL,
      "bodyShape" TEXT,
      "skinTone" TEXT,
      "presetAvatarId" TEXT NOT NULL DEFAULT 'female-standard-m',
      "styleMemoryJson" TEXT NOT NULL DEFAULT '{"liked":[],"avoid":[]}',
      "updatedAt" DATETIME NOT NULL,
      CONSTRAINT "BodyProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    );
  `);
  await db.$executeRawUnsafe(`CREATE UNIQUE INDEX "BodyProfile_userId_key" ON "BodyProfile"("userId");`);

  await db.$executeRawUnsafe(`
    CREATE TABLE "WardrobeItem" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "userId" TEXT NOT NULL,
      "name" TEXT NOT NULL,
      "category" TEXT NOT NULL,
      "color" TEXT NOT NULL,
      "fitStyle" TEXT NOT NULL,
      "season" TEXT,
      "summaryText" TEXT NOT NULL,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "WardrobeItem_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    );
  `);
});

after(async () => {
  await db?.$disconnect();
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true });
  }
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
