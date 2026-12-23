import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { GET as getHealth } from '../src/app/api/health/route.ts';
import { createIsolatedTestDatabase } from './helpers/test-db.mts';

function normalizeSqlScript(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trim();
}

test('GET /api/health returns 200 status ok without requiring authentication', async () => {
  const response = await getHealth();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store, max-age=0');

  const body = (await response.json()) as {
    status: string;
    service: string;
    timestamp: string;
  };
  assert.equal(body.status, 'ok');
  assert.equal(body.service, 'fitcheck-ai');
  assert.equal(typeof body.timestamp, 'string');
  assert.ok(!Number.isNaN(Date.parse(body.timestamp)), 'timestamp must be valid ISO-8601');
});

test('Prisma baseline migration 0001_init matches schema.prisma DDL, indexes, and foreign-key cascades', async () => {
  const committedMigrationSql = readFileSync(
    join(process.cwd(), 'prisma/migrations/0001_init/migration.sql'),
    'utf8',
  );
  const canonicalSchemaDdl = execSync(
    'npx prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script',
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  // Verify zero drift across all columns, types, defaults, unique indexes, secondary indexes, and FK constraints.
  assert.equal(
    normalizeSqlScript(committedMigrationSql),
    normalizeSqlScript(canonicalSchemaDdl),
    '0001_init/migration.sql must stay in exact sync with prisma/schema.prisma baseline DDL',
  );

  // Reuse createIsolatedTestDatabase per project test rules to inspect live SQLite schema metadata.
  const isolated = await createIsolatedTestDatabase('fitcheck-health-migration-');
  try {
    const tables = await isolated.db.$queryRawUnsafe<Array<{ name: string }>>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    );
    assert.deepEqual(
      tables.map(row => row.name),
      [
        'BodyProfile',
        'GarmentAnalysis',
        'LiveUsageCounter',
        'Session',
        'TryOnLook',
        'User',
        'WardrobeItem',
      ],
    );

    const cascadeUserTables = [
      'Session',
      'BodyProfile',
      'WardrobeItem',
      'GarmentAnalysis',
      'TryOnLook',
    ];
    for (const tableName of cascadeUserTables) {
      const fks = await isolated.db.$queryRawUnsafe<
        Array<{ table: string; from: string; to: string; on_delete: string }>
      >(`PRAGMA foreign_key_list("${tableName}")`);
      assert.equal(fks.length, 1, `${tableName} must declare exactly 1 foreign key to User`);
      assert.equal(fks[0]?.table, 'User');
      assert.equal(fks[0]?.from, 'userId');
      assert.equal(fks[0]?.to, 'id');
      assert.equal(fks[0]?.on_delete, 'CASCADE');
    }

    // LiveUsageCounter must have NO foreign key to User so account deletion cannot reset daily public quotas.
    const quotaFks = await isolated.db.$queryRawUnsafe<Array<unknown>>(
      'PRAGMA foreign_key_list("LiveUsageCounter")',
    );
    assert.equal(quotaFks.length, 0, 'LiveUsageCounter must not cascade on User deletion');
  } finally {
    await isolated.cleanup();
  }
});
