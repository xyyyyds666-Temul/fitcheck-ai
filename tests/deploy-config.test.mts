import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test, { afterEach } from 'node:test';
import {
  buildExpiredSessionCookieOptions,
  buildSessionCookieOptions,
} from '../src/lib/auth.ts';
import {
  computeCompactDataUrlCacheKey,
  computeTryOnSignature,
  sha256HexFallback,
} from '../src/lib/tryon-shared.ts';

const ROOT = resolve(process.cwd());
const mutableEnv = process.env as Record<string, string | undefined>;
const ORIGINAL_NODE_ENV = mutableEnv.NODE_ENV;
const ORIGINAL_APP_ORIGIN = mutableEnv.APP_ORIGIN;

afterEach(() => {
  if (ORIGINAL_NODE_ENV === undefined) {
    delete mutableEnv.NODE_ENV;
  } else {
    mutableEnv.NODE_ENV = ORIGINAL_NODE_ENV;
  }
  if (ORIGINAL_APP_ORIGIN === undefined) {
    delete mutableEnv.APP_ORIGIN;
  } else {
    mutableEnv.APP_ORIGIN = ORIGINAL_APP_ORIGIN;
  }
});

test('buildSessionCookieOptions and buildExpiredSessionCookieOptions share fail-closed secure policy', () => {
  const expiresAt = new Date('2027-02-01T00:00:00.000Z');

  mutableEnv.NODE_ENV = 'development';
  delete mutableEnv.APP_ORIGIN;
  assert.equal(buildSessionCookieOptions(expiresAt).secure, false);
  assert.equal(buildExpiredSessionCookieOptions().secure, false);

  mutableEnv.NODE_ENV = 'production';
  delete mutableEnv.APP_ORIGIN;
  assert.equal(buildSessionCookieOptions(expiresAt).secure, true);
  assert.equal(buildExpiredSessionCookieOptions().secure, true);

  mutableEnv.APP_ORIGIN = 'https://fitcheck.example.com';
  assert.equal(buildSessionCookieOptions(expiresAt).secure, true);
  assert.equal(buildExpiredSessionCookieOptions().secure, true);

  mutableEnv.APP_ORIGIN = 'not-a-valid-url';
  assert.equal(buildSessionCookieOptions(expiresAt).secure, true);
  assert.equal(buildExpiredSessionCookieOptions().secure, true);

  mutableEnv.APP_ORIGIN = 'http://123.56.78.90';
  const httpOpts = buildSessionCookieOptions(expiresAt);
  const expiredOpts = buildExpiredSessionCookieOptions();
  assert.equal(httpOpts.secure, false);
  assert.equal(expiredOpts.secure, false);
  assert.equal(expiredOpts.maxAge, 0);
  assert.equal(httpOpts.httpOnly, true);
  assert.equal(httpOpts.sameSite, 'lax');
  assert.equal(httpOpts.path, '/');

  for (const routeFile of ['src/app/api/auth/logout/route.ts', 'src/app/api/auth/destroy/route.ts']) {
    const src = readFileSync(resolve(ROOT, routeFile), 'utf8');
    assert.match(src, /buildExpiredSessionCookieOptions\(\)/);
  }
});

test('next.config.mjs enables standalone output for compact Docker image', () => {
  const nextConfig = readFileSync(resolve(ROOT, 'next.config.mjs'), 'utf8');
  assert.match(nextConfig, /output\s*:\s*['"]standalone['"]/);
});

test('Dockerfile follows non-root, standalone, shared China apt mirror base, matching OpenSSL prisma-cli, and pinned version rules', () => {
  const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')) as {
    devDependencies: { prisma: string };
  };
  const dockerfile = readFileSync(resolve(ROOT, 'Dockerfile'), 'utf8');

  assert.equal(dockerfile.includes('\r'), false, 'Dockerfile must use LF line endings');
  assert.equal(
    /^#\s*syntax=/m.test(dockerfile),
    false,
    'Dockerfile must not declare remote # syntax= frontend that blocks offline/China builds',
  );
  assert.match(dockerfile, /FROM node:22-bookworm-slim AS base/);
  const baseStage = dockerfile.split(/AS base/)[1]?.split(/FROM base AS /)[0] ?? '';
  assert.match(baseStage, /DEBIAN_MIRROR/);
  assert.match(baseStage, /\*\[!a-zA-Z0-9\.-]\*/);
  assert.match(
    baseStage,
    /sed -i "s\|deb\\\.debian\\\.org\|\$\{DEBIAN_MIRROR\}\|g" \/etc\/apt\/sources\.list\.d\/debian\.sources/,
  );
  assert.match(baseStage, /ca-certificates openssl/);

  const aptInstallMatches = dockerfile.match(/apt-get install/g) ?? [];
  assert.equal(aptInstallMatches.length, 1, 'Dockerfile should run apt-get install only once in base stage');

  for (const stage of ['deps', 'prisma-cli', 'builder', 'runner']) {
    assert.match(
      dockerfile,
      new RegExp(`FROM base AS ${stage}`),
      `Stage ${stage} must inherit from shared base stage`,
    );
  }

  assert.match(dockerfile, /USER nextjs/);
  assert.match(dockerfile, /COPY --from=builder \/app\/\.next\/standalone \.\//);
  assert.match(dockerfile, /HOSTNAME="0\.0\.0\.0"/);
  assert.match(dockerfile, /HEALTHCHECK/);
  assert.ok(
    dockerfile.includes(`prisma@${pkg.devDependencies.prisma}`),
    `Expected Dockerfile to pin prisma@${pkg.devDependencies.prisma}`,
  );

  // Verify prisma-cli stage targets debian-openssl-3.0.x matching base/runner OpenSSL 3.
  const prismaCliStage =
    dockerfile.split(/AS prisma-cli/)[1]?.split(/FROM base AS /)[0] ?? '';
  assert.match(
    prismaCliStage,
    /PRISMA_CLI_BINARY_TARGETS=debian-openssl-3\.0\.x/,
    'prisma-cli stage must target debian-openssl-3.0.x',
  );

  const entrypoint = readFileSync(resolve(ROOT, 'docker-entrypoint.sh'), 'utf8');
  assert.match(entrypoint, /prisma migrate deploy/);
  assert.match(entrypoint, /CHANGE_ME_/);
  assert.equal(entrypoint.includes('\r'), false, 'docker-entrypoint.sh must use LF line endings');
});

test('docker-compose.yml keeps db and web internal-only and exposes only caddy 80/443', () => {
  const compose = readFileSync(resolve(ROOT, 'docker-compose.yml'), 'utf8');
  assert.match(compose, /POSTGRES_PASSWORD:\s*\$\{POSTGRES_PASSWORD:\?/);
  assert.match(compose, /DEBIAN_MIRROR:\s*\$\{DEBIAN_MIRROR-mirrors\.aliyun\.com\}/);
  assert.match(compose, /"80:80"/);
  assert.match(compose, /"443:443"/);
  assert.equal(/network_mode\s*:\s*['"]?host/.test(compose), false, 'must not use host network mode');

  const dbSection = compose.split(/\n  web:/)[0];
  assert.equal(/\n\s+ports:/.test(dbSection), false, 'db service must not expose host ports');

  const webSection = compose.split(/\n  web:/)[1]?.split(/\n  caddy:/)[0] ?? '';
  assert.equal(/\n\s+ports:/.test(webSection), false, 'web service must not expose host ports');
});

test('.dockerignore, Caddyfile, and backup/restore scripts satisfy deployment guardrails', () => {
  const dockerignore = readFileSync(resolve(ROOT, '.dockerignore'), 'utf8');
  const ignoreLines = dockerignore.split(/\r?\n/);
  for (const entry of ['.env', '.env.*', '.git', 'node_modules', 'backups', '**/*.db', 'prisma/*.db*']) {
    assert.ok(ignoreLines.includes(entry), `Expected .dockerignore to exclude ${entry}`);
  }

  const caddyfile = readFileSync(resolve(ROOT, 'Caddyfile'), 'utf8');
  const maxSizeMatch = caddyfile.match(/max_size\s+(\d+)MB/i);
  assert.ok(maxSizeMatch, 'Caddyfile must configure request_body max_size');
  assert.ok(Number(maxSizeMatch[1]) >= 25, 'Caddyfile max_size must accommodate 24MB analyze payloads');

  const backupScript = readFileSync(resolve(ROOT, 'scripts/backup-db.sh'), 'utf8');
  assert.equal(backupScript.includes('\r'), false, 'backup-db.sh must use LF line endings');
  assert.equal(/pg_dump[^\n]*\|\s*gzip/.test(backupScript), false, 'backup-db.sh must not pipe pg_dump into gzip');
  assert.match(backupScript, /\[ ! -s "\$TMP_SQL" \]/);

  const restoreScript = readFileSync(resolve(ROOT, 'scripts/restore-db.sh'), 'utf8');
  assert.equal(restoreScript.includes('\r'), false, 'restore-db.sh must use LF line endings');
  assert.equal(/gunzip[^\n]*\|\s*docker compose/.test(restoreScript), false, 'restore-db.sh must not pipe gunzip into psql');
  assert.match(restoreScript, /psql -1 -v ON_ERROR_STOP=1/);
  assert.match(restoreScript, /BACKUP_DIR_ABS=/);
});

test('sha256HexFallback matches node:crypto across empty, NIST, padding-boundary, UTF-8, and data URL inputs', () => {
  const samples = [
    '',
    'abc',
    'a'.repeat(55),
    'a'.repeat(56),
    'a'.repeat(64),
    'a'.repeat(128),
    '中文穿搭试穿数据-🧥👗-2027',
    'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/',
  ];

  const encoder = new TextEncoder();
  for (const sample of samples) {
    const expected = createHash('sha256').update(sample, 'utf8').digest('hex');
    const actual = sha256HexFallback(encoder.encode(sample));
    assert.equal(actual, expected, `SHA-256 mismatch for input length ${sample.length}`);
  }
});

test('try-on hashing falls back cleanly without crypto.subtle on plain HTTP origins', async () => {
  const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const signatureInput = {
    avatarSource: 'L3_FULL_LOCAL' as const,
    presetAvatarId: null,
    avatarImageDataUrl: dataUrl,
    slots: {
      top: { label: '白色衬衫', imageDataUrl: dataUrl, analysisId: null },
    },
    speedMode: 'fast' as const,
  };

  const nativeCacheKey = await computeCompactDataUrlCacheKey(dataUrl);
  const nativeSignature = await computeTryOnSignature(signatureInput);

  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', {
    value: { subtle: undefined },
    configurable: true,
    writable: true,
  });

  try {
    const fallbackCacheKey = await computeCompactDataUrlCacheKey(dataUrl);
    const fallbackSignature = await computeTryOnSignature(signatureInput);
    assert.match(fallbackCacheKey, /^[0-9a-f]{64}$/);
    assert.match(fallbackSignature, /^[0-9a-f]{64}$/);
    assert.equal(fallbackCacheKey, nativeCacheKey);
    assert.equal(fallbackSignature, nativeSignature);
  } finally {
    if (originalDescriptor) {
      Object.defineProperty(globalThis, 'crypto', originalDescriptor);
    }
  }
});
