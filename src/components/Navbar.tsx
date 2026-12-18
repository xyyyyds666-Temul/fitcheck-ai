'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { PublicUser } from '@/lib/auth';

interface NavbarProps {
  user: PublicUser | null;
}

export function Navbar({ user }: NavbarProps) {
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
      router.push('/auth');
      router.refresh();
    } catch {
      router.push('/auth');
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <header className="sticky top-0 z-30 border-b border-zinc-200/80 bg-[#faf8f5]/90 backdrop-blur-md">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
        <div className="flex items-center gap-6">
          <Link href="/" className="flex items-center gap-2.5 text-zinc-900">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-zinc-900 text-xs font-bold tracking-wider text-amber-50">
              FC
            </span>
            <div>
              <span className="text-base font-bold tracking-tight">FitCheck AI</span>
              <span className="ml-2 hidden rounded-full border border-zinc-300 px-2 py-0.5 text-[11px] font-medium text-zinc-600 sm:inline-block">
                跨平台穿搭避雷台
              </span>
            </div>
          </Link>

          <nav className="flex items-center gap-4 text-xs font-medium text-zinc-600 sm:gap-5 sm:text-sm">
            <Link href="/" className="transition hover:text-zinc-950">
              穿搭工作台
            </Link>
            <Link href="/profile" className="transition hover:text-zinc-950">
              身材与衣橱记忆
            </Link>
            <span className="hidden cursor-not-allowed text-zinc-400 md:inline" title="Day 6 开放">
              跨平台 PK 擂台
            </span>
          </nav>
        </div>

        <div className="flex items-center gap-2.5 sm:gap-3">
          {user ? (
            <>
              <div
                className="flex items-center gap-1.5 rounded-full border border-amber-300/80 bg-amber-50 px-3 py-1 text-xs font-medium text-amber-950"
                title="尺码与毒舌避雷体检永久免费；试穿生图按次消耗免费额度"
              >
                <span>免费试穿额度</span>
                <strong className="font-bold text-orange-700">{user.freeTryOnCredits} 次</strong>
              </div>
              <span className="hidden text-sm font-medium text-zinc-700 sm:inline">
                {user.username}
              </span>
              <button
                type="button"
                onClick={handleLogout}
                disabled={loggingOut}
                className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition hover:border-zinc-400 hover:bg-zinc-50 disabled:opacity-50"
              >
                {loggingOut ? '退出中...' : '退出'}
              </button>
            </>
          ) : (
            <Link
              href="/auth"
              className="rounded-lg bg-zinc-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-zinc-800"
            >
              登录 / 注册领 3 次免费试穿
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}
