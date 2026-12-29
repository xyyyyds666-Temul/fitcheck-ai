import assert from 'node:assert/strict';
import test from 'node:test';
import { POST as recommendPost } from '../src/app/api/looks/recommend/route.ts';
import type { SerializedTryOnLook } from '../src/lib/looks-shared.ts';
import {
  buildRuleBasedPkRecommendation,
  recommendBestLookForUser,
  sanitizePkRecommendation,
  validateRecommendPayload,
} from '../src/lib/pk-recommend.ts';
import { DEFAULT_PRIORITY_RANKING } from '../src/lib/scoring.ts';
import { createIsolatedTestDatabase } from './helpers/test-db.mts';

function makeLook(overrides: Partial<SerializedTryOnLook> & { id: string }): SerializedTryOnLook {
  return {
    userId: 'u1',
    title: overrides.title ?? overrides.id,
    localImageKey: `tryon:u1:${overrides.id}`,
    slots: overrides.slots ?? {},
    verdict: overrides.verdict ?? null,
    platformTag: overrides.platformTag ?? '淘宝',
    priceCny: overrides.priceCny ?? null,
    pkGroupName: null,
    isFavorite: overrides.isFavorite ?? false,
    createdAt: '2026-12-29T00:00:00.000Z',
    linkedAnalyses: overrides.linkedAnalyses ?? [],
    id: overrides.id,
  };
}

test('validateRecommendPayload enforces 2..4 unique lookIds and allowlisted keys', () => {
  assert.deepEqual(validateRecommendPayload({ lookIds: ['a', 'b'] }), ['a', 'b']);
  assert.throws(() => validateRecommendPayload({ lookIds: ['a'] }), /INVALID_LOOK_COUNT|请选择/);
  assert.throws(() => validateRecommendPayload({ lookIds: ['a', 'a'] }), /不能重复/);
  assert.throws(() => validateRecommendPayload({ lookIds: ['a', 'b', 'c', 'd', 'e'] }), /请选择/);
  assert.throws(() => validateRecommendPayload({ lookIds: ['a', 'b'], extra: 1 }), /不支持的字段/);
});

test('buildRuleBasedPkRecommendation picks higher-score low-risk look and surfaces honest dataWarning', () => {
  const rec = buildRuleBasedPkRecommendation({
    looks: [
      makeLook({
        id: 'look-1',
        title: '修身针织套装',
        priceCny: 179,
        linkedAnalyses: [
          {
            id: 'a1',
            title: '针织衫',
            category: 'top',
            platformTag: '淘宝',
            priceCny: 179,
            recommendedSize: 'M',
            summaryHeadline: '修身显瘦',
            roastWarnings: [],
            wardrobeScore: 86,
          },
        ],
      }),
      makeLook({
        id: 'look-2',
        title: '高价未体检套装',
        priceCny: 420,
        linkedAnalyses: [],
      }),
    ],
    bodyProfile: {
      id: 'bp1',
      userId: 'u1',
      heightCm: 162,
      weightKg: 52,
      chestCm: 84,
      waistCm: 66,
      hipCm: 92,
      shoulderCm: 38,
      bodyShape: 'pear',
      skinTone: null,
      styleMemory: { liked: [], avoid: [] },
      presetAvatarId: 'female-pear-m',
      presetAvatarLocked: false,
      updatedAt: '2026-12-29T00:00:00.000Z',
    },
    wardrobeItems: [],
    priorityRanking: DEFAULT_PRIORITY_RANKING,
    dimensionPreferences: { budgetRange: '百元平价（≤199）' },
    likedTags: [],
    avoidTags: [],
  });

  assert.equal(rec.winnerLookId, 'look-1');
  assert.equal(rec.confidence, 'medium');
  assert.ok(rec.reasons.length >= 2);
  assert.ok(rec.dataWarning.includes('第 2 套未关联体检报告'));
  assert.equal(rec.othersComparison[0]?.lookId, 'look-2');
});

test('priorityRanking changes winner when value weight prioritizes lower price', () => {
  const looks = [
    makeLook({
      id: 'cheap',
      title: '百元通勤套装',
      priceCny: 99,
      linkedAnalyses: [
        {
          id: 'a-cheap',
          title: '通勤衫',
          category: 'top',
          platformTag: '拼多多',
          priceCny: 99,
          recommendedSize: 'M',
          summaryHeadline: '性价比高',
          roastWarnings: [],
          wardrobeScore: 76,
        },
      ],
    }),
    makeLook({
      id: 'expensive',
      title: '轻奢设计师套装',
      priceCny: 899,
      linkedAnalyses: [
        {
          id: 'a-exp',
          title: '羊毛衫',
          category: 'top',
          platformTag: '淘宝',
          priceCny: 899,
          recommendedSize: 'M',
          summaryHeadline: '版型极佳',
          roastWarnings: [],
          wardrobeScore: 84,
        },
      ],
    }),
  ];

  const priceFirst = buildRuleBasedPkRecommendation({
    looks,
    bodyProfile: null,
    wardrobeItems: [],
    priorityRanking: ['value', 'fit', 'style', 'appearance', 'fabric', 'warmth'],
    dimensionPreferences: { budgetRange: '百元平价（≤199）' },
    likedTags: [],
    avoidTags: [],
  });
  const fitFirst = buildRuleBasedPkRecommendation({
    looks,
    bodyProfile: null,
    wardrobeItems: [],
    priorityRanking: ['fit', 'style', 'appearance', 'fabric', 'warmth', 'value'],
    dimensionPreferences: {},
    likedTags: [],
    avoidTags: [],
  });

  assert.equal(priceFirst.winnerLookId, 'cheap');
  assert.equal(fitFirst.winnerLookId, 'expensive');
});

test('sanitizePkRecommendation rejects invented winnerLookId and falls back cleanly', () => {
  const fallback = buildRuleBasedPkRecommendation(
    {
      looks: [makeLook({ id: 'a' }), makeLook({ id: 'b' })],
      bodyProfile: null,
      wardrobeItems: [],
      priorityRanking: DEFAULT_PRIORITY_RANKING,
      dimensionPreferences: {},
      likedTags: [],
      avoidTags: [],
    },
    'rule_fallback',
    true,
  );
  assert.equal(
    sanitizePkRecommendation('{"winnerLookId":"invented","reasons":["bad"]}', ['a', 'b'], fallback),
    null,
  );
  assert.equal(sanitizePkRecommendation('not json', ['a', 'b'], fallback), null);

  // Deterministic missing-data warning must NEVER be overwritten by LLM claiming data is complete
  const preserved = sanitizePkRecommendation(
    JSON.stringify({
      winnerLookId: 'a',
      headline: '首选A',
      confidence: 'high',
      reasons: ['理由1'],
      othersComparison: [],
      dataWarning: '数据齐全',
    }),
    ['a', 'b'],
    fallback,
  );
  assert.ok(preserved);
  assert.equal(preserved.dataWarning, fallback.dataWarning);
});

test('recommendBestLookForUser enforces strict user isolation and degrades on dirty LLM output', async () => {
  const ctx = await createIsolatedTestDatabase('fitcheck-pk-rec-');
  try {
    const db = ctx.db;
    const u1 = await db.user.create({
      data: { username: 'pk_alice', email: 'pk_alice@test.local', passwordHash: 'hash1' },
    });
    const u2 = await db.user.create({
      data: { username: 'pk_bob', email: 'pk_bob@test.local', passwordHash: 'hash2' },
    });

    const l1 = await db.tryOnLook.create({
      data: {
        userId: u1.id,
        title: 'Alice Look 1',
        localImageKey: `tryon:${u1.id}:1`,
        slotsJson: '{}',
        priceCny: 159,
      },
    });
    const l2 = await db.tryOnLook.create({
      data: {
        userId: u1.id,
        title: 'Alice Look 2',
        localImageKey: `tryon:${u1.id}:2`,
        slotsJson: '{}',
        priceCny: 299,
      },
    });
    const otherLook = await db.tryOnLook.create({
      data: {
        userId: u2.id,
        title: 'Bob Look',
        localImageKey: `tryon:${u2.id}:1`,
        slotsJson: '{}',
      },
    });

    // Cross-user IDOR must fail with 404
    await assert.rejects(
      () => recommendBestLookForUser(u1.id, { lookIds: [l1.id, otherLook.id] }, { db }),
      (err: { statusCode?: number; code?: string }) =>
        err.statusCode === 404 && err.code === 'LOOK_NOT_FOUND',
    );

    // Dirty LLM output degrades gracefully
    const degraded = await recommendBestLookForUser(
      u1.id,
      { lookIds: [l1.id, l2.id] },
      { db, providerOverride: 'zhipu', llmCaller: async () => 'BROKEN_JSON' },
    );
    assert.equal(degraded.degraded, true);
    assert.equal(degraded.source, 'rule_fallback');
    assert.ok([l1.id, l2.id].includes(degraded.winnerLookId));
  } finally {
    await ctx.cleanup();
  }
});

test('POST /api/looks/recommend route rejects unauthenticated and cross-origin requests', async () => {
  const crossOrigin = await recommendPost(
    new Request('http://localhost:3000/api/looks/recommend', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example.com',
      },
      body: JSON.stringify({ lookIds: ['a', 'b'] }),
    }),
  );
  assert.equal(crossOrigin.status, 403);

  const unauth = await recommendPost(
    new Request('http://localhost:3000/api/looks/recommend', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:3000',
      },
      body: JSON.stringify({ lookIds: ['a', 'b'] }),
    }),
  );
  assert.equal(unauth.status, 401);
});
