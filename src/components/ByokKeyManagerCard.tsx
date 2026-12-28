'use client';

import { useEffect, useState } from 'react';
import {
  API_ERROR_DIAGNOSIS_LIST,
  type TryOnByokProvider,
  type UserByokKeys,
  type VlmByokProvider,
  deleteUserByokKey,
  getUserByokKeys,
  maskApiKey,
  saveUserByokKey,
} from '@/lib/byok-store';
import { ACCOUNT_LIFECYCLE_CHANNEL, type AccountLifecycleMessage } from '@/lib/idb-media';

interface ByokKeyManagerCardProps {
  userId: string;
}

export function ByokKeyManagerCard({ userId }: ByokKeyManagerCardProps) {
  const [storedKeys, setStoredKeys] = useState<UserByokKeys>({ vlm: null, tryon: null });
  const [hydrated, setHydrated] = useState(false);

  const [vlmProvider, setVlmProvider] = useState<VlmByokProvider>('dashscope');
  const [vlmDraft, setVlmDraft] = useState('');
  const [vlmNotice, setVlmNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const [tryOnProvider, setTryOnProvider] = useState<TryOnByokProvider>('volcengine');
  const [tryOnDraft, setTryOnDraft] = useState('');
  const [tryOnNotice, setTryOnNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    const loaded = getUserByokKeys(userId);
    setStoredKeys(loaded);
    if (loaded.vlm) setVlmProvider(loaded.vlm.provider);
    if (loaded.tryon) setTryOnProvider(loaded.tryon.provider);
    setHydrated(true);

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(ACCOUNT_LIFECYCLE_CHANNEL);
        channel.onmessage = (event: MessageEvent<AccountLifecycleMessage>) => {
          const msg = event.data;
          if (msg && msg.userId === userId && msg.type === 'ACCOUNT_DESTROYED') {
            setStoredKeys({ vlm: null, tryon: null });
            setVlmDraft('');
            setTryOnDraft('');
          }
        };
      } catch {
        channel = null;
      }
    }
    return () => {
      channel?.close();
    };
  }, [userId]);

  function handleSaveVlm() {
    setVlmNotice(null);
    const res = saveUserByokKey(userId, 'vlm', vlmProvider, vlmDraft);
    if (!res.ok) {
      setVlmNotice({ tone: 'err', text: res.message });
      return;
    }
    setStoredKeys(res.keys);
    setVlmDraft('');
    setVlmNotice({ tone: 'ok', text: '已保存识衣 Key（仅存当前浏览器本地，服务端零落库）。' });
  }

  function handleDeleteVlm() {
    const res = deleteUserByokKey(userId, 'vlm');
    setStoredKeys(res.keys);
    setVlmDraft('');
    setVlmNotice(
      res.ok
        ? { tone: 'ok', text: '已删除个人识衣 Key，后续将不再调用该密钥。' }
        : { tone: 'err', text: res.message },
    );
  }

  function handleSaveTryOn() {
    setTryOnNotice(null);
    const res = saveUserByokKey(userId, 'tryon', tryOnProvider, tryOnDraft);
    if (!res.ok) {
      setTryOnNotice({ tone: 'err', text: res.message });
      return;
    }
    setStoredKeys(res.keys);
    setTryOnDraft('');
    setTryOnNotice({
      tone: 'ok',
      text: '已保存试穿 Key（仅存当前浏览器本地）。今日免费 3 次用完后将自动使用此 Key 计费，删除后立即停止调用。',
    });
  }

  function handleDeleteTryOn() {
    const res = deleteUserByokKey(userId, 'tryon');
    setStoredKeys(res.keys);
    setTryOnDraft('');
    setTryOnNotice(
      res.ok
        ? { tone: 'ok', text: '已删除个人试穿 Key，超过每日 3 次后将不再自动调用。' }
        : { tone: 'err', text: res.message },
    );
  }

  return (
    <section
      id="byok-key-manager"
      className="rounded-3xl border border-zinc-200 bg-white p-6 shadow-xs sm:p-8"
    >
      <div className="space-y-1.5 border-b border-zinc-100 pb-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-lg font-bold text-zinc-900">
            个人 API 密钥管理（仅存本机浏览器 · 绝不落库）
          </h2>
          <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-900">
            零服务端保存
          </span>
        </div>
        <p className="text-xs leading-relaxed text-zinc-600">
          每天固定 <strong>3 次免费试穿额度</strong>（北京时间 00:00 重置）。额度内始终优先走平台免费额度；
          <strong>超过 3 次后</strong>，若此处已保存个人试穿 Key，则自动携带你的 Key 计费调用；
          一旦<strong>点击删除</strong>，之后绝不再调用。一键销毁账号时会自动清空本机密钥。
        </p>
      </div>

      {/* Clear provider-role separation banner */}
      <div className="mt-4 grid gap-3 rounded-2xl border border-amber-200 bg-amber-50/70 p-4 text-xs sm:grid-cols-2">
        <div className="space-y-1">
          <div className="font-bold text-amber-950">识衣 / 尺码表 OCR 通道（文字与结构识别）</div>
          <p className="text-amber-900">
            推荐 <strong>阿里云百炼 `qwen-vl-plus`</strong>（服务端环境变量
            <code className="mx-1 rounded bg-white/80 px-1 py-0.5 text-[11px]">DASHSCOPE_API_KEY</code>
            ），或免费备选智谱 `glm-4v-flash`（
            <code className="mx-1 rounded bg-white/80 px-1 py-0.5 text-[11px]">ZHIPU_API_KEY</code>
            ）。普通用户直接填入本页第 1 栏即可（仅存本机浏览器）。
          </p>
        </div>
        <div className="space-y-1">
          <div className="font-bold text-amber-950">试穿生图 / 叠穿通道（图片合成）</div>
          <p className="text-amber-900">
            推荐 <strong>火山方舟 `doubao-seedream-5-0-pro-260628`</strong>（
            <code className="rounded bg-white/80 px-1 py-0.5 text-[11px]">TRYON_VOLCENGINE_API_KEY</code>
            ）；备选阿里云百炼 `aitryon-plus`（
            <code className="rounded bg-white/80 px-1 py-0.5 text-[11px]">TRYON_DASHSCOPE_API_KEY</code>
            ，不支持双上装/配饰）。
          </p>
        </div>
      </div>

      {/* Two isolated key input cards */}
      <div className="mt-5 grid gap-4 md:grid-cols-2">
        {/* VLM key card */}
        <div className="flex flex-col space-y-3 rounded-2xl border border-zinc-200 bg-zinc-50/60 p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-zinc-900">1. 个人识衣 / 尺码表 OCR Key</h3>
              <p className="text-[11px] text-zinc-500">仅用于识衣与尺码表识别，绝不用于试穿</p>
            </div>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                hydrated && storedKeys.vlm
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-zinc-200 text-zinc-600'
              }`}
            >
              {hydrated && storedKeys.vlm ? '已配置' : '未配置'}
            </span>
          </div>

          {hydrated && storedKeys.vlm ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs">
              <div className="min-w-0">
                <div className="font-semibold text-zinc-800">
                  {storedKeys.vlm.provider === 'dashscope'
                    ? '阿里云百炼（qwen-vl-plus）'
                    : '智谱 AI（glm-4v-flash）'}
                </div>
                <div className="font-mono text-[11px] text-zinc-500">
                  {maskApiKey(storedKeys.vlm.apiKey)}
                </div>
              </div>
              <button
                type="button"
                onClick={handleDeleteVlm}
                className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-100"
              >
                删除密钥
              </button>
            </div>
          ) : null}

          <label className="block space-y-1 text-xs">
            <span className="font-medium text-zinc-700">选择识衣模型通道</span>
            <select
              value={vlmProvider}
              onChange={(e) => setVlmProvider(e.target.value as VlmByokProvider)}
              className="w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-2 text-xs text-zinc-900"
            >
              <option value="dashscope">阿里云百炼 qwen-vl-plus（推荐 · 识衣 OCR）</option>
              <option value="zhipu">智谱 GLM-4V-Flash（免费备选）</option>
            </select>
          </label>

          <label className="block space-y-1 text-xs">
            <span className="font-medium text-zinc-700">粘贴新识衣 API Key</span>
            <input
              type="password"
              value={vlmDraft}
              onChange={(e) => setVlmDraft(e.target.value)}
              autoComplete="off"
              placeholder="sk-...（仅存当前浏览器 localStorage）"
              className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-900"
            />
          </label>

          <button
            type="button"
            onClick={handleSaveVlm}
            disabled={!vlmDraft.trim()}
            className="rounded-xl bg-zinc-900 py-2 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-40"
          >
            保存 / 更新识衣 Key
          </button>

          {vlmNotice ? (
            <p
              className={`text-[11px] ${
                vlmNotice.tone === 'ok' ? 'text-emerald-700' : 'text-red-600'
              }`}
            >
              {vlmNotice.text}
            </p>
          ) : null}
        </div>

        {/* Try-on key card */}
        <div className="flex flex-col space-y-3 rounded-2xl border border-orange-200 bg-orange-50/30 p-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-zinc-900">2. 个人试穿生图 / 叠穿 Key</h3>
              <p className="text-[11px] text-zinc-500">
                每日免费 3 次用完后自动调用；与识衣 Key 彻底分离
              </p>
            </div>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                hydrated && storedKeys.tryon
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-zinc-200 text-zinc-600'
              }`}
            >
              {hydrated && storedKeys.tryon ? '已配置' : '未配置'}
            </span>
          </div>

          {hydrated && storedKeys.tryon ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs">
              <div className="min-w-0">
                <div className="font-semibold text-zinc-800">
                  {storedKeys.tryon.provider === 'volcengine'
                    ? '火山方舟（doubao-seedream-5-0-pro-260628）'
                    : '阿里云百炼（aitryon-plus 备选）'}
                </div>
                <div className="font-mono text-[11px] text-zinc-500">
                  {maskApiKey(storedKeys.tryon.apiKey)}
                </div>
              </div>
              <button
                type="button"
                onClick={handleDeleteTryOn}
                className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-100"
              >
                删除密钥
              </button>
            </div>
          ) : null}

          <label className="block space-y-1 text-xs">
            <span className="font-medium text-zinc-700">选择试穿模型通道</span>
            <select
              value={tryOnProvider}
              onChange={(e) => setTryOnProvider(e.target.value as TryOnByokProvider)}
              className="w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-2 text-xs text-zinc-900"
            >
              <option value="volcengine">
                火山方舟 doubao-seedream-5-0-pro-260628（推荐 · 支持叠穿/配饰）
              </option>
              <option value="dashscope">
                阿里云百炼 aitryon-plus（备选 · 不支持双上装/配饰）
              </option>
            </select>
          </label>

          <label className="block space-y-1 text-xs">
            <span className="font-medium text-zinc-700">粘贴新试穿 API Key</span>
            <input
              type="password"
              value={tryOnDraft}
              onChange={(e) => setTryOnDraft(e.target.value)}
              autoComplete="off"
              placeholder="粘贴对应试穿 Key（勿与识衣 Key 混填）"
              className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-xs text-zinc-900"
            />
          </label>

          <button
            type="button"
            onClick={handleSaveTryOn}
            disabled={!tryOnDraft.trim()}
            className="rounded-xl bg-orange-600 py-2 text-xs font-semibold text-white hover:bg-orange-700 disabled:opacity-40"
          >
            保存 / 更新试穿 Key
          </button>

          {tryOnNotice ? (
            <p
              className={`text-[11px] ${
                tryOnNotice.tone === 'ok' ? 'text-emerald-700' : 'text-red-600'
              }`}
            >
              {tryOnNotice.text}
            </p>
          ) : null}
        </div>
      </div>

      {/* Visual setup flowcharts */}
      <div className="mt-7 space-y-4 border-t border-zinc-100 pt-5">
        <h3 className="text-sm font-bold text-zinc-900">
          配置流程图：如何开通模型、获取独立 Key 与充值余额
        </h3>

        {/* Flowchart A: Volcengine recommended try-on */}
        <div className="rounded-2xl border border-zinc-200 bg-zinc-50/70 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-zinc-900">
              路线 A（推荐 · 试穿生图/叠穿）：火山方舟 `doubao-seedream-5-0-pro-260628`
            </span>
            <a
              href="https://console.volcengine.com/ark"
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-orange-700 underline"
            >
              打开火山方舟控制台 →
            </a>
          </div>
          <div className="grid gap-2 text-[11px] sm:grid-cols-4">
            <div className="rounded-xl border border-zinc-200 bg-white p-2.5">
              <div className="font-bold text-zinc-800">① 实名登录</div>
              <p className="mt-1 text-zinc-600">登录火山引擎并完成个人实名认证。</p>
            </div>
            <div className="rounded-xl border border-orange-200 bg-orange-50/60 p-2.5">
              <div className="font-bold text-orange-900">② 开通对应模型</div>
              <p className="mt-1 text-orange-800">
                进入模型广场开通 Doubao-Seedream 5.0 Pro。
                <strong>小技巧：可直接问火山方舟网页里的 AI 助手「帮我开通 Seedream 模型」</strong>。
              </p>
            </div>
            <div className="rounded-xl border border-zinc-200 bg-white p-2.5">
              <div className="font-bold text-zinc-800">③ 创建 API Key</div>
              <p className="mt-1 text-zinc-600">
                进入「API Key 管理 → 新建」，复制到上方<strong>第 2 栏（试穿 Key）</strong>。
              </p>
            </div>
            <div className="rounded-xl border border-zinc-200 bg-white p-2.5">
              <div className="font-bold text-zinc-800">④ 充值防 429 停服</div>
              <p className="mt-1 text-zinc-600">
                前往「
                <a
                  href="https://console.volcengine.com/finance/fund/recharge"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-orange-700 underline"
                >
                  火山引擎费用中心
                </a>
                」保持余额充足。
              </p>
            </div>
          </div>
        </div>

        {/* Flowchart B: DashScope VLM + optional aitryon-plus */}
        <div className="rounded-2xl border border-zinc-200 bg-zinc-50/70 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-zinc-900">
              路线 B（识衣 OCR 推荐 / 试穿备选）：阿里云百炼（DashScope）
            </span>
            <a
              href="https://bailian.console.aliyun.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-orange-700 underline"
            >
              打开阿里云百炼控制台 →
            </a>
          </div>
          <div className="grid gap-2 text-[11px] sm:grid-cols-4">
            <div className="rounded-xl border border-zinc-200 bg-white p-2.5">
              <div className="font-bold text-zinc-800">① 开通百炼服务</div>
              <p className="mt-1 text-zinc-600">登录阿里云百炼并开通模型服务（如 `qwen-vl-plus`）。</p>
            </div>
            <div className="rounded-xl border border-zinc-200 bg-white p-2.5">
              <div className="font-bold text-zinc-800">② 生成并区分 Key</div>
              <p className="mt-1 text-zinc-600">
                进入「设置 → API-Key → 创建」。识衣百炼填<strong>第 1 栏</strong>（服务端变量 `DASHSCOPE_API_KEY`；智谱为 `ZHIPU_API_KEY`）。
              </p>
            </div>
            <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-2.5">
              <div className="font-bold text-amber-950">③ 若用于试穿（备选）</div>
              <p className="mt-1 text-amber-900">
                需单独填到<strong>第 2 栏</strong>（`TRYON_DASHSCOPE_API_KEY`），且
                <strong>不支持双上装/配饰</strong>叠加。
              </p>
            </div>
            <div className="rounded-xl border border-zinc-200 bg-white p-2.5">
              <div className="font-bold text-zinc-800">④ 充值防欠费报错</div>
              <p className="mt-1 text-zinc-600">
                前往「
                <a
                  href="https://billing-cost.console.aliyun.com/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-orange-700 underline"
                >
                  阿里云费用与成本
                </a>
                」充值余额或查账单。
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Error diagnosis reference table */}
      <div className="mt-6 space-y-2.5 border-t border-zinc-100 pt-5">
        <h3 className="text-sm font-bold text-zinc-900">调用模型失败常见原因与排查表</h3>
        <div className="overflow-x-auto rounded-xl border border-zinc-200">
          <table className="w-full min-w-[560px] text-left text-xs">
            <thead className="bg-zinc-50 text-[11px] font-semibold text-zinc-600">
              <tr>
                <th className="px-3 py-2">状态码 / 错误码</th>
                <th className="px-3 py-2">可能原因</th>
                <th className="px-3 py-2">怎么解决</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 text-[11px]">
              {API_ERROR_DIAGNOSIS_LIST.map((row) => (
                <tr key={row.code} className="bg-white">
                  <td className="px-3 py-2 font-mono font-semibold text-zinc-900">{row.code}</td>
                  <td className="px-3 py-2 text-zinc-700">
                    <div className="font-semibold text-zinc-800">{row.title}</div>
                    <div className="text-zinc-500">{row.reason}</div>
                  </td>
                  <td className="px-3 py-2 text-zinc-600">{row.fix}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
