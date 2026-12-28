import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { analyzeGarmentForUser, listUserGarmentAnalyses } from '../src/lib/analyze.ts';
import { registerAccount } from '../src/lib/auth.ts';
import { evaluateGarmentFit } from '../src/lib/fit-engine.ts';
import {
  ProfileValidationError,
  getMemorySnapshot,
  normalizeStyleMemory,
  updatePrivacySettings,
  upsertBodyProfileAndPrivacy,
} from '../src/lib/profile.ts';
import {
  type ParsedGarmentSpecs,
  VLM_SPECS_PARSER_VERSION,
  sanitizeParsedGarmentSpecs,
} from '../src/lib/providers/vlm-analyzer.ts';
import {
  computeWeightedScoreBreakdown,
  recomputeScoreBreakdownWithRanking,
  resolveEffectiveWeights,
} from '../src/lib/scoring.ts';
import { createIsolatedTestDatabase } from './helpers/test-db.mts';

let db: PrismaClient;
let cleanupDb: (() => Promise<void>) | null = null;
const globalPrismaSlot = globalThis as unknown as { fitcheckPrismaOverride?: PrismaClient };

const BASE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

function pngDataUrl(salt: string): string {
  const bytes = Buffer.concat([BASE_PNG, Buffer.from(salt, 'utf8')]);
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

function makeSpecsWithDimensionScores(
  overrides: Partial<ParsedGarmentSpecs> = {},
): ParsedGarmentSpecs {
  return {
    schemaVersion: 1,
    garmentName: '米杏色羊毛混纺大衣',
    category: 'outerwear',
    subCategory: '大衣',
    primaryColor: '米杏色',
    secondaryColors: [],
    silhouette: 'regular',
    lengthClass: 'mid_long',
    neckline: '翻驳领',
    sleeveStyle: '正肩长袖',
    waistline: 'natural',
    fabricComposition: [{ material: '羊毛', percentage: 70 }],
    fabricFeelSummary: '挺括有垂感，保暖度不错',
    craftHighlights: ['正肩利落'],
    riskHintsFromVisual: ['需干洗'],
    hasSizeChartImage: false,
    sizeChartSource: 'inferred_no_chart',
    sizeChartUnit: 'cm',
    sizeChart: [],
    dimensionScores: {
      fabric: { score: 92, pros: ['羊毛含量高，手感顺滑'], cons: ['需要干洗打理'] },
      warmth: { score: 88, pros: ['冬季锁温表现优秀'], cons: [] },
      fit: { score: 74, pros: ['正肩利落'], cons: ['未上传尺码表'] },
      appearance: { score: 80, pros: ['米杏色百搭'], cons: [] },
      value: { score: 50, pros: [], cons: ['单价偏高'] },
    },
    analyzerMeta: {
      provider: 'mock',
      model: 'fitcheck-mock-vlm-v2',
      parserVersion: VLM_SPECS_PARSER_VERSION,
      analyzedAt: '2026-12-28T00:00:00.000Z',
    },
    ...overrides,
  };
}

let prevVlmProvider: string | undefined;

before(async () => {
  prevVlmProvider = process.env.VLM_PROVIDER;
  process.env.VLM_PROVIDER = 'mock';
  const isolated = await createIsolatedTestDatabase('personalized-scoring-');
  db = isolated.db;
  cleanupDb = isolated.cleanup;
  globalPrismaSlot.fitcheckPrismaOverride = db;
});

after(async () => {
  if (prevVlmProvider === undefined) {
    delete process.env.VLM_PROVIDER;
  } else {
    process.env.VLM_PROVIDER = prevVlmProvider;
  }
  delete globalPrismaSlot.fitcheckPrismaOverride;
  if (cleanupDb) {
    await cleanupDb();
  }
});

test('priority ranking maps strictly to 35/25/20/12/8 and normalizes cleanly when price is omitted', () => {
  const ranking = ['fabric', 'warmth', 'fit', 'appearance', 'value'] as const;
  const fullWeights = resolveEffectiveWeights(ranking, { omitPrice: false });
  assert.deepEqual(fullWeights, {
    fabric: 35,
    warmth: 25,
    fit: 20,
    appearance: 12,
    value: 8,
  });

  const omittedWeights = resolveEffectiveWeights(ranking, { omitPrice: true });
  assert.equal(omittedWeights.value, 0);
  const sum =
    omittedWeights.fabric +
    omittedWeights.warmth +
    omittedWeights.fit +
    omittedWeights.appearance +
    omittedWeights.value;
  assert.equal(sum, 100);
  assert.ok(omittedWeights.fabric > omittedWeights.warmth);
  assert.ok(omittedWeights.warmth > omittedWeights.fit);
  assert.ok(omittedWeights.fit > omittedWeights.appearance);
});

test('same dimension scores produce exact different totals under different rankings', () => {
  const specs = makeSpecsWithDimensionScores();

  const fabricFirst = evaluateGarmentFit(
    specs,
    {
      heightCm: 168,
      weightKg: 54,
      styleMemory: {
        liked: [],
        avoid: [],
        priorityRanking: ['fabric', 'warmth', 'appearance', 'fit', 'value'],
      },
    },
    [],
    { priceCny: 999 },
  );

  const valueFirst = evaluateGarmentFit(
    specs,
    {
      heightCm: 168,
      weightKg: 54,
      styleMemory: {
        liked: [],
        avoid: [],
        priorityRanking: ['value', 'fit', 'appearance', 'warmth', 'fabric'],
      },
    },
    [],
    { priceCny: 999 },
  );

  // fabricFirst: 92*0.35 + 88*0.25 + 80*0.20 + 74*0.12 + 50*0.08 = 32.2 + 22 + 16 + 8.88 + 4 = 83.08 -> 83
  assert.equal(fabricFirst.wardrobeScore, 83);
  assert.equal(fabricFirst.fitReport.scoreBreakdown?.totalScore, 83);
  assert.equal(fabricFirst.fitReport.scoreBreakdown?.decisionLabel, '建议斟酌');

  // valueFirst: 50*0.35 + 74*0.25 + 80*0.20 + 88*0.12 + 92*0.08 = 17.5 + 18.5 + 16 + 10.56 + 7.36 = 69.92 -> 70
  assert.equal(valueFirst.wardrobeScore, 70);
  assert.equal(valueFirst.fitReport.scoreBreakdown?.totalScore, 70);

  // Zero-LLM recompute matches backend evaluation exactly.
  const recomputed = recomputeScoreBreakdownWithRanking(
    fabricFirst.fitReport.scoreBreakdown!,
    ['value', 'fit', 'appearance', 'warmth', 'fabric'],
  );
  assert.equal(recomputed.totalScore, 70);
});

test('out-of-range model scores are safely clamped to [0, 100]', () => {
  const breakdown = computeWeightedScoreBreakdown(
    {
      fabric: { score: 150, pros: ['超级亲肤'], cons: [] },
      warmth: { score: -20, pros: [], cons: ['完全不保暖'] },
      fit: { score: Number.NaN, pros: [], cons: [] },
      appearance: { score: 80, pros: [], cons: [] },
      value: { score: 70, pros: [], cons: [] },
    },
    ['fabric', 'warmth', 'fit', 'appearance', 'value'],
  );

  const byKey = new Map(breakdown.items.map(i => [i.key, i]));
  assert.equal(byKey.get('fabric')?.score, 100);
  assert.equal(byKey.get('warmth')?.score, 0);
  assert.equal(byKey.get('fit')?.score, 60);
  assert.ok(Number.isFinite(breakdown.totalScore));
});

test('normalizeStyleMemory rejects duplicate, short, or unknown priorityRanking values', () => {
  assert.throws(
    () => normalizeStyleMemory({ liked: [], avoid: [], priorityRanking: ['fabric', 'fabric', 'fit', 'warmth', 'value'] }),
    ProfileValidationError,
  );
  assert.throws(
    () => normalizeStyleMemory({ liked: [], avoid: [], priorityRanking: ['fabric', 'fit'] }),
    ProfileValidationError,
  );
  assert.throws(
    () => normalizeStyleMemory({ liked: [], avoid: [], priorityRanking: ['fabric', 'fit', 'warmth', 'value', 'unknown'] }),
    ProfileValidationError,
  );

  const valid = normalizeStyleMemory({
    liked: ['高腰直筒'],
    avoid: ['易起球'],
    priorityRanking: ['warmth', 'fabric', 'fit', 'appearance', 'value'],
  });
  assert.deepEqual(valid.priorityRanking, ['warmth', 'fabric', 'fit', 'appearance', 'value']);
});

test('profile persistence isolates priorityRanking and priceCny per user and handles omitted price', async () => {
  const regA = await registerAccount(
    { username: 'score_user_a', email: 'score_a@example.com', password: 'password123A' },
    db,
  );
  const regB = await registerAccount(
    { username: 'score_user_b', email: 'score_b@example.com', password: 'password123B' },
    db,
  );

  await upsertBodyProfileAndPrivacy(
    regA.user.id,
    {
      heightCm: 165,
      weightKg: 52,
      styleMemory: {
        liked: [],
        avoid: [],
        priorityRanking: ['value', 'fabric', 'fit', 'warmth', 'appearance'],
      },
    },
    db,
  );

  await upsertBodyProfileAndPrivacy(
    regB.user.id,
    {
      heightCm: 175,
      weightKg: 65,
      styleMemory: {
        liked: [],
        avoid: [],
        priorityRanking: ['appearance', 'fit', 'warmth', 'fabric', 'value'],
      },
    },
    db,
  );

  const snapA = await getMemorySnapshot(regA.user.id, db);
  const snapB = await getMemorySnapshot(regB.user.id, db);
  assert.deepEqual(snapA.bodyProfile?.styleMemory.priorityRanking, [
    'value',
    'fabric',
    'fit',
    'warmth',
    'appearance',
  ]);
  assert.deepEqual(snapB.bodyProfile?.styleMemory.priorityRanking, [
    'appearance',
    'fit',
    'warmth',
    'fabric',
    'value',
  ]);

  const img = pngDataUrl('shared-garment-score-test');
  const analysisA = await analyzeGarmentForUser(
    regA.user.id,
    { garmentImageDataUrl: img, priceCny: 299 },
    { db },
  );
  const analysisB = await analyzeGarmentForUser(
    regB.user.id,
    { garmentImageDataUrl: img },
    { db },
  );

  assert.equal(analysisA.analysis.priceCny, 299);
  assert.equal(analysisA.analysis.fitReport.scoreBreakdown?.priceOmitted, false);
  assert.equal(analysisA.analysis.fitReport.scoreBreakdown?.isPersonalizedRanking, true);

  assert.equal(analysisB.analysis.priceCny, null);
  assert.equal(analysisB.analysis.fitReport.scoreBreakdown?.priceOmitted, true);
  assert.equal(
    analysisB.analysis.fitReport.scoreBreakdown?.items.find(i => i.key === 'value')?.weightPct,
    0,
  );

  // Regression: listUserGarmentAnalyses preserves priceCny when recomputing fitReport.
  const listA = await listUserGarmentAnalyses(regA.user.id, 10, db);
  assert.equal(listA[0]?.priceCny, 299);
  assert.equal(listA[0]?.fitReport.scoreBreakdown?.priceOmitted, false);

  // Regression: updatePrivacySettings (preset lock & reset) preserves priorityRanking.
  await updatePrivacySettings(
    regA.user.id,
    { privacyMode: 'L1_PRESET', presetAvatarId: 'female-standard-m' },
    db,
  );
  const afterLock = await getMemorySnapshot(regA.user.id, db);
  assert.deepEqual(afterLock.bodyProfile?.styleMemory.priorityRanking, [
    'value',
    'fabric',
    'fit',
    'warmth',
    'appearance',
  ]);
  await updatePrivacySettings(
    regA.user.id,
    { privacyMode: 'L1_PRESET', presetAvatarId: null },
    db,
  );
  const afterReset = await getMemorySnapshot(regA.user.id, db);
  assert.deepEqual(afterReset.bodyProfile?.styleMemory.priorityRanking, [
    'value',
    'fabric',
    'fit',
    'warmth',
    'appearance',
  ]);

  // Regression: explicit null price clears consistently on cache hit.
  const clearedA = await analyzeGarmentForUser(
    regA.user.id,
    { garmentImageDataUrl: img, priceCny: null },
    { db },
  );
  assert.equal(clearedA.cacheHit, true);
  assert.equal(clearedA.analysis.priceCny, null);
  assert.equal(clearedA.analysis.fitReport.scoreBreakdown?.priceOmitted, true);

  // Regression: sanitizeParsedGarmentSpecs does not coerce null/""/boolean scores to 0 or 1.
  const sanitized = sanitizeParsedGarmentSpecs(
    {
      garmentName: '测试风衣',
      category: 'outerwear',
      dimensionScores: {
        fabric: { score: null, pros: [], cons: [] },
        warmth: { score: '', pros: [], cons: [] },
        fit: { score: true, pros: [], cons: [] },
        appearance: { score: '88', pros: ['显白'], cons: [] },
      },
    },
    {
      hasSizeChartImage: false,
      provider: 'mock',
      model: 'fitcheck-mock-vlm-v2',
    },
  );
  assert.equal(sanitized.dimensionScores?.fabric, undefined);
  assert.equal(sanitized.dimensionScores?.warmth, undefined);
  assert.equal(sanitized.dimensionScores?.fit, undefined);
  assert.equal(sanitized.dimensionScores?.appearance?.score, 88);
});
