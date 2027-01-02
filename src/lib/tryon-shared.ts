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
    modelHint: 'doubao-seedream-5-0-pro-260628（极速模式支持 TRYON_VOLCENGINE_FAST_MODEL，如 doubao-seedream-5-0-flash-260915）',
    consoleUrl: 'https://console.volcengine.com/ark',
    stepsSummary:
      '实名后在「模型广场」开通 Doubao-Seedream 5.0 Pro（如使用极速试穿模式，请同时开通 Doubao-Seedream 5.0 Flash，如 doubao-seedream-5-0-flash-260915；小技巧：可直接问火山方舟网页里的 AI 助手「帮我开通 Seedream 模型」），再进入「API Key 管理 → 新建」，复制粘贴到本页下方输入框（仅存本机浏览器；如为站长部署服务端，则配在环境变量 TRYON_VOLCENGINE_API_KEY）。',
    priceNote: '按所选模型与分辨率计费（fast 极速 / quality 高清以火山方舟控制台实时报价为准，记得在费用中心充值防 429）',
  },
  dashscope: {
    provider: 'dashscope',
    name: '阿里云百炼试穿（备选 · 不支持配饰/双上装）',
    modelHint: 'fast: aitryon / quality: aitryon-plus（仅限试穿；识衣请用 qwen-vl-plus）',
    consoleUrl: 'https://bailian.console.aliyun.com/',
    stepsSummary:
      '登录后进入「设置 → API-Key → 创建 API-Key」，复制粘贴到本页下方试穿输入框（如为站长部署服务端，则须单独配在环境变量 TRYON_DASHSCOPE_API_KEY，勿与识衣 DASHSCOPE_API_KEY 混用）。不支持同时叠加「上装+外套」或「配饰」槽位。',
    priceNote: '按所选模型/模式计费（Plus 高清版约 ¥0.50 / 张，标准版更低，以百炼控制台实时报价为准，记得在费用中心充值）',
  },
};

export function formatTryOnModelLabel(
  provider?: string | null,
  model?: string | null,
): string {
  const cleanProvider = (provider ?? '').trim().toLowerCase();
  const cleanModel = (model ?? '').trim();
  if (cleanProvider === 'mock') {
    return 'Mock 零费用试穿示意图';
  }
  if (cleanProvider === 'dashscope') {
    return cleanModel ? `阿里云百炼 ${cleanModel}` : '阿里云百炼试穿';
  }
  if (cleanProvider === 'volcengine') {
    return cleanModel ? `火山方舟 ${cleanModel}` : '火山方舟 Seedream';
  }
  return 'AI 试穿成片';
}

export function getTryOnProgressStage(elapsedMs: number): {
  step: 1 | 2 | 3;
  label: string;
  percent: number;
} {
  const safeElapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
  if (safeElapsed < 800) {
    return {
      step: 1,
      label: '1/3 压缩打包底座与单品',
      percent: Math.min(25, Math.max(8, Math.round((safeElapsed / 800) * 25))),
    };
  }
  if (safeElapsed < 12_000) {
    return {
      step: 2,
      label: '2/3 AI 匹配身材与面料褶皱',
      percent: Math.min(82, 25 + Math.round(((safeElapsed - 800) / 11_200) * 57)),
    };
  }
  return {
    step: 3,
    label: '3/3 精修光影并写入本机预览',
    percent: Math.min(95, 82 + Math.round(Math.min(1, (safeElapsed - 12_000) / 15_000) * 13)),
  };
}

export function formatTryOnTimingsTooltip(timings: TryOnTimings): string {
  const submitSegment =
    timings.upstreamSubmitMs > 0 ? `提交 ${timings.upstreamSubmitMs}ms · ` : '';
  return `校验 ${timings.parseAndValidateMs}ms · 预扣 ${timings.quotaReserveMs}ms · ${submitSegment}推理 ${(timings.upstreamInferMs / 1000).toFixed(1)}s · 解码 ${timings.resultDecodeMs}ms`;
}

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

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rightRotate(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/**
 * Pure-JS FIPS 180-4 SHA-256 fallback used when Web Crypto (`crypto.subtle`)
 * is unavailable in non-secure browser contexts (e.g., plain HTTP public IP before ICP/HTTPS).
 */
export function sha256HexFallback(bytes: Uint8Array): string {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const byteLen = bytes.length;
  const paddedLen = Math.ceil((byteLen + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes, 0);
  padded[byteLen] = 0x80;

  const bitLen = byteLen * 8;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 =
        rightRotate(w[i - 15], 7) ^ rightRotate(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 =
        rightRotate(w[i - 2], 17) ^ rightRotate(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('');
}

async function sha256Hex(text: string): Promise<string> {
  const encoded = new TextEncoder().encode(text);
  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof subtle.digest === 'function') {
    const digest = await subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return sha256HexFallback(encoded);
}

/**
 * Collision-resistant SHA-256 cache key for client-side try-on image compression caches.
 * Avoids keeping multi-MB raw Data URLs as Map keys while preventing truncation collisions.
 */
export async function computeCompactDataUrlCacheKey(dataUrl: string): Promise<string> {
  return sha256Hex(dataUrl);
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

  return sha256Hex(canonical);
}
