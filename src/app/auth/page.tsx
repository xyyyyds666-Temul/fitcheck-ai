'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

type AuthMode = 'login' | 'register';

export default function AuthPage() {
  const router = useRouter();
  const [mode, setMode] = useState<AuthMode>('register');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [destroyedNotice, setDestroyedNotice] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('destroyed') === '1') {
      setDestroyedNotice(true);
    }
  }, []);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setErrorMsg(null);
    setSubmitting(true);

    const endpoint = mode === 'register' ? '/api/auth/register' : '/api/auth/login';
    const payload =
      mode === 'register'
        ? { username, email, password }
        : { identifier, password };

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await response.json().catch(() => ({}))) as { message?: string };
      if (!response.ok) {
        setErrorMsg(data.message ?? '请求失败，请检查输入后重试');
        return;
      }
      router.push('/');
      router.refresh();
    } catch {
      setErrorMsg('网络连接异常，请确认本地服务正常运行');
    } finally {
      setSubmitting(false);
    }
  }

  let submitLabel = '登录进入工作台';
  if (submitting) {
    submitLabel = '提交中...';
  } else if (mode === 'register') {
    submitLabel = '立即创建账号并进入工作台';
  }

  return (
    <div className="mx-auto grid max-w-4xl gap-8 py-6 md:grid-cols-12 md:items-center">
      <section className="space-y-4 md:col-span-6">
        <span className="inline-block rounded-full border border-orange-300 bg-orange-50 px-3 py-1 text-xs font-semibold text-orange-800">
          跨全网网购避雷 · 个人长期穿搭记忆
        </span>
        <h1 className="text-2xl font-bold tracking-tight text-zinc-900 sm:text-3xl">
          先用 AI 毒舌拔草，再给真正心动的衣服试穿对比
        </h1>
        <p className="text-sm leading-relaxed text-zinc-600">
          注册个人账号即可建立你的专属身材与常穿衣橱记忆库。逛淘宝、拼多多、小红书、抖音时随手截图，免费测尺码与面料雷区。
        </p>

        <ul className="space-y-2.5 pt-2 text-xs text-zinc-700">
          <li className="flex items-start gap-2">
            <span className="mt-0.5 font-bold text-orange-700">01</span>
            <span>
              <strong>尺码测算 & 毒舌避雷永久免费</strong>：基于国内直连多模态模型与数学尺码公式客观劝退。
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="mt-0.5 font-bold text-orange-700">02</span>
            <span>
              <strong>新账号立享 3 次免费试穿生图</strong>：支持单品上身与槽位叠穿，用完可填自带 API Key 零成本续用。
            </span>
          </li>
          <li className="flex items-start gap-2">
            <span className="mt-0.5 font-bold text-orange-700">03</span>
            <span>
              <strong>隐私分级保护</strong>：支持零照片数字素体 / 本地自动遮脸 / 原图仅存本机浏览器，支持一键彻底销毁。
            </span>
          </li>
        </ul>
      </section>

      <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm sm:p-8 md:col-span-6">
        {destroyedNotice ? (
          <div
            role="status"
            className="mb-5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-900"
          >
            该账号在本机浏览器的隐私照片缓存与服务端全部记录均已核验销毁归零。你可以随时重新注册新账号。
          </div>
        ) : null}

        <div className="mb-6 grid grid-cols-2 rounded-xl bg-zinc-100 p-1 text-xs font-semibold">
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setErrorMsg(null);
            }}
            className={`rounded-lg py-2 transition ${
              mode === 'register' ? 'bg-white text-zinc-900 shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
            }`}
          >
            新用户注册（赠 3 次试穿）
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setErrorMsg(null);
            }}
            className={`rounded-lg py-2 transition ${
              mode === 'login' ? 'bg-white text-zinc-900 shadow-xs' : 'text-zinc-600 hover:text-zinc-900'
            }`}
          >
            已有账号登录
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'register' ? (
            <>
              <div>
                <label htmlFor="username" className="mb-1 block text-xs font-medium text-zinc-700">
                  用户名（2~24 位中英文或数字）
                </label>
                <input
                  id="username"
                  type="text"
                  required
                  minLength={2}
                  maxLength={24}
                  value={username}
                  onChange={e => setUsername(e.target.value)}
                  placeholder="例如：穿搭小能手"
                  className="w-full rounded-xl border border-zinc-300 px-3.5 py-2.5 text-sm outline-none transition focus:border-zinc-900"
                />
              </div>

              <div>
                <label htmlFor="email" className="mb-1 block text-xs font-medium text-zinc-700">
                  邮箱地址
                </label>
                <input
                  id="email"
                  type="email"
                  required
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full rounded-xl border border-zinc-300 px-3.5 py-2.5 text-sm outline-none transition focus:border-zinc-900"
                />
              </div>
            </>
          ) : (
            <div>
              <label htmlFor="identifier" className="mb-1 block text-xs font-medium text-zinc-700">
                用户名或邮箱
              </label>
              <input
                id="identifier"
                type="text"
                required
                value={identifier}
                onChange={e => setIdentifier(e.target.value)}
                placeholder="输入注册时的用户名或邮箱"
                className="w-full rounded-xl border border-zinc-300 px-3.5 py-2.5 text-sm outline-none transition focus:border-zinc-900"
              />
            </div>
          )}

          <div>
            <label htmlFor="password" className="mb-1 block text-xs font-medium text-zinc-700">
              登录密码（至少 8 位）
            </label>
            <input
              id="password"
              type="password"
              required
              minLength={8}
              maxLength={128}
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder="请输入至少 8 位密码"
              className="w-full rounded-xl border border-zinc-300 px-3.5 py-2.5 text-sm outline-none transition focus:border-zinc-900"
            />
          </div>

          {errorMsg ? (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700"
            >
              {errorMsg}
            </div>
          ) : null}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-xl bg-zinc-900 py-2.5 text-sm font-semibold text-white transition hover:bg-zinc-800 disabled:opacity-50"
          >
            {submitLabel}
          </button>
        </form>
      </section>
    </div>
  );
}
