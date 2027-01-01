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

  // Reuse createIsolatedTestDatabase per project test rules to inspect live PostgreSQL schema metadata.
  const isolated = await createIsolatedTestDatabase('fitcheck-health-migration-');
  try {
    const tables = await isolated.db.$queryRawUnsafe<Array<{ table_name: string }>>(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'
       ORDER BY table_name`,
    );
    assert.deepEqual(
      tables.map(row => row.table_name),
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

    const fks = await isolated.db.$queryRawUnsafe<
      Array<{
        table_name: string;
        column_name: string;
        foreign_table_name: string;
        foreign_column_name: string;
        delete_rule: string;
      }>
    >(
      `SELECT
         tc.table_name,
         kcu.column_name,
         ccu.table_name AS foreign_table_name,
         ccu.column_name AS foreign_column_name,
         rc.delete_rule
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON tc.constraint_name = kcu.constraint_name
        AND tc.table_schema = kcu.table_schema
       JOIN information_schema.constraint_column_usage ccu
         ON ccu.constraint_name = tc.constraint_name
        AND ccu.table_schema = tc.table_schema
       JOIN information_schema.referential_constraints rc
         ON rc.constraint_name = tc.constraint_name
        AND rc.constraint_schema = tc.table_schema
       WHERE tc.table_schema = current_schema()
         AND tc.constraint_type = 'FOREIGN KEY'
       ORDER BY tc.table_name, kcu.column_name`,
    );

    const cascadeUserTables = [
      'Session',
      'BodyProfile',
      'WardrobeItem',
      'GarmentAnalysis',
      'TryOnLook',
    ];
    for (const tableName of cascadeUserTables) {
      const tableFks = fks.filter(fk => fk.table_name === tableName);
      assert.equal(tableFks.length, 1, `${tableName} must declare exactly 1 foreign key to User`);
      assert.equal(tableFks[0]?.foreign_table_name, 'User');
      assert.equal(tableFks[0]?.column_name, 'userId');
      assert.equal(tableFks[0]?.foreign_column_name, 'id');
      assert.equal(tableFks[0]?.delete_rule, 'CASCADE');
    }

    // LiveUsageCounter must have NO foreign key to User so account deletion cannot reset daily public quotas.
    const quotaFks = fks.filter(fk => fk.table_name === 'LiveUsageCounter');
    assert.equal(quotaFks.length, 0, 'LiveUsageCounter must not cascade on User deletion');

    // Verify Row Level Security (0002_enable_rls) is enabled on all 7 tables.
    const rlsRows = await isolated.db.$queryRawUnsafe<
      Array<{ relname: string; relrowsecurity: boolean }>
    >(
      `SELECT c.relname, c.relrowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = current_schema() AND c.relkind = 'r'
       ORDER BY c.relname`,
    );
    assert.deepEqual(
      rlsRows.map(row => row.relname),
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
    for (const row of rlsRows) {
      assert.equal(row.relrowsecurity, true, `RLS must be enabled on table ${row.relname}`);
    }
  } finally {
    await isolated.cleanup();
  }
});
