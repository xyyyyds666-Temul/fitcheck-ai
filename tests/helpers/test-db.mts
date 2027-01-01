import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';

const MIGRATION_FILES = [
  'prisma/migrations/0001_init/migration.sql',
  'prisma/migrations/0002_enable_rls/migration.sql',
];

let cachedMigrationStatements: string[] | null = null;

function splitSqlStatements(sql: string): string[] {
  return sql
    .split(';')
    .map(stmt =>
      stmt
        .split('\n')
        .filter(line => !line.trim().startsWith('--'))
        .join('\n')
        .trim(),
    )
    .filter(Boolean);
}

function getMigrationStatements(): string[] {
  if (cachedMigrationStatements) return cachedMigrationStatements;

  const statements: string[] = [];
  for (const relPath of MIGRATION_FILES) {
    const raw = readFileSync(join(process.cwd(), relPath), 'utf8');
    for (const stmt of splitSqlStatements(raw)) {
      // Never touch the public schema from isolated test setup.
      if (/^CREATE\s+SCHEMA\b/i.test(stmt)) continue;
      statements.push(stmt);
    }
  }

  cachedMigrationStatements = statements;
  return statements;
}

function buildSafeSchemaName(prefix: string): string {
  const suffix = `${Date.now()}_${randomBytes(3).toString('hex')}`;
  const cleanPrefix = prefix
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'suite';
  const maxPrefixLen = Math.max(1, 63 - 'test_'.length - 1 - suffix.length);
  const trimmedPrefix = cleanPrefix.slice(0, maxPrefixLen).replace(/_+$/g, '') || 's';
  return `test_${trimmedPrefix}_${suffix}`;
}

function loadTestEnvFallback(): void {
  if (process.env.TEST_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim()) {
    return;
  }
  const envPath = join(process.cwd(), '.env');
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (key !== 'TEST_DATABASE_URL' && key !== 'DATABASE_URL' && key !== 'DIRECT_URL') continue;
    if (process.env[key]?.trim()) continue;
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (val) process.env[key] = val;
  }
}

function resolvePostgresBaseUrl(): string {
  loadTestEnvFallback();
  const baseUrl = process.env.TEST_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim();
  if (!baseUrl || (!baseUrl.startsWith('postgres://') && !baseUrl.startsWith('postgresql://'))) {
    throw new Error(
      'TEST_DATABASE_URL or DATABASE_URL must be set to a PostgreSQL URI (postgres:// or postgresql://) to run isolated database tests.',
    );
  }
  return baseUrl;
}

function withQueryParam(rawUrl: string, updates: Record<string, string>, onlyIfMissing?: string[]): string {
  const parsed = new URL(rawUrl);
  for (const [key, value] of Object.entries(updates)) {
    if (onlyIfMissing?.includes(key) && parsed.searchParams.has(key)) {
      continue;
    }
    parsed.searchParams.set(key, value);
  }
  return parsed.toString();
}

export async function createIsolatedTestDatabase(prefix: string): Promise<{
  db: PrismaClient;
  schemaName: string;
  cleanup: () => Promise<void>;
}> {
  const baseUrl = resolvePostgresBaseUrl();
  const schemaName = buildSafeSchemaName(prefix);

  if (!/^[a-z0-9_]{1,63}$/.test(schemaName)) {
    throw new Error(`Invalid generated schema name: ${schemaName}`);
  }

  const adminUrl = withQueryParam(baseUrl, { connection_limit: '2' }, ['connection_limit']);
  const adminDb = new PrismaClient({
    datasources: {
      db: { url: adminUrl },
    },
  });

  const testUrl = withQueryParam(
    baseUrl,
    { schema: schemaName, connection_limit: '5' },
    ['connection_limit'],
  );
  const db = new PrismaClient({
    datasources: {
      db: { url: testUrl },
    },
  });

  const cleanup = async () => {
    try {
      await db.$disconnect();
    } finally {
      try {
        await adminDb.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE;`);
      } finally {
        await adminDb.$disconnect();
      }
    }
  };

  try {
    await adminDb.$executeRawUnsafe(`CREATE SCHEMA "${schemaName}";`);
    await db.$executeRawUnsafe(`SET search_path TO "${schemaName}";`);

    const statements = getMigrationStatements();
    for (const statement of statements) {
      await db.$executeRawUnsafe(`${statement};`);
    }
  } catch (err) {
    await cleanup().catch(() => {});
    throw err;
  }

  return {
    db,
    schemaName,
    cleanup,
  };
}
