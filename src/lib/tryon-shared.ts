export type TryOnAvatarSource = 'L1_PRESET' | 'L2_BLUR_FACE' | 'L3_FULL_LOCAL';
export type TryOnSlotKey = 'top' | 'bottom' | 'outerwear' | 'accessory';
export type LiveTryOnProviderKind = 'dashscope' | 'volcengine';
export type TryOnSpeedMode = 'fast' | 'quality';

export interface TryOnTimings {
  parseAndValidateMs: number;
  quotaReserveMs: number;
  upstreamSubmitMs: number;
  upstreamInferMs: number;
  resultDecodeMs: number;
  totalMs: number;
}

export const TRYON_SLOT_KEYS: readonly TryOnSlotKey[] = [
  'top',
  'bottom',
  'outerwear',
  'accessory',
] as const;

export const TRYON_SLOT_LABELS: Record<TryOnSlotKey, string> = {
  top: '上装',
  bottom: '下装',
  outerwear: '外套',
  accessory: '帽子 / 首饰配饰',
};

export const ACCESSORY_DETAIL_TIP =
  '全身视角下细小耳环、项链或戒指容易变糊，建议切换半身特写视角单独展示细节。';

export interface TryOnProviderKeyGuide {
  provider: LiveTryOnProviderKind;
  name: string;
  modelHint: string;
  consoleUrl: string;
  stepsSummary: string;
  priceNote: string;
}

export const TRYON_PROVIDER_KEY_GUIDES: Record<LiveTryOnProviderKind, TryOnProviderKeyGuide> = {
  volcengine: {
    provider: 'volcengine',
    name: '火山方舟（推荐 · 支持叠穿/配饰）',
    modelHint: 'doubao-seedream-5-0-pro-260628',
    consoleUrl: 'https://console.volcengine.com/ark',
    stepsSummary:
      '实名后在「模型广场」开通 Doubao-Seedream 5.0 Pro（小技巧：可直接问火山方舟网页里的 AI 助手「帮我开通 Seedream 模型」），再进入「API Key 管理 → 新建」，复制粘贴到本页下方输入框（仅存本机浏览器；如为站长部署服务端，则配在环境变量 TRYON_VOLCENGINE_API_KEY）。',
    priceNote: '按张/分辨率计费（以火山方舟控制台实时报价为准，记得在费用中心充值防 429）',
  },
  dashscope: {
    provider: 'dashscope',
    name: '阿里云百炼试穿（备选 · 不支持配饰/双上装）',
    modelHint: 'aitryon-plus（仅限试穿；识衣请用 qwen-vl-plus）',
    consoleUrl: 'https://bailian.console.aliyun.com/',
    stepsSummary:
      '登录后进入「设置 → API-Key → 创建 API-Key」，复制粘贴到本页下方试穿输入框（如为站长部署服务端，则须单独配在环境变量 TRYON_DASHSCOPE_API_KEY，勿与识衣 DASHSCOPE_API_KEY 混用）。不支持同时叠加「上装+外套」或「配饰」槽位。',
    priceNote: 'Plus 高清版约 ¥0.50 / 张（以百炼控制台实时报价为准，记得在费用中心充值）',
  },
};

export function formatAccessoryTipIfNeeded(input: {
  hasAccessorySlot: boolean;
  accessoryLabel?: string | null;
}): string | null {
  if (!input.hasAccessorySlot) return null;
  const label = (input.accessoryLabel ?? '').trim();
  // Only show fine-jewelry close-up tip when label is empty/unspecified or actually mentions small jewelry.
  if (!label || /耳环|耳钉|耳饰|项链|吊坠|锁骨链|戒指|手链|手镯|胸针|首饰/.test(label)) {
    return ACCESSORY_DETAIL_TIP;
  }
  return null;
}

export interface TryOnSignatureInput {
  avatarSource: TryOnAvatarSource;
  presetAvatarId: string | null;
  avatarImageDataUrl: string | null;
  slots: Partial<
    Record<
      TryOnSlotKey,
      { label?: string | null; imageDataUrl?: string | null; analysisId?: string | null } | null
    >
  >;
  speedMode?: TryOnSpeedMode;
}

/**
 * Deterministic SHA-256 fingerprint for an exact avatar + active slots combination.
 * Used purely client-side to reuse previously generated AI try-on images without re-billing quota.
 */
export async function computeTryOnSignature(input: TryOnSignatureInput): Promise<string> {
  const canonicalSlots = TRYON_SLOT_KEYS.map((slot) => {
    const item = input.slots[slot];
    if (!item || (!item.imageDataUrl && !item.analysisId)) return null;
    return {
      slot,
      label: (item.label ?? '').trim(),
      imageDataUrl: item.imageDataUrl ?? '',
      analysisId: item.analysisId ?? '',
    };
  }).filter((x): x is NonNullable<typeof x> => Boolean(x));

  const payload: {
    avatarSource: TryOnAvatarSource;
    presetAvatarId: string;
    avatarImageDataUrl: string;
    slots: typeof canonicalSlots;
    speedMode?: TryOnSpeedMode;
  } = {
    avatarSource: input.avatarSource,
    presetAvatarId: input.avatarSource === 'L1_PRESET' ? (input.presetAvatarId ?? '') : '',
    avatarImageDataUrl:
      input.avatarSource === 'L1_PRESET' ? '' : (input.avatarImageDataUrl ?? ''),
    slots: canonicalSlots,
  };
  if (input.speedMode !== undefined) {
    payload.speedMode = input.speedMode;
  }
  const canonical = JSON.stringify(payload);

  const encoded = new TextEncoder().encode(canonical);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
