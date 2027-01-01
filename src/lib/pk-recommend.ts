import type { PrismaClient } from '@prisma/client';
import { getPrismaClient } from './db';
import { LooksValidationError, listUserLooks } from './looks';
import {
  MAX_PK_SELECTION,
  MIN_PK_SELECTION,
  type SerializedTryOnLook,
  buildLookSummaryMetrics,
} from './looks-shared';
import { getMemorySnapshot } from './profile';
import type { SerializedBodyProfile, SerializedWardrobeItem } from './profile-shared';
import {
  type VlmProviderKind,
  formatShanghaiDayKey,
  getDailyLiveVlmCap,
  parseVlmProviderEnv,
} from './quota';
import {
  DEFAULT_PRIORITY_RANKING,
  type DimensionPreferences,
  RANK_WEIGHT_LADDER,
  type ScoreDimensionKey,
} from './scoring';

export type PkRecommendConfidence = 'high' | 'medium' | 'low';
export type PkRecommendSource = 'live_llm' | 'mock' | 'rule_fallback';

export interface PkOtherComparison {
  lookId: string;
  note: string;
}

export interface PkRecommendation {
  winnerLookId: string;
  headline: string;
  confidence: PkRecommendConfidence;
  reasons: string[];
  othersComparison: PkOtherComparison[];
  dataWarning: string;
  source: PkRecommendSource;
  degraded: boolean;
}

export interface PkRecommendInput {
  looks: SerializedTryOnLook[];
  bodyProfile: SerializedBodyProfile | null;
  wardrobeItems: SerializedWardrobeItem[];
  priorityRanking: readonly ScoreDimensionKey[];
  dimensionPreferences: DimensionPreferences;
  likedTags: string[];
  avoidTags: string[];
}

export interface PkRecommendDeps {
  db?: PrismaClient;
  providerOverride?: VlmProviderKind;
  llmCaller?: (prompt: string) => Promise<string>;
}

const RECOMMEND_ALLOWED_KEYS = new Set(['lookIds']);
const LIVE_TIMEOUT_MS = 25_000;

function sanitizePromptText(raw: string | null | undefined, maxLen = 120): string {
  if (!raw) return '';
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[<>`]/g, '')
    .trim()
    .slice(0, maxLen);
}

export function validateRecommendPayload(raw: unknown): string[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new LooksValidationError('INVALID_PAYLOAD', '请求体必须为 JSON 对象', 400);
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!RECOMMEND_ALLOWED_KEYS.has(key)) {
      throw new LooksValidationError('UNEXPECTED_FIELD', `包含不支持的字段: ${key}`, 400);
    }
  }
  if (!Array.isArray(obj.lookIds)) {
    throw new LooksValidationError('INVALID_LOOK_IDS', '请选择 2~4 套要对比的穿搭', 400);
  }
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of obj.lookIds) {
    if (typeof item !== 'string') {
      throw new LooksValidationError('INVALID_LOOK_IDS', '穿搭 ID 必须为字符串', 400);
    }
    const id = item.trim();
    if (!id || id.length > 64) {
      throw new LooksValidationError('INVALID_LOOK_IDS', '穿搭 ID 格式无效', 400);
    }
    if (seen.has(id)) {
      throw new LooksValidationError('DUPLICATE_LOOK_IDS', '候选穿搭 ID 不能重复', 400);
    }
    seen.add(id);
    cleaned.push(id);
  }
  if (cleaned.length < MIN_PK_SELECTION || cleaned.length > MAX_PK_SELECTION) {
    throw new LooksValidationError(
      'INVALID_LOOK_COUNT',
      `请选择 ${MIN_PK_SELECTION}~${MAX_PK_SELECTION} 套穿搭进行 PK`,
      400,
    );
  }
  return cleaned;
}

function getDimensionWeight(ranking: readonly ScoreDimensionKey[], key: ScoreDimensionKey): number {
  const idx = ranking.indexOf(key);
  if (idx === -1) return 0;
  return RANK_WEIGHT_LADDER[idx] ?? 0;
}

function budgetPreferenceToCeiling(budgetRange: string | null | undefined): number | null {
  if (!budgetRange) return null;
  if (budgetRange.includes('199')) return 199;
  if (budgetRange.includes('499')) return 499;
  if (budgetRange.includes('999')) return 999;
  return null;
}

function buildDataWarning(input: PkRecommendInput): string {
  const warnings: string[] = [];
  const missingAnalysisIdx: number[] = [];
  const missingPriceIdx: number[] = [];

  input.looks.forEach((look, idx) => {
    const metrics = buildLookSummaryMetrics(look);
    if (metrics.avgWardrobeScore === null) missingAnalysisIdx.push(idx + 1);
    if (look.priceCny === null) missingPriceIdx.push(idx + 1);
  });

  if (missingAnalysisIdx.length > 0) {
    warnings.push(`第 ${missingAnalysisIdx.join('、')} 套未关联体检报告`);
  }
  if (missingPriceIdx.length > 0) {
    warnings.push(`第 ${missingPriceIdx.join('、')} 套未填写价格`);
  }
  if (!input.bodyProfile) {
    warnings.push('尚未完善个人身材档案');
  }
  if (warnings.length === 0) return '';
  return `${warnings.join('；')}，本次推荐仅基于现有信息评估，补齐后结果会更精准。`;
}

export function buildRuleBasedPkRecommendation(
  input: PkRecommendInput,
  source: PkRecommendSource = 'mock',
  degraded = false,
): PkRecommendation {
  const ranking =
    input.priorityRanking.length === 6 ? input.priorityRanking : DEFAULT_PRIORITY_RANKING;
  const valueWeight = getDimensionWeight(ranking, 'value');
  const fitWeight = getDimensionWeight(ranking, 'fit');
  const styleWeight = getDimensionWeight(ranking, 'style');
  const ceiling = budgetPreferenceToCeiling(input.dimensionPreferences.budgetRange);

  const validPrices = input.looks
    .map((l) => l.priceCny)
    .filter((p): p is number => typeof p === 'number' && Number.isFinite(p) && p > 0);
  const minPrice = validPrices.length > 0 ? Math.min(...validPrices) : null;
  const maxPrice = validPrices.length > 0 ? Math.max(...validPrices) : null;

  const scored = input.looks.map((look, index) => {
    const metrics = buildLookSummaryMetrics(look);
    let score = 50; // Neutral baseline when analysis is missing

    if (metrics.avgWardrobeScore !== null) {
      // Strongly respect Studio AI score weighted by fit + style importance
      const fitStyleFactor = 0.75 + ((fitWeight + styleWeight) / 100) * 0.6;
      score = metrics.avgWardrobeScore * fitStyleFactor;
    }

    // Penalize warnings honestly
    score -= metrics.roastWarnings.length * 4;

    // Price / value scoring weighted strictly by user's value preference rank (30% -> 1.0, 7% -> 0.23)
    if (look.priceCny !== null && look.priceCny > 0) {
      const priceFactor = valueWeight / 30;
      if (minPrice !== null && maxPrice !== null && maxPrice > minPrice) {
        const relativeSaving = (maxPrice - look.priceCny) / (maxPrice - minPrice);
        score += relativeSaving * 18 * priceFactor;
      }
      if (ceiling !== null) {
        if (look.priceCny <= ceiling) score += 6 * priceFactor;
        else score -= Math.min(18, ((look.priceCny - ceiling) / ceiling) * 20) * priceFactor;
      }
    }

    // Respect user's explicit favorite / eliminate actions
    if (look.isFavorite) score += 4;
    if (look.verdict === 'eliminate') score -= 35;

    // Mild completeness bonus if analysis exists (more trustworthy signal)
    if (metrics.avgWardrobeScore !== null) score += 3;

    // Bonus when candidate title/slots match user's wardrobe or liked tags
    const textBlob = `${look.title} ${Object.values(look.slots)
      .map((s) => s?.label ?? '')
      .join(' ')}`.toLowerCase();
    for (const tag of input.likedTags) {
      if (tag && textBlob.includes(tag.toLowerCase())) score += 2;
    }
    for (const tag of input.avoidTags) {
      if (tag && textBlob.includes(tag.toLowerCase())) score -= 4;
    }

    return { look, index, metrics, score };
  });

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  const winner = scored[0]!;
  const others = scored.slice(1);

  const reasons: string[] = [];
  if (winner.metrics.avgWardrobeScore !== null) {
    reasons.push(
      `衣橱百搭与综合体检分达 ${winner.metrics.avgWardrobeScore} 分，在当前 ${input.looks.length} 套中表现更稳妥。`,
    );
  } else {
    reasons.push('当前套装暂缺体检评分，建议回穿搭工作台先做一次免费体检再拍板。');
  }

  if (winner.look.priceCny !== null) {
    const budgetNote =
      ceiling !== null
        ? winner.look.priceCny <= ceiling
          ? `符合你设置的预算上限（≤¥${ceiling}）`
          : `高于你设置的预算上限（¥${ceiling}），需权衡性价比`
        : minPrice !== null && winner.look.priceCny === minPrice && others.some((o) => o.look.priceCny !== null && o.look.priceCny > winner.look.priceCny!)
          ? '是这组候选中价格最低的一套'
          : '价格在当前候选中相对合理';
    reasons.push(`价格 ¥${winner.look.priceCny}，${budgetNote}（价格权重占 ${valueWeight}%）。`);
  }

  if (winner.metrics.roastWarnings.length === 0) {
    reasons.push(
      winner.metrics.avgWardrobeScore !== null
        ? '目前未检测到显著面料或版型避雷点，试错风险更低。'
        : '暂未发现已记录的避雷标签，结合你的现有衣橱单品更便于二次评估。',
    );
  } else {
    reasons.push(
      `虽有 ${winner.metrics.roastWarnings.length} 条提醒（如“${winner.metrics.roastWarnings[0]}”），但综合得分仍领先其余候选。`,
    );
  }

  const othersComparison: PkOtherComparison[] = others.map((item) => {
    const parts: string[] = [];
    if (item.look.verdict === 'eliminate') parts.push('你已标记淘汰避雷');
    if (
      item.metrics.avgWardrobeScore !== null &&
      winner.metrics.avgWardrobeScore !== null &&
      item.metrics.avgWardrobeScore < winner.metrics.avgWardrobeScore
    ) {
      parts.push(`百搭分低 ${winner.metrics.avgWardrobeScore - item.metrics.avgWardrobeScore} 分`);
    } else if (item.metrics.avgWardrobeScore === null) {
      parts.push('未关联体检评分');
    }
    if (
      item.look.priceCny !== null &&
      winner.look.priceCny !== null &&
      item.look.priceCny > winner.look.priceCny
    ) {
      parts.push(`贵 ¥${Math.round((item.look.priceCny - winner.look.priceCny) * 100) / 100}`);
    }
    if (item.metrics.roastWarnings.length > winner.metrics.roastWarnings.length) {
      parts.push(`避雷提醒更多（${item.metrics.roastWarnings.length} 条）`);
    }
    return {
      lookId: item.look.id,
      note: parts.length > 0 ? parts.slice(0, 2).join('，') : '综合匹配度略逊于首选',
    };
  });

  const dataWarning = buildDataWarning(input);
  const analyzedCount = scored.filter((s) => s.metrics.avgWardrobeScore !== null).length;
  let confidence: PkRecommendConfidence = 'medium';
  if (analyzedCount === input.looks.length && input.bodyProfile) {
    confidence = 'high';
  } else if (analyzedCount === 0 || !input.bodyProfile) {
    confidence = 'low';
  }

  const shortTitle = winner.look.title.length > 14 ? `第 ${winner.index + 1} 套` : `「${winner.look.title}」`;
  const headline = `推荐首选 ${shortTitle}：${
    winner.metrics.avgWardrobeScore !== null
      ? `综合得分领先且${winner.metrics.roastWarnings.length === 0 ? '无明显雷区' : '更贴合你的偏好'}`
      : '当前已知信息下更值得优先考虑'
  }`;

  return {
    winnerLookId: winner.look.id,
    headline,
    confidence,
    reasons: reasons.slice(0, 4),
    othersComparison,
    dataWarning,
    source,
    degraded,
  };
}

export function buildPkRecommendPrompt(input: PkRecommendInput): string {
  const weightsSummary = input.priorityRanking
    .map((key, idx) => `${idx + 1}.${key}(${RANK_WEIGHT_LADDER[idx] ?? 0}%)`)
    .join(' > ');

  const profileText = input.bodyProfile
    ? `身高${input.bodyProfile.heightCm}cm, 体重${input.bodyProfile.weightKg}kg, 胸${input.bodyProfile.chestCm ?? '未知'} 腰${input.bodyProfile.waistCm ?? '未知'} 臀${input.bodyProfile.hipCm ?? '未知'} 肩${input.bodyProfile.shoulderCm ?? '未知'}, 体型:${sanitizePromptText(input.bodyProfile.bodyShape, 30) || '未填'}`
    : '尚未建档';

  const wardrobeText =
    input.wardrobeItems.length > 0
      ? input.wardrobeItems
          .slice(0, 20)
          .map((w) => `${w.category}:${sanitizePromptText(w.color, 12)}${sanitizePromptText(w.name, 16)}(${sanitizePromptText(w.fitStyle, 12)})`)
          .join('、')
      : '暂无已录入衣橱单品';

  const candidates = input.looks.map((look, idx) => {
    const metrics = buildLookSummaryMetrics(look);
    return {
      index: idx + 1,
      id: look.id,
      title: sanitizePromptText(look.title, 48),
      platform: sanitizePromptText(look.platformTag, 16) || '未知平台',
      priceCny: look.priceCny,
      isFavorite: look.isFavorite,
      verdict: look.verdict,
      recommendedSizes: metrics.recommendedSizes,
      wardrobeScore: metrics.avgWardrobeScore,
      roastWarnings: metrics.roastWarnings.map((w) => sanitizePromptText(w, 60)),
    };
  });

  return [
    '你是一位直白、懂身材比例与真实穿搭性价比的私人买手兼造型总监。',
    '请仅根据以下结构化数据，帮用户从候选穿搭中拍板选出最适合的一套，并给出简洁有据的理由。',
    '',
    '### 严格约束',
    '1. winnerLookId 必须严格等于候选列表中的某个 id，不得编造。',
    '2. 严禁虚构不存在的面料、尺码、价格或体检结论；若某套未关联体检或未填价格，必须在 dataWarning 中如实说明。',
    '3. 理由必须结合用户真实的权重排序、身材雷区与衣橱百搭性，说人话、不空洞吹捧。',
    '4. 仅返回合法 JSON，不要包含 Markdown 代码块或多余文字：',
    '{"winnerLookId":"id","headline":"不超过26字结论","confidence":"high|medium|low","reasons":["理由1","理由2","理由3"],"othersComparison":[{"lookId":"id","note":"不超过30字短板"}],"dataWarning":"无缺失留空字符串"}',
    '',
    `【用户身材】${profileText}`,
    `【审美偏好】喜欢:${input.likedTags.slice(0, 10).join('、') || '无'}；避雷:${input.avoidTags.slice(0, 10).join('、') || '无'}`,
    `【6维权重排序】${weightsSummary}`,
    `【维度偏好】${JSON.stringify(input.dimensionPreferences)}`,
    `【现有衣橱】${wardrobeText}`,
    `【候选穿搭】${JSON.stringify(candidates)}`,
  ].join('\n');
}

export function sanitizePkRecommendation(
  rawText: string,
  validLookIds: string[],
  fallback: PkRecommendation,
): PkRecommendation | null {
  try {
    const cleaned = rawText
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;

    const validSet = new Set(validLookIds);
    const winnerLookId = typeof parsed.winnerLookId === 'string' ? parsed.winnerLookId.trim() : '';
    if (!validSet.has(winnerLookId)) return null;

    const headline =
      typeof parsed.headline === 'string' && parsed.headline.trim()
        ? parsed.headline.trim().slice(0, 48)
        : fallback.headline;

    const rawConf = typeof parsed.confidence === 'string' ? parsed.confidence.trim().toLowerCase() : '';
    const confidence: PkRecommendConfidence =
      rawConf === 'high' || rawConf === 'medium' || rawConf === 'low'
        ? rawConf
        : fallback.confidence;

    const reasons = Array.isArray(parsed.reasons)
      ? parsed.reasons
          .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
          .map((r) => r.trim().slice(0, 120))
          .slice(0, 4)
      : [];
    if (reasons.length === 0) return null;

    const othersComparison: PkOtherComparison[] = [];
    if (Array.isArray(parsed.othersComparison)) {
      const seenOther = new Set<string>();
      for (const entry of parsed.othersComparison) {
        if (!entry || typeof entry !== 'object') continue;
        const obj = entry as Record<string, unknown>;
        const id = typeof obj.lookId === 'string' ? obj.lookId.trim() : '';
        const note = typeof obj.note === 'string' ? obj.note.trim().slice(0, 80) : '';
        if (id && id !== winnerLookId && validSet.has(id) && !seenOther.has(id) && note) {
          seenOther.add(id);
          othersComparison.push({ lookId: id, note });
        }
      }
    }

    const modelWarning = typeof parsed.dataWarning === 'string' ? parsed.dataWarning.trim().slice(0, 160) : '';
    // Always preserve deterministic missing-data warning so live LLM cannot hide missing analysis/price/profile
    const dataWarning = fallback.dataWarning || modelWarning;

    return {
      winnerLookId,
      headline,
      confidence,
      reasons,
      othersComparison,
      dataWarning,
      source: 'live_llm',
      degraded: false,
    };
  } catch {
    return null;
  }
}

async function consumeDailyLiveTextSlot(db: PrismaClient): Promise<string | null> {
  const cap = getDailyLiveVlmCap();
  if (cap <= 0) return null;
  // Share the exact same `vlm:daily:` counter key as src/lib/analyze.ts so total spend never exceeds DAILY_LIVE_VLM_CAP
  const scopeKey = `vlm:daily:${formatShanghaiDayKey()}`;
  const nowDate = new Date();
  const updated = await db.$executeRaw`
    INSERT INTO "LiveUsageCounter" ("scopeKey", "usedCount", "updatedAt")
    VALUES (${scopeKey}, 1, ${nowDate})
    ON CONFLICT("scopeKey") DO UPDATE SET
      "usedCount" = "LiveUsageCounter"."usedCount" + 1,
      "updatedAt" = ${nowDate}
    WHERE "LiveUsageCounter"."usedCount" < ${cap}
  `;
  return updated > 0 ? scopeKey : null;
}

async function refundDailyLiveTextSlot(db: PrismaClient, scopeKey: string): Promise<void> {
  const nowDate = new Date();
  await db.$executeRaw`
    UPDATE "LiveUsageCounter"
    SET "usedCount" = CASE WHEN "usedCount" > 0 THEN "usedCount" - 1 ELSE 0 END,
        "updatedAt" = ${nowDate}
    WHERE "scopeKey" = ${scopeKey}
  `;
}

async function recordUncertainLiveTextSlot(db: PrismaClient): Promise<void> {
  const uncertainKey = `vlm:uncertain:${formatShanghaiDayKey()}`;
  const nowDate = new Date();
  await db.$executeRaw`
    INSERT INTO "LiveUsageCounter" ("scopeKey", "usedCount", "updatedAt")
    VALUES (${uncertainKey}, 1, ${nowDate})
    ON CONFLICT("scopeKey") DO UPDATE SET
      "usedCount" = "LiveUsageCounter"."usedCount" + 1,
      "updatedAt" = ${nowDate}
  `;
}

class LiveTextCallError extends Error {
  readonly billableUncertain: boolean;
  constructor(message: string, billableUncertain: boolean) {
    super(message);
    this.name = 'LiveTextCallError';
    this.billableUncertain = billableUncertain;
  }
}

function getLiveTextApiKey(provider: 'zhipu' | 'dashscope'): string {
  return provider === 'zhipu'
    ? (process.env.ZHIPU_API_KEY ?? '').trim()
    : (process.env.DASHSCOPE_API_KEY ?? '').trim();
}

async function callLiveTextModel(provider: 'zhipu' | 'dashscope', prompt: string, apiKey: string): Promise<string> {
  const endpoint =
    provider === 'zhipu'
      ? 'https://open.bigmodel.cn/api/paas/v4/chat/completions'
      : 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';
  const model =
    provider === 'zhipu'
      ? (process.env.ZHIPU_TEXT_MODEL ?? 'glm-4-flash').trim()
      : (process.env.DASHSCOPE_TEXT_MODEL ?? 'qwen-plus').trim();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIVE_TIMEOUT_MS);
  try {
    let res: Response;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.4,
          messages: [{ role: 'user', content: prompt }],
        }),
        signal: controller.signal,
      });
    } catch (err) {
      // Timeout/abort is billing-uncertain; pre-response connection failure is unbilled
      const isAbort = err instanceof Error && err.name === 'AbortError';
      throw new LiveTextCallError(isAbort ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_NETWORK_ERROR', isAbort);
    }
    if (!res.ok) {
      // Explicit HTTP 401/403/400/429 rejections are unbilled
      const unbilled = res.status === 400 || res.status === 401 || res.status === 403 || res.status === 429;
      throw new LiveTextCallError(`UPSTREAM_HTTP_${res.status}`, !unbilled);
    }
    let data: { choices?: Array<{ message?: { content?: string } }> };
    try {
      data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
    } catch {
      throw new LiveTextCallError('UPSTREAM_INVALID_JSON_BODY', true);
    }
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new LiveTextCallError('UPSTREAM_EMPTY_CONTENT', true);
    }
    return content;
  } finally {
    clearTimeout(timer);
  }
}

export async function recommendBestLookForUser(
  userId: string,
  rawPayload: unknown,
  deps: PkRecommendDeps = {},
): Promise<PkRecommendation> {
  const db = deps.db ?? getPrismaClient();
  const lookIds = validateRecommendPayload(rawPayload);

  const [allLooks, memory] = await Promise.all([
    listUserLooks(userId, undefined, db),
    getMemorySnapshot(userId, db),
  ]);

  const byId = new Map(allLooks.map((l) => [l.id, l]));
  const selectedLooks: SerializedTryOnLook[] = [];
  for (const id of lookIds) {
    const look = byId.get(id);
    if (!look) {
      throw new LooksValidationError('LOOK_NOT_FOUND', '包含不存在或无权访问的穿搭记录', 404);
    }
    selectedLooks.push(look);
  }

  const styleMemory = memory.bodyProfile?.styleMemory;
  const input: PkRecommendInput = {
    looks: selectedLooks,
    bodyProfile: memory.bodyProfile,
    wardrobeItems: memory.wardrobeItems,
    priorityRanking: styleMemory?.priorityRanking ?? DEFAULT_PRIORITY_RANKING,
    dimensionPreferences: styleMemory?.dimensionPreferences ?? {},
    likedTags: styleMemory?.liked ?? [],
    avoidTags: styleMemory?.avoid ?? [],
  };

  const provider = deps.providerOverride ?? parseVlmProviderEnv(process.env.VLM_PROVIDER);
  if (provider === 'mock' && !deps.llmCaller) {
    return buildRuleBasedPkRecommendation(input, 'mock', false);
  }

  const fallback = buildRuleBasedPkRecommendation(input, 'rule_fallback', true);
  const liveProvider = provider === 'dashscope' ? 'dashscope' : 'zhipu';
  let reservedScopeKey: string | null = null;

  if (!deps.llmCaller) {
    // Check API key BEFORE reserving shared daily VLM slot so misconfig never burns quota
    const apiKey = getLiveTextApiKey(liveProvider);
    if (!apiKey) {
      return fallback;
    }
    reservedScopeKey = await consumeDailyLiveTextSlot(db).catch(() => null);
    if (!reservedScopeKey) {
      return fallback;
    }
    try {
      const prompt = buildPkRecommendPrompt(input);
      const rawText = await callLiveTextModel(liveProvider, prompt, apiKey);
      const sanitized = sanitizePkRecommendation(rawText, lookIds, fallback);
      if (!sanitized) {
        await recordUncertainLiveTextSlot(db).catch(() => {});
        return fallback;
      }
      return sanitized;
    } catch (err) {
      if (err instanceof LiveTextCallError && !err.billableUncertain) {
        await refundDailyLiveTextSlot(db, reservedScopeKey).catch(() => {});
      } else {
        await recordUncertainLiveTextSlot(db).catch(() => {});
      }
      return fallback;
    }
  }

  try {
    const prompt = buildPkRecommendPrompt(input);
    const rawText = await deps.llmCaller(prompt);
    const sanitized = sanitizePkRecommendation(rawText, lookIds, fallback);
    return sanitized ?? fallback;
  } catch {
    return fallback;
  }
}
