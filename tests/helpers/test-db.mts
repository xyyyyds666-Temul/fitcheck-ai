import { execSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';

let cachedSchemaDdl: string | null = null;

function getSchemaDdlFromPrisma(): string {
  if (cachedSchemaDdl) return cachedSchemaDdl;
  cachedSchemaDdl = execSync(
    'npx prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script',
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  return cachedSchemaDdl;
}

export async function createIsolatedTestDatabase(prefix: string): Promise<{
  db: PrismaClient;
  cleanup: () => Promise<void>;
}> {
  const tempDir = mkdtempSync(join(tmpdir(), prefix));
  const dbPath = join(tempDir, 'test.db').replace(/\\/g, '/');
  const db = new PrismaClient({
    datasources: {
      db: { url: `file:${dbPath}` },
    },
  });

  const ddlScript = getSchemaDdlFromPrisma();
  const statements = ddlScript
    .split(';')
    .map(stmt =>
      stmt
        .split('\n')
        .filter(line => !line.trim().startsWith('--'))
        .join('\n')
        .trim(),
    )
    .filter(Boolean);

  for (const statement of statements) {
    await db.$executeRawUnsafe(`${statement};`);
  }

  return {
    db,
    cleanup: async () => {
      await db.$disconnect();
      rmSync(tempDir, { recursive: true, force: true });
    },
  };
}
