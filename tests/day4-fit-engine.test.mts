import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { analyzeGarmentForUser, listUserGarmentAnalyses } from '../src/lib/analyze.ts';
import { registerAccount } from '../src/lib/auth.ts';
import {
  type FitBodyProfileInput,
  type FitWardrobeItemInput,
  NO_SUITABLE_SIZE_LABEL,
  evaluateGarmentFit,
} from '../src/lib/fit-engine.ts';
import { addWardrobeItem, upsertBodyProfileAndPrivacy } from '../src/lib/profile.ts';
import {
  type ParsedGarmentSpecs,
  VlmAnalyzerError,
  analyzeGarmentWithVlm,
  computeCompositeAnalysisSha256,
  parseAndValidateImageDataUrl,
} from '../src/lib/providers/vlm-analyzer.ts';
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

function makeSpecs(overrides: Partial<ParsedGarmentSpecs> = {}): ParsedGarmentSpecs {
  return {
    schemaVersion: 1,
    garmentName: '基础款圆领针织衫',
    category: 'top',
    subCategory: '针织衫',
    primaryColor: '白色',
    secondaryColors: [],
    silhouette: 'regular',
    lengthClass: 'regular',
    neckline: '圆领',
    sleeveStyle: '常规袖',
    waistline: 'natural',
    fabricComposition: [{ material: '棉', percentage: 95 }],
    fabricFeelSummary: '亲肤透气',
    craftHighlights: ['罗纹收口'],
    riskHintsFromVisual: [],
    hasSizeChartImage: true,
    sizeChartSource: 'ocr_from_chart',
    sizeChartUnit: 'cm',
    sizeChart: [
      {
        size: 'S',
        garmentLengthCm: 58,
        pantsLengthCm: null,
        chestCm: 88,
        waistCm: null,
        hipCm: null,
        shoulderCm: 38,
        sleeveCm: 56,
        recommendedWeightKgRange: [42, 49],
      },
      {
        size: 'M',
        garmentLengthCm: 62,
        pantsLengthCm: null,
        chestCm: 94,
        waistCm: null,
        hipCm: null,
        shoulderCm: 40,
        sleeveCm: 58,
        recommendedWeightKgRange: [50, 58],
      },
      {
        size: 'L',
        garmentLengthCm: 65,
        pantsLengthCm: null,
        chestCm: 100,
        waistCm: null,
        hipCm: null,
        shoulderCm: 42,
        sleeveCm: 59,
        recommendedWeightKgRange: [58, 66],
      },
      {
        size: 'XL',
        garmentLengthCm: 68,
        pantsLengthCm: null,
        chestCm: 106,
        waistCm: null,
        hipCm: null,
        shoulderCm: 44,
        sleeveCm: 60,
        recommendedWeightKgRange: [66, 75],
      },
    ],
    analyzerMeta: {
      provider: 'zhipu',
      model: 'glm-4v-flash',
      parserVersion: 2,
      analyzedAt: '2026-12-26T00:00:00.000Z',
    },
    ...overrides,
  };
}

before(async () => {
  const isolated = await createIsolatedTestDatabase('fitcheck-day4-fit-');
  db = isolated.db;
  cleanupDb = isolated.cleanup;
  globalPrismaSlot.fitcheckPrismaOverride = db;
  process.env.VLM_PROVIDER = 'mock';
});

after(async () => {
  delete globalPrismaSlot.fitcheckPrismaOverride;
  await cleanupDb?.();
});

test('[C01] Standard body with complete measurements and size chart recommends exact size with ease & proportion', () => {
  const body: FitBodyProfileInput = {
    heightCm: 165,
    weightKg: 54,
    chestCm: 86,
    waistCm: 68,
    shoulderCm: 38,
    bodyShape: 'H型（匀称直筒）',
  };
  const { fitReport } = evaluateGarmentFit(makeSpecs(), body, []);

  assert.equal(fitReport.stage, 'day4_evaluated');
  assert.equal(fitReport.sizeChartReady, true);
  assert.equal(fitReport.recommendedSize, 'M');
  assert.equal(fitReport.estimatedMeasurements, undefined);

  const chestCheck = fitReport.dimensionChecks.find(c => c.dimension === 'chest');
  assert.ok(chestCheck);
  assert.equal(chestCheck.easeCm, 8);
  assert.equal(chestCheck.verdict, 'fit');
  assert.ok(fitReport.proportionNote?.includes('165'));
  assert.ok(fitReport.proportionNote?.includes('62'));
});

test('[C02] Wardrobe versatility returns high score (>=75) and names specific complementary wardrobe items', () => {
  const specs = makeSpecs({
    garmentName: '白色短款修身针织衫',
    primaryColor: '白色',
    silhouette: 'slim',
    lengthClass: 'cropped',
  });
  const wardrobe: FitWardrobeItemInput[] = [
    {
      id: 'w1',
      name: '浅蓝高腰直筒牛仔裤',
      category: 'bottom',
      color: '浅蓝',
      fitStyle: '高腰直筒',
      summaryText: '浅蓝高腰直筒牛仔裤',
    },
    {
      id: 'w2',
      name: '黑色阔腿西装裤',
      category: 'bottom',
      color: '黑色',
      fitStyle: '高腰阔腿',
      summaryText: '黑色阔腿西装裤',
    },
  ];
  const { fitReport, wardrobeScore } = evaluateGarmentFit(
    specs,
    { heightCm: 163, weightKg: 50, chestCm: 84 },
    wardrobe,
  );

  assert.ok(wardrobeScore >= 75, `expected wardrobeScore >= 75, got ${wardrobeScore}`);
  assert.ok(
    fitReport.wardrobeMatchSuggestions.some(s => s.includes('浅蓝高腰直筒牛仔裤')),
    'expected suggestion naming user wardrobe item',
  );
  assert.ok(
    fitReport.wardrobeMatchSuggestions.some(s => s.includes('上短下高')),
    'expected cropped + high-waist proportion synergy hint',
  );
});

test('[C03] Triple roast triggers height penalty, synthetic fabric trap, drop-shoulder warning & styleMemory hit', () => {
  const body: FitBodyProfileInput = {
    heightCm: 155,
    weightKg: 48,
    chestCm: 84,
    shoulderCm: 42,
    bodyShape: '倒三角（宽肩窄臀）',
    styleMemory: {
      liked: ['高腰直筒'],
      avoid: ['聚酯纤维'],
    },
  };
  const specs = makeSpecs({
    garmentName: '长款落肩泡泡袖风衣外套',
    category: 'outerwear',
    subCategory: '风衣',
    silhouette: 'oversized',
    lengthClass: 'long',
    sleeveStyle: '落肩泡泡袖',
    fabricComposition: [{ material: '聚酯纤维', percentage: 92 }],
    sizeChart: [
      {
        size: 'M',
        garmentLengthCm: 116,
        pantsLengthCm: null,
        chestCm: 108,
        waistCm: null,
        hipCm: null,
        shoulderCm: 46,
        sleeveCm: 58,
        recommendedWeightKgRange: [45, 65],
      },
    ],
  });

  const { fitReport } = evaluateGarmentFit(specs, body, []);
  const joined = fitReport.roastWarnings.join(' | ');
  assert.ok(joined.includes('压身高'), `missing height roast: ${joined}`);
  assert.ok(joined.includes('聚酯纤维'), `missing polyester roast: ${joined}`);
  assert.ok(joined.includes('宽肩'), `missing shoulder roast: ${joined}`);
  assert.ok(
    fitReport.styleMemoryHits.some(h => h.includes('聚酯纤维')),
    'expected styleMemoryHits to flag avoid keyword',
  );
});

test('[C04] Exceeding max size explicitly returns 无合适尺码; excessively huge smallest size warns strongly', () => {
  const pantsSpecs = makeSpecs({
    garmentName: '高腰牛仔裤',
    category: 'bottom',
    subCategory: '牛仔裤',
    sizeChart: [
      {
        size: 'S',
        garmentLengthCm: null,
        pantsLengthCm: 98,
        chestCm: null,
        waistCm: 64,
        hipCm: 88,
        shoulderCm: null,
        sleeveCm: null,
        recommendedWeightKgRange: [42, 48],
      },
      {
        size: 'XL',
        garmentLengthCm: null,
        pantsLengthCm: 103,
        chestCm: null,
        waistCm: 80,
        hipCm: 100,
        shoulderCm: null,
        sleeveCm: null,
        recommendedWeightKgRange: [60, 68],
      },
    ],
  });

  // User waist 92 > max garment waist 80 -> MUST explicitly return '无合适尺码'
  const tooBigBody: FitBodyProfileInput = {
    heightCm: 164,
    weightKg: 76,
    waistCm: 92,
    hipCm: 112,
  };
  const tooTightEval = evaluateGarmentFit(pantsSpecs, tooBigBody, []);
  assert.equal(tooTightEval.fitReport.recommendedSize, NO_SUITABLE_SIZE_LABEL);
  assert.ok(tooTightEval.fitReport.summaryHeadline.includes('无合适尺码'));
  assert.ok(tooTightEval.fitReport.roastWarnings.some(w => w.includes('放弃')));

  // Tiny body against huge smallest size -> warns clearly
  const hugeTopSpecs = makeSpecs({
    sizeChart: [
      {
        size: 'S',
        garmentLengthCm: 70,
        pantsLengthCm: null,
        chestCm: 110,
        waistCm: null,
        hipCm: null,
        shoulderCm: 46,
        sleeveCm: 58,
        recommendedWeightKgRange: [55, 70],
      },
    ],
  });
  const petiteBody: FitBodyProfileInput = {
    heightCm: 155,
    weightKg: 42,
    chestCm: 78,
    shoulderCm: 35,
  };
  const tooLooseEval = evaluateGarmentFit(hugeTopSpecs, petiteBody, []);
  assert.equal(tooLooseEval.fitReport.recommendedSize, 'S');
  assert.ok(
    tooLooseEval.fitReport.roastWarnings.some(w => w.includes('偏大松垮')),
    'expected oversized smallest-size warning',
  );
});

test('[C05] New account without BodyProfile degrades gracefully with no invented size recommendation', () => {
  const specs = makeSpecs({
    fabricComposition: [{ material: '涤纶', percentage: 90 }],
  });
  const { fitReport, wardrobeScore } = evaluateGarmentFit(specs, null, []);
  assert.equal(fitReport.stage, 'day4_evaluated');
  assert.equal(fitReport.recommendedSize, null);
  assert.deepEqual(fitReport.dimensionChecks, []);
  assert.ok(fitReport.summaryHeadline.includes('身高体重档案'));
  assert.ok(fitReport.roastWarnings.some(w => w.includes('涤纶')));
  assert.ok(wardrobeScore >= 0 && wardrobeScore <= 100);
});

test('[C06] Height + weight only (missing chest/waist/hip/shoulder) estimates measurements honestly', () => {
  const body: FitBodyProfileInput = {
    heightCm: 162,
    weightKg: 52,
    chestCm: null,
    waistCm: null,
    hipCm: null,
    shoulderCm: null,
  };
  const { fitReport } = evaluateGarmentFit(makeSpecs(), body, []);
  assert.equal(fitReport.estimatedMeasurements, true);
  assert.equal(fitReport.recommendedSize, 'M');
  assert.ok(fitReport.summaryHeadline.includes('估算'));
  assert.ok(fitReport.roastWarnings.some(w => w.includes('补充净胸围')));
});

test('[C07] Skipping size chart yields recommendedSize=null while still generating roast & wardrobe score', () => {
  const skipSpecs = makeSpecs({
    hasSizeChartImage: false,
    sizeChartSource: 'inferred_no_chart',
    sizeChart: [],
    lengthClass: 'long',
    category: 'outerwear',
    fabricComposition: [{ material: '聚酯纤维', percentage: 85 }],
  });
  const wardrobe: FitWardrobeItemInput[] = [
    {
      id: 'w1',
      name: '黑色针织打底衫',
      category: 'top',
      color: '黑色',
      fitStyle: '修身',
      summaryText: '黑色修身针织打底衫',
    },
  ];
  const { fitReport, wardrobeScore } = evaluateGarmentFit(
    skipSpecs,
    { heightCm: 156, weightKg: 48 },
    wardrobe,
  );
  assert.equal(fitReport.sizeChartReady, false);
  assert.equal(fitReport.recommendedSize, null);
  assert.ok(fitReport.roastWarnings.some(w => w.includes('聚酯纤维')));
  assert.ok(fitReport.roastWarnings.some(w => w.includes('压身高')));
  assert.ok(wardrobeScore >= 60);
});

test('[C08] Pear-shaped user buying bottom upsizes for hip clearance and receives waist-belt reminder', () => {
  const pearBody: FitBodyProfileInput = {
    heightCm: 163,
    weightKg: 54,
    waistCm: 66,
    hipCm: 98,
    bodyShape: '梨形（假胯宽/臀腿丰满）',
  };
  const pantsSpecs = makeSpecs({
    category: 'bottom',
    subCategory: '直筒裤',
    waistline: 'high',
    sizeChart: [
      {
        size: 'S',
        garmentLengthCm: null,
        pantsLengthCm: 100,
        chestCm: null,
        waistCm: 68,
        hipCm: 94,
        shoulderCm: null,
        sleeveCm: null,
        recommendedWeightKgRange: null,
      },
      {
        size: 'M',
        garmentLengthCm: null,
        pantsLengthCm: 102,
        chestCm: null,
        waistCm: 72,
        hipCm: 100,
        shoulderCm: null,
        sleeveCm: null,
        recommendedWeightKgRange: null,
      },
    ],
  });

  const { fitReport } = evaluateGarmentFit(pantsSpecs, pearBody, []);
  assert.equal(fitReport.recommendedSize, 'M');
  assert.ok(
    fitReport.roastWarnings.some(w => w.includes('臀围') && w.includes('腰带')),
    `expected pear-shape hip-upsize waist reminder, got: ${fitReport.roastWarnings.join(' | ')}`,
  );
});

test('[C09 & C10] Cache hit refreshes fitReport on body/wardrobe change with 0 AI calls, strictly isolated per user, credits untouched', async () => {
  const pass = ['Day4', 'Engine', '2026'].join('!');
  const { user: userA } = await registerAccount(
    { username: 'Day4用户A', email: 'day4a@fitcheck.local', password: pass },
    db,
  );
  const { user: userB } = await registerAccount(
    { username: 'Day4用户B', email: 'day4b@fitcheck.local', password: pass },
    db,
  );

  // User A starts with small body and empty wardrobe
  await upsertBodyProfileAndPrivacy(
    userA.id,
    { heightCm: 158, weightKg: 48, chestCm: 82, waistCm: 64, hipCm: 88, shoulderCm: 37 },
    db,
  );
  // User B starts with taller/larger body and unique wardrobe item
  await upsertBodyProfileAndPrivacy(
    userB.id,
    { heightCm: 175, weightKg: 68, chestCm: 98, waistCm: 82, hipCm: 102, shoulderCm: 43 },
    db,
  );
  await addWardrobeItem(
    userB.id,
    {
      name: '用户B专属墨绿长裙',
      category: 'dress',
      color: '墨绿',
      fitStyle: '宽松长款',
      summaryText: '用户B专属墨绿长裙',
    },
    db,
  );

  const garment = pngDataUrl('day4-garment-cache');
  const chart = pngDataUrl('day4-chart-cache');

  const firstA = await analyzeGarmentForUser(
    userA.id,
    { garmentImageDataUrl: garment, sizeChartImageDataUrl: chart, platformTag: '淘宝' },
    { db },
  );
  assert.equal(firstA.cacheHit, false);
  assert.equal(firstA.analysis.fitReport.stage, 'day4_evaluated');

  const firstB = await analyzeGarmentForUser(
    userB.id,
    { garmentImageDataUrl: garment, sizeChartImageDataUrl: chart, platformTag: '京东' },
    { db },
  );
  assert.equal(firstB.cacheHit, false, 'User B must not hit User A cache');
  // Isolation: User A never sees User B's wardrobe item name
  assert.ok(
    !JSON.stringify(firstA.analysis.fitReport).includes('用户B专属墨绿长裙'),
    'cross-user wardrobe leak detected',
  );
  assert.notEqual(firstA.analysis.fitReport.recommendedSize, firstB.analysis.fitReport.recommendedSize);

  // Now update User A's body profile & add a wardrobe item, then re-submit identical screenshots
  await upsertBodyProfileAndPrivacy(
    userA.id,
    { heightCm: 170, weightKg: 66, chestCm: 96, waistCm: 78, hipCm: 100, shoulderCm: 41 },
    db,
  );
  await addWardrobeItem(
    userA.id,
    {
      name: '用户A新增卡其高腰直筒裤',
      category: 'bottom',
      color: '卡其',
      fitStyle: '高腰直筒',
      summaryText: '用户A新增卡其高腰直筒裤',
    },
    db,
  );

  let upstreamCalls = 0;
  const zeroCallFetch = (async () => {
    upstreamCalls += 1;
    throw new Error('upstream fetch must not run on cache hit');
  }) as unknown as typeof fetch;

  const secondA = await analyzeGarmentForUser(
    userA.id,
    { garmentImageDataUrl: garment, sizeChartImageDataUrl: chart },
    { db, fetchImpl: zeroCallFetch },
  );

  assert.equal(secondA.cacheHit, true);
  assert.equal(upstreamCalls, 0);
  assert.notEqual(
    secondA.analysis.fitReport.recommendedSize,
    firstA.analysis.fitReport.recommendedSize,
    'cache hit must recompute size recommendation after BodyProfile update',
  );
  assert.notEqual(
    secondA.analysis.wardrobeScore,
    firstA.analysis.wardrobeScore,
    'cache hit must recompute wardrobeScore after wardrobe update',
  );
  assert.ok(
    secondA.analysis.fitReport.wardrobeMatchSuggestions?.some(s =>
      s.includes('用户A新增卡其高腰直筒裤'),
    ),
    'cache hit must recompute wardrobe match suggestions after wardrobe update',
  );

  // Replaying as User B hits ONLY User B's cache and never leaks User A's new item
  const secondB = await analyzeGarmentForUser(
    userB.id,
    { garmentImageDataUrl: garment, sizeChartImageDataUrl: chart },
    { db, fetchImpl: zeroCallFetch },
  );
  assert.equal(secondB.cacheHit, true);
  assert.ok(
    !JSON.stringify(secondB.analysis.fitReport).includes('用户A新增卡其高腰直筒裤'),
    'cross-user wardrobe leak detected on User B replay',
  );

  // History list also reflects latest wardrobe & body context without stale items
  const historyA = await listUserGarmentAnalyses(userA.id, 10, db);
  assert.equal(historyA.length, 1);
  assert.ok(
    historyA[0]!.fitReport.wardrobeMatchSuggestions.some(s =>
      s.includes('用户A新增卡其高腰直筒裤'),
    ),
    'history list must evaluate latest wardrobe suggestions',
  );

  // Verify free try-on credits are strictly untouched
  const userARow = await db.user.findUniqueOrThrow({ where: { id: userA.id } });
  const userBRow = await db.user.findUniqueOrThrow({ where: { id: userB.id } });
  assert.equal(userARow.freeTryOnCredits, 3);
  assert.equal(userBRow.freeTryOnCredits, 3);
});

test('[DeepSeek Review Regressions] missing girths refuse blind guess, tight shoulder -> 无合适尺码, unordered size chart picks true max, no +- note, polyester aliases & secondaryColors', () => {
  // 1. Missing all relevant girths & weight range -> must return null, NOT row 0
  const lengthOnlySpecs = makeSpecs({
    sizeChart: [
      {
        size: 'S',
        garmentLengthCm: 60,
        pantsLengthCm: null,
        chestCm: null,
        waistCm: null,
        hipCm: null,
        shoulderCm: null,
        sleeveCm: 56,
        recommendedWeightKgRange: null,
      },
      {
        size: 'L',
        garmentLengthCm: 66,
        pantsLengthCm: null,
        chestCm: null,
        waistCm: null,
        hipCm: null,
        shoulderCm: null,
        sleeveCm: 60,
        recommendedWeightKgRange: null,
      },
    ],
  });
  const missingRes = evaluateGarmentFit(
    lengthOnlySpecs,
    { heightCm: 165, weightKg: 54, chestCm: 86, shoulderCm: 38 },
    [],
  );
  assert.equal(missingRes.fitReport.recommendedSize, null);
  assert.ok(missingRes.fitReport.summaryHeadline.includes('缺少关键围度'));

  // 2. Shoulder unwearably tight across ALL sizes (chest fits) -> MUST return '无合适尺码'
  const narrowShoulderSpecs = makeSpecs({
    sizeChart: [
      {
        size: 'M',
        garmentLengthCm: 62,
        pantsLengthCm: null,
        chestCm: 96,
        waistCm: null,
        hipCm: null,
        shoulderCm: 38,
        sleeveCm: 58,
        recommendedWeightKgRange: null,
      },
      {
        size: 'XL',
        garmentLengthCm: 66,
        pantsLengthCm: null,
        chestCm: 102,
        waistCm: null,
        hipCm: null,
        shoulderCm: 42,
        sleeveCm: 60,
        recommendedWeightKgRange: null,
      },
    ],
  });
  const wideShoulderRes = evaluateGarmentFit(
    narrowShoulderSpecs,
    { heightCm: 170, weightKg: 60, chestCm: 90, shoulderCm: 50 },
    [],
  );
  assert.equal(wideShoulderRes.fitReport.recommendedSize, NO_SUITABLE_SIZE_LABEL);

  // 3. Descending / unordered size chart (XL, L, M, S) still identifies XL as the true largest size
  const descendingSpecs = makeSpecs({
    sizeChart: [
      {
        size: 'XL',
        garmentLengthCm: 68,
        pantsLengthCm: null,
        chestCm: 100,
        waistCm: null,
        hipCm: null,
        shoulderCm: 42,
        sleeveCm: 60,
        recommendedWeightKgRange: null,
      },
      {
        size: 'S',
        garmentLengthCm: 58,
        pantsLengthCm: null,
        chestCm: 84,
        waistCm: null,
        hipCm: null,
        shoulderCm: 36,
        sleeveCm: 55,
        recommendedWeightKgRange: null,
      },
    ],
  });
  const descRes = evaluateGarmentFit(
    descendingSpecs,
    { heightCm: 172, weightKg: 82, chestCm: 112, shoulderCm: 46 },
    [],
  );
  assert.equal(descRes.fitReport.recommendedSize, NO_SUITABLE_SIZE_LABEL);
  assert.ok(descRes.fitReport.summaryHeadline.includes('XL'));

  // 4. Negative shoulder ease (-1cm) never formats as "+-1cm"
  const negEaseRes = evaluateGarmentFit(
    makeSpecs({
      sizeChart: [
        {
          size: 'M',
          garmentLengthCm: 62,
          pantsLengthCm: null,
          chestCm: 94,
          waistCm: null,
          hipCm: null,
          shoulderCm: 37,
          sleeveCm: 58,
          recommendedWeightKgRange: null,
        },
      ],
    }),
    { heightCm: 165, weightKg: 54, chestCm: 86, shoulderCm: 38 },
    [],
  );
  const shoulderCheck = negEaseRes.fitReport.dimensionChecks.find(c => c.dimension === 'shoulder');
  assert.ok(shoulderCheck);
  assert.ok(!shoulderCheck.note.includes('+-'), `unexpected "+-" in note: ${shoulderCheck.note}`);
  assert.ok(shoulderCheck.note.includes('-1cm'));

  // 5. Polyester English alias & secondaryColors match synthetic roast and styleMemory.avoid
  const aliasRes = evaluateGarmentFit(
    makeSpecs({
      secondaryColors: ['荧光绿'],
      fabricComposition: [{ material: 'Polyester', percentage: 90 }],
    }),
    {
      heightCm: 165,
      weightKg: 54,
      chestCm: 86,
      shoulderCm: 38,
      styleMemory: { liked: [], avoid: ['聚酯纤维', '荧光绿'] },
    },
    [],
  );
  assert.ok(aliasRes.fitReport.styleMemoryHits.some(h => h.includes('聚酯纤维')));
  assert.ok(aliasRes.fitReport.styleMemoryHits.some(h => h.includes('荧光绿')));
});

test('[Multi-Chart] accepts up to 4 size-chart/fabric images, forwards all to VLM, keeps 1-chart SHA-256 compatible, and rejects >4 or non-array', async () => {
  const garment = parseAndValidateImageDataUrl(pngDataUrl('multi-g'));
  const c1 = parseAndValidateImageDataUrl(pngDataUrl('multi-c1'));
  const c2 = parseAndValidateImageDataUrl(pngDataUrl('multi-c2'));

  // Backward compatibility: single string === 1-item array
  assert.equal(
    computeCompositeAnalysisSha256(garment.sha256, c1.sha256),
    computeCompositeAnalysisSha256(garment.sha256, [c1.sha256]),
  );
  // Distinct hash for 2 charts vs 1 chart vs 0 charts
  assert.notEqual(
    computeCompositeAnalysisSha256(garment.sha256, [c1.sha256]),
    computeCompositeAnalysisSha256(garment.sha256, [c1.sha256, c2.sha256]),
  );
  assert.notEqual(
    computeCompositeAnalysisSha256(garment.sha256, null),
    computeCompositeAnalysisSha256(garment.sha256, [c1.sha256, c2.sha256]),
  );

  // VLM live request includes garment + ALL attached size-chart images (1 + 2 = 3 image_url items)
  let capturedContentCount = 0;
  const mockVlmFetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      messages?: Array<{ content?: Array<{ type: string }> }>;
    };
    const parts = body.messages?.[0]?.content ?? [];
    capturedContentCount = parts.filter(p => p.type === 'image_url').length;
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                garmentName: '纯棉针织开衫',
                category: 'outerwear',
                subCategory: '针织开衫',
                primaryColor: '米白色',
                silhouette: 'regular',
                lengthClass: 'regular',
                fabricComposition: [{ material: '棉', percentage: 100 }],
                sizeChart: [{ size: 'M', chestCm: 98, garmentLengthCm: 60 }],
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as unknown as typeof fetch;

  const vlmResult = await analyzeGarmentWithVlm({
    garmentImage: garment,
    sizeChartImages: [c1, c2],
    provider: 'zhipu',
    byokApiKey: 'test-only-dummy-key',
    fetchImpl: mockVlmFetch,
  });
  assert.equal(capturedContentCount, 3, 'expected 1 garment + 2 size-chart image_url blocks');
  assert.equal(vlmResult.sizeChartSource, 'ocr_from_chart');

  // API service rejects non-array and >4 images cleanly
  const pass = ['MultiChart', '2026', 'Test'].join('!');
  const { user } = await registerAccount(
    { username: '多图用户M', email: 'multi-chart@fitcheck.local', password: pass },
    db,
  );
  await assert.rejects(
    () =>
      analyzeGarmentForUser(
        user.id,
        {
          garmentImageDataUrl: pngDataUrl('multi-g'),
          sizeChartImageDataUrls: 'not-an-array',
        },
        { db },
      ),
    (err: unknown) => err instanceof VlmAnalyzerError && err.code === 'INVALID_SIZE_CHART_LIST',
  );
  await assert.rejects(
    () =>
      analyzeGarmentForUser(
        user.id,
        {
          garmentImageDataUrl: pngDataUrl('multi-g'),
          sizeChartImageDataUrls: [
            pngDataUrl('mc1'),
            pngDataUrl('mc2'),
            pngDataUrl('mc3'),
            pngDataUrl('mc4'),
            pngDataUrl('mc5'),
          ],
        },
        { db },
      ),
    (err: unknown) => err instanceof VlmAnalyzerError && err.code === 'TOO_MANY_SIZE_CHART_IMAGES',
  );

  // Accepts 3 size-chart images cleanly in mock mode
  const multiSaved = await analyzeGarmentForUser(
    user.id,
    {
      garmentImageDataUrl: pngDataUrl('multi-g'),
      sizeChartImageDataUrls: [pngDataUrl('mc1'), pngDataUrl('mc2'), pngDataUrl('mc3')],
    },
    { db },
  );
  assert.equal(multiSaved.cacheHit, false);
  assert.equal(multiSaved.analysis.parsedSpecs.hasSizeChartImage, true);
});
