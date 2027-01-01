import assert from 'node:assert/strict';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import type { PrismaClient } from '@prisma/client';
import { POST as postAnalyzeRoute } from '../src/app/api/analyze/route.ts';
import { POST as postTryOnRoute } from '../src/app/api/tryon/route.ts';
import { SESSION_COOKIE_NAME, registerAccount } from '../src/lib/auth.ts';
import { TryOnProviderError } from '../src/lib/providers/tryon-provider.ts';
import { getUserDailyFreeTryOnUsage } from '../src/lib/quota.ts';
import { runTryOnForUser } from '../src/lib/tryon.ts';
import { createIsolatedTestDatabase } from '../tests/helpers/test-db.mts';

const BASE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

function pngDataUrl(salt: string): string {
  const bytes = Buffer.concat([BASE_PNG, Buffer.from(salt, 'utf8')]);
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

function makePostRequest(url: string, body: unknown, cookie: string): Request {
  return new Request(url, {
    method: 'POST',
    headers: {
      Origin: 'http://localhost:3000',
      'Content-Type': 'application/json',
      Cookie: cookie,
    },
    body: JSON.stringify(body),
  });
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

interface RoundMetrics {
  label: string;
  requests: number;
  concurrency: number;
  durationMs: number;
  qps: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  statusCounts: Record<number, number>;
  fiveXxRate: number;
  cacheHits: number;
}

async function runAnalyzeRound(
  label: string,
  cookie: string,
  totalRequests: number,
  concurrency: number,
): Promise<RoundMetrics> {
  const duplicateImage = pngDataUrl(`dup-cache-${label}`);
  const latencies: number[] = [];
  const statusCounts: Record<number, number> = {};
  let cacheHits = 0;
  let nextIdx = 0;

  const startedAt = performance.now();

  async function worker() {
    while (true) {
      const idx = nextIdx;
      nextIdx += 1;
      if (idx >= totalRequests) break;

      const isDuplicate = idx % 2 === 1;
      const image = isDuplicate ? duplicateImage : pngDataUrl(`uniq-${label}-${idx}`);

      const t0 = performance.now();
      const res = await postAnalyzeRoute(
        makePostRequest(
          'http://localhost:3000/api/analyze',
          { garmentImageDataUrl: image },
          cookie,
        ),
      );
      const elapsed = performance.now() - t0;
      latencies.push(elapsed);
      statusCounts[res.status] = (statusCounts[res.status] ?? 0) + 1;

      if (res.status === 200) {
        const json = (await res.json()) as { cacheHit?: boolean };
        if (json.cacheHit) cacheHits += 1;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const durationMs = performance.now() - startedAt;
  latencies.sort((a, b) => a - b);

  const fiveXx = Object.entries(statusCounts)
    .filter(([status]) => Number(status) >= 500)
    .reduce((sum, [, count]) => sum + count, 0);

  return {
    label,
    requests: totalRequests,
    concurrency,
    durationMs: Number(durationMs.toFixed(2)),
    qps: Number(((totalRequests / durationMs) * 1000).toFixed(2)),
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
    statusCounts,
    fiveXxRate: Number(((fiveXx / totalRequests) * 100).toFixed(2)),
    cacheHits,
  };
}

async function main() {
  process.env.VLM_PROVIDER = 'mock';
  process.env.TRYON_PROVIDER = 'mock';
  delete process.env.DAILY_FREE_TRYON_LIMIT;
  delete process.env.DAILY_LIVE_TRYON_CAP;

  const globalPrismaSlot = globalThis as unknown as { fitcheckPrismaOverride?: PrismaClient };
  const created = await createIsolatedTestDatabase('fitcheck-loadtest-');
  const db = created.db;
  globalPrismaSlot.fitcheckPrismaOverride = db;

  let failed = false;

  try {
    console.log('=== FitCheck AI Smoke Load Test ===');
    console.log(`OS: ${os.type()} ${os.release()} (${os.arch()})`);
    console.log(`Node: ${process.version}`);
    console.log(`Mode: VLM_PROVIDER=mock, TRYON_PROVIDER=mock, Isolated PostgreSQL Schema`);
    console.log('');

    const { user: analyzeUser, sessionToken: analyzeToken } = await registerAccount(
      { username: 'load_analyze', email: 'load_analyze@example.com', password: 'Password123!' },
      db,
    );
    const analyzeCookie = `${SESSION_COOKIE_NAME}=${analyzeToken}`;

    // Scenario A: POST /api/analyze Route Handler
    const baseline = await runAnalyzeRound('baseline', analyzeCookie, 1, 1);
    const round10c = await runAnalyzeRound('10c', analyzeCookie, 40, 10);
    const round20c = await runAnalyzeRound('20c', analyzeCookie, 40, 20);

    console.log('--- Scenario A: POST /api/analyze ---');
    for (const r of [baseline, round10c, round20c]) {
      console.log(
        `[${r.label}] req=${r.requests} c=${r.concurrency} duration=${r.durationMs}ms QPS=${r.qps} p50=${r.p50Ms}ms p95=${r.p95Ms}ms p99=${r.p99Ms}ms 5xx=${r.fiveXxRate}% cacheHits=${r.cacheHits} statuses=${JSON.stringify(r.statusCounts)}`,
      );
      if (r.p95Ms >= 1500) {
        console.error(`FAIL: ${r.label} p95 (${r.p95Ms}ms) >= 1500ms`);
        failed = true;
      }
      if (r.fiveXxRate >= 1) {
        console.error(`FAIL: ${r.label} 5xx rate (${r.fiveXxRate}%) >= 1%`);
        failed = true;
      }
    }
    console.log('');

    // Scenario B1: POST /api/tryon Route Handler (per-user inflight lock verification)
    const { user: routeTryonUser, sessionToken: routeTryonToken } = await registerAccount(
      { username: 'load_tryon_rt', email: 'load_tryon_rt@example.com', password: 'Password123!' },
      db,
    );
    const routeTryonCookie = `${SESSION_COOKIE_NAME}=${routeTryonToken}`;
    const routeTryonStart = performance.now();
    const routeTryonResponses = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        postTryOnRoute(
          makePostRequest(
            'http://localhost:3000/api/tryon',
            {
              avatarSource: 'L1_PRESET',
              presetAvatarId: 'female-standard-m',
              slots: { top: { label: `路由压测${i}`, imageDataUrl: pngDataUrl(`rt-${i}`) } },
            },
            routeTryonCookie,
          ),
        ),
      ),
    );
    const routeTryonDurationMs = Number((performance.now() - routeTryonStart).toFixed(2));
    const routeTryonCounts: Record<number, number> = {};
    const routeTryonErrors: Record<string, number> = {};
    for (const res of routeTryonResponses) {
      routeTryonCounts[res.status] = (routeTryonCounts[res.status] ?? 0) + 1;
      if (res.status === 429) {
        const body = (await res.json()) as { error?: string };
        const code = body.error ?? 'UNKNOWN';
        routeTryonErrors[code] = (routeTryonErrors[code] ?? 0) + 1;
      }
    }
    const routeTryonUsage = await getUserDailyFreeTryOnUsage(
      routeTryonUser.id,
      db,
      Date.now(),
      routeTryonUser.email,
    );
    console.log('--- Scenario B1: POST /api/tryon Route Handler (20c, single user, inflight lock) ---');
    console.log(
      `duration=${routeTryonDurationMs}ms statuses=${JSON.stringify(routeTryonCounts)} errors429=${JSON.stringify(routeTryonErrors)} used=${routeTryonUsage.used} remaining=${routeTryonUsage.remaining}`,
    );
    assert.equal(routeTryonCounts[500] ?? 0, 0, 'Route handler must return 0 x 5xx');
    assert.equal(routeTryonCounts[200] ?? 0, 1, 'Route handler inflight lock must allow exactly 1 x 200');
    assert.equal(
      routeTryonErrors.GENERATION_IN_FLIGHT ?? 0,
      19,
      'Route handler inflight lock must reject 19 x 429 GENERATION_IN_FLIGHT',
    );
    assert.equal(routeTryonUsage.used, 1, 'Route handler must consume exactly 1 credit');
    assert.equal(routeTryonUsage.remaining, 2, 'Route handler must leave 2 credits remaining');
    console.log('');

    // Scenario B2: runTryOnForUser atomic quota stress (20c, single user, 3 free credits)
    const { user: tryonUser } = await registerAccount(
      { username: 'load_tryon_db', email: 'load_tryon_db@example.com', password: 'Password123!' },
      db,
    );
    const tryonStart = performance.now();
    const tryonResults = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        runTryOnForUser(
          tryonUser.id,
          {
            avatarSource: 'L1_PRESET',
            presetAvatarId: 'female-standard-m',
            slots: { top: { label: `额度压测${i}`, imageDataUrl: pngDataUrl(`db-${i}`) } },
          },
          { db },
        ),
      ),
    );
    const tryonDurationMs = Number((performance.now() - tryonStart).toFixed(2));
    const okCount = tryonResults.filter((r) => r.status === 'fulfilled').length;
    const err402Count = tryonResults.filter(
      (r) =>
        r.status === 'rejected' &&
        r.reason instanceof TryOnProviderError &&
        r.reason.statusCode === 402 &&
        r.reason.code === 'DAILY_FREE_TRYON_CREDITS_EXHAUSTED',
    ).length;
    const otherErrCount = tryonResults.length - okCount - err402Count;
    const tryonUsage = await getUserDailyFreeTryOnUsage(
      tryonUser.id,
      db,
      Date.now(),
      tryonUser.email,
    );

    console.log('--- Scenario B2: runTryOnForUser Atomic Quota (20c, single user, 3 credits) ---');
    console.log(
      `duration=${tryonDurationMs}ms 200=${okCount} 402=${err402Count} other=${otherErrCount} used=${tryonUsage.used} remaining=${tryonUsage.remaining}`,
    );

    if (okCount !== 3 || err402Count !== 17 || otherErrCount !== 0 || tryonUsage.used !== 3 || tryonUsage.remaining !== 0) {
      console.error('FAIL: Try-on quota atomicity assertion failed');
      failed = true;
    }

    // Keep unused variable referenced cleanly
    assert.ok(analyzeUser.id);
  } finally {
    delete globalPrismaSlot.fitcheckPrismaOverride;
    await created.cleanup();
  }

  if (failed) {
    process.exitCode = 1;
  } else {
    console.log('');
    console.log('RESULT: PASS (all smoke load-test thresholds satisfied)');
  }
}

main().catch((err) => {
  console.error('Load test crashed:', err);
  process.exit(1);
});
