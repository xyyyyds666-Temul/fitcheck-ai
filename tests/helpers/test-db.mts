import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';

let cachedMigrationStatements: string[] | null = null;

function getMigrationFiles(): string[] {
  const migrationsRoot = join(process.cwd(), 'prisma', 'migrations');
  const entries = readdirSync(migrationsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const files: string[] = [];
  for (const dirName of entries) {
    const sqlPath = join(migrationsRoot, dirName, 'migration.sql');
    if (existsSync(sqlPath)) {
      files.push(sqlPath);
    }
  }
  return files;
}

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
  for (const fullPath of getMigrationFiles()) {
    const raw = readFileSync(fullPath, 'utf8');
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
  if (process.env.TEST_DATABASE_URL?.trim()) {
    return;
  }
  const envPath = join(process.cwd(), '.env');
  if (!existsSync(envPath)) return;
  const content = readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^export\s+/, '');
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (key !== 'TEST_DATABASE_URL') continue;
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
  const baseUrl = process.env.TEST_DATABASE_URL?.trim();
  if (!baseUrl || (!baseUrl.startsWith('postgres://') && !baseUrl.startsWith('postgresql://'))) {
    throw new Error(
      'TEST_DATABASE_URL must be explicitly set to a PostgreSQL URI (postgres:// or postgresql://) to run isolated database tests. Refusing to fall back to DATABASE_URL.',
    );
  }
  const parsed = new URL(baseUrl);
  if (parsed.searchParams.get('pgbouncer') === 'true' || parsed.port === '6543') {
    throw new Error(
      'TEST_DATABASE_URL must use a direct or Session Pooler connection (not PgBouncer transaction mode / port 6543) for schema-isolated DDL tests.',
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
