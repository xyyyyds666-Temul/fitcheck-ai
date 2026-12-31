'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

type AuthMode = 'login' | 'register';

export default function AuthPage() {
  const router = useRouter();
  const [mode, setMode] = useState<AuthMode>('register');
  const [username, setUsername] = useState('');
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
        ? { username, password }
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
    submitLabel = '立即创建账号';
  }

  return (
    <div className="relative -my-6 min-h-[calc(100vh-112px)] w-full overflow-hidden bg-white">
      {/* Right-side magazine collage background (Image 3) blended softly into the white left panel */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 right-0 hidden w-[58%] md:flex md:items-center md:justify-end"
      >
        <img
          src="/images/auth-hero-outfits.jpg"
          alt=""
          className="h-full w-full object-contain object-right"
        />
        <div className="absolute inset-y-0 left-0 w-36 bg-gradient-to-r from-white via-white/60 to-transparent" />
      </div>

      {/* Left-aligned editorial branding + compact login/register form (nudged higher per Image 4) */}
      <div className="relative z-10 mx-auto flex min-h-[calc(100vh-112px)] max-w-6xl flex-col px-4 pb-8 pt-6 sm:px-10 sm:pb-10 sm:pt-7">
        <div className="inline-flex items-center">
          <img
            src="/images/fitcheck-lace-title.png"
            alt="Fit Check"
            className="h-14 w-auto max-w-[300px] select-none object-contain object-left mix-blend-multiply sm:h-16 sm:max-w-[340px]"
          />
        </div>

        <div className="mt-6 w-full max-w-[400px] sm:mt-11">
          <h1 className="text-[22px] font-bold tracking-tight text-zinc-900 sm:whitespace-nowrap sm:text-[30px]">
            帮你找到属于你的穿搭风格
          </h1>

          <section className="mt-5 rounded-2xl border border-zinc-200/90 bg-white/95 p-4 shadow-lg shadow-zinc-900/5 backdrop-blur-xs sm:mt-6 sm:p-6">
            {destroyedNotice ? (
              <div
                role="status"
                className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900"
              >
                该账号在本机浏览器的隐私照片缓存与服务端全部记录均已核验销毁归零。
              </div>
            ) : null}

            <div className="mb-5 grid grid-cols-2 rounded-xl bg-zinc-100 p-1 text-xs font-semibold">
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setErrorMsg(null);
                }}
                className={`rounded-lg py-2 transition ${
                  mode === 'register'
                    ? 'bg-white text-zinc-900 shadow-xs'
                    : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                新用户注册
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setErrorMsg(null);
                }}
                className={`rounded-lg py-2 transition ${
                  mode === 'login'
                    ? 'bg-white text-zinc-900 shadow-xs'
                    : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                已有账号登录
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3.5">
              {mode === 'register' ? (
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
                    className="w-full rounded-xl border border-zinc-300 bg-white px-3.5 py-2.5 text-sm outline-none transition focus:border-[#5c7da8]"
                  />
                </div>
              ) : (
                <div>
                  <label htmlFor="identifier" className="mb-1 block text-xs font-medium text-zinc-700">
                    用户名
                  </label>
                  <input
                    id="identifier"
                    type="text"
                    required
                    value={identifier}
                    onChange={e => setIdentifier(e.target.value)}
                    placeholder="输入注册时的用户名"
                    className="w-full rounded-xl border border-zinc-300 bg-white px-3.5 py-2.5 text-sm outline-none transition focus:border-[#5c7da8]"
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
                  className="w-full rounded-xl border border-zinc-300 bg-white px-3.5 py-2.5 text-sm outline-none transition focus:border-[#5c7da8]"
                />
              </div>

              {errorMsg ? (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700"
                >
                  {errorMsg}
                </div>
              ) : null}

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-full bg-[#5c7da8] py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-[#4b6a94] disabled:opacity-50"
              >
                {submitLabel}
              </button>
            </form>
          </section>
        </div>
      </div>
    </div>
  );
}
