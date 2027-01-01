export type VlmByokProvider = 'dashscope' | 'zhipu';
export type TryOnByokProvider = 'volcengine';

export interface StoredByokEntry<P extends string> {
  provider: P;
  apiKey: string;
  updatedAt: string;
}

export interface UserByokKeys {
  vlm: StoredByokEntry<VlmByokProvider> | null;
  tryon: StoredByokEntry<TryOnByokProvider> | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function buildUserByokStorageKey(userId: string): string {
  return `fitcheck:${userId}:byok-keys`;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // Ignore restricted privacy environments.
  }
  return null;
}

export function maskApiKey(rawKey: string | null | undefined): string {
  const cleaned = (rawKey ?? '').trim();
  if (!cleaned) return '';
  if (cleaned.length <= 8) return '****';
  if (cleaned.length <= 12) return `****${cleaned.slice(-4)}`;
  return `${cleaned.slice(0, 4)}****${cleaned.slice(-4)}`;
}

function sanitizeKeyString(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim();
  if (!cleaned || cleaned.length < 8 || cleaned.length > 256 || /\s/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function getUserByokKeys(
  userId: string,
  storage: StorageLike | null = getDefaultStorage(),
): UserByokKeys {
  if (!userId || !storage) return { vlm: null, tryon: null };
  try {
    const raw = storage.getItem(buildUserByokStorageKey(userId));
    if (!raw) return { vlm: null, tryon: null };
    const parsed = JSON.parse(raw) as {
      vlm?: { provider?: unknown; apiKey?: unknown; updatedAt?: unknown };
      tryon?: { provider?: unknown; apiKey?: unknown; updatedAt?: unknown };
    };

    let vlm: StoredByokEntry<VlmByokProvider> | null = null;
    if (
      parsed?.vlm &&
      (parsed.vlm.provider === 'dashscope' || parsed.vlm.provider === 'zhipu')
    ) {
      const apiKey = sanitizeKeyString(parsed.vlm.apiKey);
      if (apiKey) {
        vlm = {
          provider: parsed.vlm.provider,
          apiKey,
          updatedAt:
            typeof parsed.vlm.updatedAt === 'string'
              ? parsed.vlm.updatedAt
              : new Date().toISOString(),
        };
      }
    }

    let tryon: StoredByokEntry<TryOnByokProvider> | null = null;
    if (parsed?.tryon && parsed.tryon.provider === 'volcengine') {
      const apiKey = sanitizeKeyString(parsed.tryon.apiKey);
      if (apiKey) {
        tryon = {
          provider: 'volcengine',
          apiKey,
          updatedAt:
            typeof parsed.tryon.updatedAt === 'string'
              ? parsed.tryon.updatedAt
              : new Date().toISOString(),
        };
      }
    }

    return { vlm, tryon };
  } catch {
    return { vlm: null, tryon: null };
  }
}

export function saveUserByokKey(
  userId: string,
  channel: 'vlm' | 'tryon',
  provider: VlmByokProvider | TryOnByokProvider,
  rawApiKey: string,
  storage: StorageLike | null = getDefaultStorage(),
): { ok: true; keys: UserByokKeys } | { ok: false; message: string } {
  if (!userId || !storage) {
    return { ok: false, message: '当前浏览器不支持本地存储，无法保存个人 API Key' };
  }
  const apiKey = sanitizeKeyString(rawApiKey);
  if (!apiKey) {
    return { ok: false, message: 'API Key 格式无效（需 8~256 位且不能包含空格）' };
  }

  const current = getUserByokKeys(userId, storage);
  const now = new Date().toISOString();
  let next: UserByokKeys;

  if (channel === 'vlm') {
    if (provider !== 'dashscope' && provider !== 'zhipu') {
      return { ok: false, message: '识衣通道仅支持阿里云百炼（qwen-vl-plus）或智谱（glm-4v-flash）' };
    }
    next = {
      ...current,
      vlm: { provider, apiKey, updatedAt: now },
    };
  } else {
    if (provider !== 'volcengine') {
      return {
        ok: false,
        message: '试穿生图通道仅支持火山方舟（Seedream 系列），阿里云百炼仅用于识衣 OCR',
      };
    }
    next = {
      ...current,
      tryon: { provider: 'volcengine', apiKey, updatedAt: now },
    };
  }

  try {
    storage.setItem(buildUserByokStorageKey(userId), JSON.stringify(next));
    return { ok: true, keys: next };
  } catch {
    return { ok: false, message: '浏览器本地存储写入失败，请检查隐私模式或存储空间' };
  }
}

export function deleteUserByokKey(
  userId: string,
  channel: 'vlm' | 'tryon',
  storage: StorageLike | null = getDefaultStorage(),
): { ok: true; keys: UserByokKeys } | { ok: false; keys: UserByokKeys; message: string } {
  if (!userId || !storage) {
    return {
      ok: false,
      keys: { vlm: null, tryon: null },
      message: '当前浏览器不支持本地存储，未能确认删除密钥',
    };
  }
  const current = getUserByokKeys(userId, storage);
  const next: UserByokKeys = {
    vlm: channel === 'vlm' ? null : current.vlm,
    tryon: channel === 'tryon' ? null : current.tryon,
  };
  try {
    if (!next.vlm && !next.tryon) {
      storage.removeItem(buildUserByokStorageKey(userId));
    } else {
      storage.setItem(buildUserByokStorageKey(userId), JSON.stringify(next));
    }
    return { ok: true, keys: next };
  } catch {
    return {
      ok: false,
      keys: current,
      message: '浏览器本地存储删除失败，旧密钥可能仍残留，请检查隐私模式或清理站点数据',
    };
  }
}

export function clearAllUserByokKeys(
  userId: string,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!userId || !storage) return;
  try {
    storage.removeItem(buildUserByokStorageKey(userId));
  } catch {
    // Ignore storage access errors.
  }
}

export interface ErrorDiagnosisItem {
  code: string;
  title: string;
  reason: string;
  fix: string;
}

export const API_ERROR_DIAGNOSIS_LIST: readonly ErrorDiagnosisItem[] = [
  {
    code: '401 / UPSTREAM_AUTH_FAILED',
    title: 'Key 无效、登录失效或鉴权失败',
    reason: 'API Key 填错、已过期/删除、还没在控制台开通对应模型，或当前账号登录已过期。',
    fix: '核对 Key 是否复制完整、没有多余空格；火山方舟可直接问页面右下角 AI 助手帮你开通模型。',
  },
  {
    code: '402 / DAILY_FREE_TRYON_CREDITS_EXHAUSTED',
    title: '今日免费 3 次额度已用完',
    reason: '当前账号北京时间自然日免费试穿次数已用尽，且当前未自动使用有效的个人试穿 Key。',
    fix: '前往「个人 API 密钥管理」填入你的试穿 Key（或等明天北京时间 00:00 自动重置）。',
  },
  {
    code: '429 / LIVE_TRYON_DAILY_CAP_REACHED',
    title: '平台今日公共实模试穿已达保护上限',
    reason: '所有用户共用的平台日上限已用满（并非你的个人账户余额问题）。',
    fix: '请在「个人 API 密钥管理」填入你的个人试穿 Key 继续，或等明天北京时间 00:00 重置。',
  },
  {
    code: '429 / UPSTREAM_RATE_LIMITED',
    title: '请求限流或账户余额不足',
    reason: '上游账号触发 QPS 限流或欠费停服。',
    fix: '前往火山引擎/阿里云百炼费用中心确认余额充足，稍等几秒重试。',
  },
  {
    code: '400 / UNSUPPORTED_SLOT_FOR_PROVIDER',
    title: '百炼 aitryon 槽位限制',
    reason: '阿里云百炼 aitryon / aitryon-plus 暂不支持同时叠加「上装+外套」或「配饰」槽位。',
    fix: '建议试穿通道优先使用火山方舟（Seedream 系列，支持极速 Flash / 精修 Pro），或移除多余槽位后重试。',
  },
  {
    code: '503 / MISSING_TRYON_API_KEY',
    title: '试穿 Key 放错位置或未配置',
    reason: '试穿接口仅使用火山方舟 TRYON_VOLCENGINE_API_KEY，严禁复用识衣 Key。',
    fix: '确认在「个人 API 密钥」第 2 栏填写火山方舟试穿 Key，不要填到第 1 栏识衣 Key 里。',
  },
  {
    code: '400 / 403 / 500 / 502 / 504 参数或上游异常',
    title: '参数校验失败、上游接口异常或超时',
    reason: '可能是图片格式/尺寸不符、引用了无权使用的记录、上游审核拦截、服务端异常或网络超时。',
    fix: '换一张清晰正面的商品图/全身照重试；若持续报错请核对模型开通状态与账户余额。',
  },
] as const;

export function diagnoseVlmError(
  errorCode: string | number | null | undefined,
  httpStatus?: number | null,
): ErrorDiagnosisItem | null {
  const key = String(errorCode ?? '').toUpperCase();
  const status = typeof httpStatus === 'number' ? httpStatus : null;

  if (key.includes('MISSING_VLM_API_KEY')) {
    return {
      code: '503 / MISSING_VLM_API_KEY',
      title: '识衣 Key 未配置',
      reason: '当前识衣通道缺少有效的服务端或个人识衣 API Key（仅读取第 1 栏识衣 Key，不会复用试穿 Key）。',
      fix: '请前往「个人 API 密钥」第 1 栏填入阿里云百炼（qwen-vl-plus）或智谱（glm-4v-flash）Key。',
    };
  }
  if (key.includes('LIVE_VLM_DAILY_CAP_REACHED')) {
    return {
      code: '429 / LIVE_VLM_DAILY_CAP_REACHED',
      title: '平台今日公共识衣次数已达上限',
      reason: '所有用户共用的公共识衣日上限已用满（并非你的个人账户余额问题）。',
      fix: '请前往「个人 API 密钥」第 1 栏填入个人识衣 Key（qwen-vl-plus 或 glm-4v-flash），或等明天重置。',
    };
  }
  if (key.includes('LIVE_VLM_REFRESH_COOLDOWN') || key.includes('LIVE_VLM_RATE_LIMITED')) {
    return {
      code: `429 / ${key || 'RATE_LIMITED'}`,
      title: '识衣请求过于频繁',
      reason: '短时间内重复刷新同一张截图或触发了识衣频次保护。',
      fix: '请稍等几秒再试，不要连续点击强制重新识别。',
    };
  }
  return diagnoseTryOnError(errorCode, status);
}

export function diagnoseTryOnError(
  errorCode: string | number | null | undefined,
  httpStatus?: number | null,
  errorMessage?: string | null,
): ErrorDiagnosisItem | null {
  const key = String(errorCode ?? '').toUpperCase();
  const status = typeof httpStatus === 'number' ? httpStatus : null;
  const msg = String(errorMessage ?? '');
  const providerLabel = msg.includes('阿里云百炼')
    ? '阿里云百炼'
    : msg.includes('火山方舟')
      ? '火山方舟'
      : '上游试穿模型平台';
  const isBillingUncertain = /计费状态不确定|保守保留/.test(msg);
  const billingNote = isBillingUncertain
    ? '本次请求已进入上游处理，已按规则保守保留当日计数。'
    : '明确未计费的拒单会自动回滚每日免费额度。';

  if (/版权或品牌标识审核|PolicyViolation|copyright/i.test(msg)) {
    return {
      code: '400 / UPSTREAM_COPYRIGHT_BLOCKED',
      title: `触发${providerLabel}版权或品牌标识审核`,
      reason: `${providerLabel}判定当前生成画面可能涉及品牌 Logo、卡通 IP、电商水印或版权模特图限制（并非 API Key 或数据库异常）。`,
      fix: `建议裁剪掉商品图角落水印、更换无明显品牌 Logo/IP 图案的单品，或换用个人自拍全身照后重试。${billingNote}`,
    };
  }
  if (
    /安全审核拦截|SensitiveContentDetected|PrivacyInformation|ContentFilter|DataInspectionFailed|inappropriate\s+content/i.test(
      msg,
    )
  ) {
    return {
      code: '400 / UPSTREAM_SAFETY_BLOCKED',
      title: `触发${providerLabel}内容或实人安全审核`,
      reason: `${providerLabel}对当前上传的人物全身照、商品图或生成画面触发了安全/实人隐私审核策略（并非 API Key 或数据库异常）。`,
      fix: `请更换一张清晰正面、着装常规的全身照或商品图后重试；若持续拦截可切换另一张人物底图测试。${billingNote}`,
    };
  }
  if (key.includes('UNSUPPORTED_SLOT_FOR_PROVIDER')) return API_ERROR_DIAGNOSIS_LIST[4];
  if (key.includes('MISSING_TRYON_API_KEY')) return API_ERROR_DIAGNOSIS_LIST[5];
  if (key.includes('LIVE_TRYON_DAILY_CAP_REACHED') || key.includes('DAILY_CAP')) {
    return API_ERROR_DIAGNOSIS_LIST[2];
  }
  if (
    key.includes('DAILY_FREE_TRYON_CREDITS_EXHAUSTED') ||
    key.includes('402') ||
    status === 402
  ) {
    return API_ERROR_DIAGNOSIS_LIST[1];
  }
  if (
    key.includes('UPSTREAM_AUTH_FAILED') ||
    key.includes('UNAUTHORIZED') ||
    key.includes('401') ||
    status === 401
  ) {
    return API_ERROR_DIAGNOSIS_LIST[0];
  }
  if (key.includes('GENERATION_IN_FLIGHT')) {
    return {
      code: 'GENERATION_IN_FLIGHT',
      title: '当前已有生成任务在进行中',
      reason: '同一账号同一时间仅允许 1 个进行中的生图请求，防止重复点击或并发触发多余扣费。',
      fix: '请等待当前图片生成完成后再发起下一次请求。',
    };
  }
  if (key.includes('RATE_LIMITED') || key.includes('429') || status === 429) {
    return API_ERROR_DIAGNOSIS_LIST[3];
  }
  if (key.includes('UPSTREAM_BAD_REQUEST') || msg.includes('拒绝了本次请求参数')) {
    return {
      code: '400 / UPSTREAM_BAD_REQUEST',
      title: '上游接口拒绝了本次请求参数',
      reason: `请直接查看上方红色报错中的${providerLabel}错误码、字段名与具体说明（${billingNote}）。`,
      fix: '根据上方具体字段提示检查模型开通状态或更换清晰正面的商品图/全身照后重试。',
    };
  }
  if (
    key.includes('INVALID_') ||
    key.includes('REQUIRED') ||
    key.includes('FORBIDDEN') ||
    key.includes('INTERNAL_ERROR') ||
    key.includes('UPSTREAM_') ||
    key.includes('TIMEOUT') ||
    key.includes('502') ||
    key.includes('504') ||
    (status !== null && status >= 400)
  ) {
    return API_ERROR_DIAGNOSIS_LIST[6];
  }
  return null;
}
