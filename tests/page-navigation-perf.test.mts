import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import {
  issueSession,
  registerAccount,
  resolveUserBySessionToken,
} from '../src/lib/auth.ts';
import { ProfileValidationError, getMemorySnapshot } from '../src/lib/profile.ts';
import { buildLiveQuotaSummary, getCachedLiveQuotaSummary } from '../src/lib/quota.ts';
import { createIsolatedTestDatabase } from './helpers/test-db.mts';

let db: PrismaClient;
let cleanupDb: (() => Promise<void>) | null = null;
const globalPrismaSlot = globalThis as unknown as { fitcheckPrismaOverride?: PrismaClient };

before(async () => {
  const created = await createIsolatedTestDatabase('fitcheck-nav-perf-');
  db = created.db;
  cleanupDb = created.cleanup;
  globalPrismaSlot.fitcheckPrismaOverride = db;
});

after(async () => {
  delete globalPrismaSlot.fitcheckPrismaOverride;
  if (cleanupDb) {
    await cleanupDb();
  }
});

test('TC-01 & TC-08: single-SQL JOIN resolveUserBySessionToken matches brand-new and populated accounts', async () => {
  const { user, sessionToken } = await registerAccount(
    { username: 'perf_join_u1', email: 'perf_join_u1@example.com', password: 'Password123!' },
    db,
  );

  // Brand-new account: no BodyProfile, 0 wardrobe items
  const resolvedNew = await resolveUserBySessionToken(sessionToken, db);
  assert.ok(resolvedNew);
  assert.equal(resolvedNew.id, user.id);
  assert.equal(resolvedNew.username, 'perf_join_u1');
  assert.equal(resolvedNew.email, 'perf_join_u1@example.com');
  assert.equal(resolvedNew.privacyMode, 'L1_PRESET');
  assert.equal(resolvedNew.hasBodyProfile, false);
  assert.equal(resolvedNew.wardrobeCount, 0);
  assert.ok(!Number.isNaN(Date.parse(resolvedNew.createdAt)));

  // Populate BodyProfile + 3 WardrobeItems + update privacyMode
  await db.user.update({
    where: { id: user.id },
    data: { privacyMode: 'L3_FULL_LOCAL' },
  });
  await db.bodyProfile.create({
    data: { userId: user.id, heightCm: 165, weightKg: 52 },
  });
  for (let i = 1; i <= 3; i += 1) {
    await db.wardrobeItem.create({
      data: {
        userId: user.id,
        name: `单品${i}`,
        category: 'top',
        color: '米白',
        fitStyle: '修身',
        summaryText: `米白修身单品${i}`,
      },
    });
  }

  const resolvedPopulated = await resolveUserBySessionToken(sessionToken, db);
  assert.ok(resolvedPopulated);
  assert.equal(resolvedPopulated.id, user.id);
  assert.equal(resolvedPopulated.privacyMode, 'L3_FULL_LOCAL');
  assert.equal(resolvedPopulated.hasBodyProfile, true);
  assert.equal(resolvedPopulated.wardrobeCount, 3);
});

test('TC-06: invalid, missing, and expired sessions return null and clean up expired row', async () => {
  assert.equal(await resolveUserBySessionToken(null, db), null);
  assert.equal(await resolveUserBySessionToken('short', db), null);
  assert.equal(await resolveUserBySessionToken('nonexistent-token-1234567890', db), null);

  const { user } = await registerAccount(
    { username: 'perf_exp_u1', email: 'perf_exp_u1@example.com', password: 'Password123!' },
    db,
  );
  const pastMs = Date.now() - 20 * 24 * 60 * 60 * 1000;
  const { sessionToken } = await issueSession(user.id, db, pastMs);
  const beforeCount = await db.session.count({ where: { userId: user.id } });
  assert.ok(beforeCount >= 1);

  const resolved = await resolveUserBySessionToken(sessionToken, db);
  assert.equal(resolved, null);

  const afterCount = await db.session.count({ where: { userId: user.id } });
  assert.equal(afterCount, beforeCount - 1, 'Expired session must be deleted on lookup');
});

test('TC-03 & TC-07: parallel getMemorySnapshot returns complete snapshot and throws 404 on missing user', async () => {
  const { user } = await registerAccount(
    { username: 'perf_snap_u1', email: 'perf_snap_u1@example.com', password: 'Password123!' },
    db,
  );
  await db.bodyProfile.create({
    data: { userId: user.id, heightCm: 170, weightKg: 60 },
  });
  await db.wardrobeItem.create({
    data: {
      userId: user.id,
      name: '浅蓝直筒牛仔裤',
      category: 'bottom',
      color: '浅蓝',
      fitStyle: '直筒',
      summaryText: '浅蓝直筒牛仔裤',
    },
  });

  const snapshot = await getMemorySnapshot(user.id, db);
  assert.equal(snapshot.userId, user.id);
  assert.equal(snapshot.bodyProfile?.heightCm, 170);
  assert.equal(snapshot.bodyProfile?.weightKg, 60);
  assert.equal(snapshot.wardrobeItems.length, 1);
  assert.equal(snapshot.wardrobeItems[0]?.name, '浅蓝直筒牛仔裤');

  await assert.rejects(
    () => getMemorySnapshot('nonexistent-user-id-xyz', db),
    (err: unknown) => err instanceof ProfileValidationError && err.statusCode === 404,
  );
});

test('TC-02 & TC-09: getCachedLiveQuotaSummary matches buildLiveQuotaSummary accurately', async () => {
  const { user } = await registerAccount(
    { username: 'perf_quota_u1', email: 'perf_quota_u1@example.com', password: 'Password123!' },
    db,
  );
  const direct = await buildLiveQuotaSummary(user, db);
  const cached = await getCachedLiveQuotaSummary(user);
  assert.deepEqual(cached, direct);
});

test('TC-04: route loading.tsx skeleton files exist for all primary pages', () => {
  const routes = [
    'src/app/loading.tsx',
    'src/app/profile/loading.tsx',
    'src/app/compare/loading.tsx',
    'src/app/keys/loading.tsx',
  ];
  for (const rel of routes) {
    assert.ok(existsSync(join(process.cwd(), rel)), `${rel} must exist`);
  }
});
