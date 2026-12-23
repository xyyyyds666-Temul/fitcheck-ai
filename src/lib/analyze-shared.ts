/**
 * Client-safe shared constants, pure state resolvers & UI helpers (no Prisma / node:crypto imports).
 */
export const PLATFORM_TAG_OPTIONS = [
  '淘宝',
  '天猫',
  '拼多多',
  '小红书',
  '抖音',
  '京东',
  '线下/其他',
] as const;

export type ClientSizeChartSource =
  | 'ocr_from_chart'
  | 'mock_from_chart'
  | 'chart_uploaded_unrecognized'
  | 'inferred_no_chart';

export interface WorkbenchSubmittedImagesSnapshot<TGarment, TChart> {
  garment: TGarment;
  sizeChart: TChart | null;
  skippedSizeChart: boolean;
}

/**
 * Resolves the exact garment + size-chart images to submit for regular vs. force-refresh requests:
 * - On `regular` submit, honors `skipSizeChart` (sending `sizeChart: null` even if a size-chart draft sits in memory).
 * - On `force_refresh` submit, if the user has NOT modified any image inputs since the last actual submission
 *   (`draftChangedSinceLastSubmit === false`), strictly replays `lastSubmitted` (preserving a skipped size chart as `null`
 *   so the composite SHA-256 fingerprint never mutates behind the user's back!).
 * - If the user explicitly removed, added, or replaced an image (`draftChangedSinceLastSubmit === true`),
 *   uses the updated current draft.
 */
export function resolveWorkbenchSubmissionImages<TGarment, TChart>(params: {
  mode: 'regular' | 'force_refresh';
  skipSizeChart?: boolean;
  currentGarment: TGarment | null;
  currentSizeChart: TChart | null;
  lastSubmitted: WorkbenchSubmittedImagesSnapshot<TGarment, TChart> | null;
  draftChangedSinceLastSubmit: boolean;
}): WorkbenchSubmittedImagesSnapshot<TGarment, TChart> | null {
  if (params.mode === 'force_refresh') {
    if (!params.draftChangedSinceLastSubmit && params.lastSubmitted) {
      return params.lastSubmitted;
    }
    if (!params.currentGarment) {
      return null;
    }
    return {
      garment: params.currentGarment,
      sizeChart: params.currentSizeChart,
      skippedSizeChart: params.currentSizeChart === null,
    };
  }

  if (!params.currentGarment) {
    return null;
  }
  const shouldSkip = Boolean(params.skipSizeChart) || params.currentSizeChart === null;
  return {
    garment: params.currentGarment,
    sizeChart: shouldSkip ? null : params.currentSizeChart,
    skippedSizeChart: shouldSkip,
  };
}

export interface SizeChartSourcePresentation {
  badgeLabel: string;
  badgeTone: 'emerald' | 'amber' | 'rose' | 'zinc';
  historyLabel: string;
  emptyNotice: string | null;
  mockBanner: string | null;
}

export function describeSizeChartSource(
  source: ClientSizeChartSource,
  rowCount: number,
): SizeChartSourcePresentation {
  if (source === 'ocr_from_chart') {
    return {
      badgeLabel: `尺码表 OCR 已提取 (${rowCount} 码)`,
      badgeTone: 'emerald',
      historyLabel: `OCR ${rowCount}码已提取`,
      emptyNotice: null,
      mockBanner: null,
    };
  }

  if (source === 'mock_from_chart') {
    return {
      badgeLabel: `Mock 模拟尺码模板 (${rowCount} 码 · 非真实 OCR)`,
      badgeTone: 'amber',
      historyLabel: `模拟模板 ${rowCount}码`,
      emptyNotice: null,
      mockBanner:
        '当前尺码数字来自本地 Mock 引擎内置演示模板，并非从你的截图中真实 OCR 提取；如需真实尺码解析请切换智谱 GLM-4V-Flash 或百炼通道。',
    };
  }

  if (source === 'chart_uploaded_unrecognized') {
    return {
      badgeLabel: '已传尺码图 · 未识别出有效尺码',
      badgeTone: 'rose',
      historyLabel: '已传尺码图未识别',
      emptyNotice:
        '本次已上传第二张附图，但未能识别出有效的结构化尺码行（sizeChartSource: chart_uploaded_unrecognized）。请确认截图中包含清晰的尺码数字表格后重新解析。',
      mockBanner: null,
    };
  }

  return {
    badgeLabel: '未上传尺码表 · 款式视觉推断',
    badgeTone: 'zinc',
    historyLabel: '未传尺码 · 款式推断',
    emptyNotice:
      '本次解析未上传商家尺码表（sizeChartSource: inferred_no_chart）。如需厘米级胸腰臀余量比对，可随时补充详情页尺码表截图重新解析。',
    mockBanner: null,
  };
}

export interface VerifiedLogoutResult {
  ok: boolean;
  errorMessage: string | null;
}

export async function performVerifiedLogout(
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<VerifiedLogoutResult> {
  let response: Response;
  try {
    response = await fetchImpl('/api/auth/logout', {
      method: 'POST',
      headers: { Accept: 'application/json' },
    });
  } catch {
    return {
      ok: false,
      errorMessage: '网络连接异常，未能确认退出登录，当前登录状态可能仍有效，请检查网络后重试',
    };
  }

  const payload = (await response.json().catch(() => null)) as
    | { ok?: boolean; message?: string }
    | null;

  if (!response.ok || (payload !== null && payload.ok === false)) {
    return {
      ok: false,
      errorMessage:
        payload?.message ??
        `退出请求未成功（HTTP ${response.status}），当前账号仍处于登录态，请点击退出重试`,
    };
  }

  return { ok: true, errorMessage: null };
}
