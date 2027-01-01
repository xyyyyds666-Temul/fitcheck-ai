'use client';

import Link, { useLinkStatus } from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { performVerifiedLogout } from '@/lib/analyze-shared';
import type { PublicUser } from '@/lib/auth';
import { reconcileLocalAvatarWithPrivacyMode } from '@/lib/idb-media';

const NAV_ITEMS = [
  { href: '/', label: '穿搭工作台' },
  { href: '/profile', label: '身材与衣橱记忆' },
  { href: '/compare', label: '跨平台 PK 擂台' },
  { href: '/keys', label: '个人 API 密钥' },
] as const;

function NavLinkPendingIndicator() {
  const { pending } = useLinkStatus();
  return (
    <span
      aria-hidden="true"
      className={`ml-1 inline-block h-1.5 w-1.5 rounded-full bg-current transition-opacity duration-150 ${
        pending ? 'animate-pulse opacity-60 delay-100' : 'opacity-0'
      }`}
    />
  );
}

interface NavbarProps {
  user: PublicUser | null;
  initialDailyCredits?: number | null;
}

export function Navbar({ user, initialDailyCredits = null }: NavbarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [liveDailyCredits, setLiveDailyCredits] = useState<number | null>(initialDailyCredits);

  const userId = user?.id ?? null;
  const userPrivacyMode = user?.privacyMode ?? null;

  useEffect(() => {
    if (!userId) {
      setLiveDailyCredits(null);
      return;
    }
    setLiveDailyCredits(initialDailyCredits);
    let cancelled = false;

    if (initialDailyCredits === null) {
      void fetch('/api/quota', { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { quota?: { dailyFreeTryOnRemaining?: number } } | null) => {
          if (!cancelled && typeof data?.quota?.dailyFreeTryOnRemaining === 'number') {
            setLiveDailyCredits(data.quota.dailyFreeTryOnRemaining);
          }
        })
        .catch(() => {});
    }

    function onQuotaUpdated(e: Event) {
      const detail = (e as CustomEvent<{ remaining?: number }>).detail;
      if (typeof detail?.remaining === 'number') {
        setLiveDailyCredits(detail.remaining);
      }
    }
    window.addEventListener('fitcheck:quota-updated', onQuotaUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener('fitcheck:quota-updated', onQuotaUpdated);
    };
  }, [userId, initialDailyCredits]);

  // Global cross-page recovery: if a privacy-tier downgrade (`L3 -> L1` or `L3 -> L2`) was interrupted
  // by tab close, refresh, or navigation to `/` before local cleanup finished, reconcile automatically on any page load.
  useEffect(() => {
    if (!userId || !userPrivacyMode) return;
    void reconcileLocalAvatarWithPrivacyMode(userId, userPrivacyMode).catch(() => {
      // Non-fatal here; `/profile` surfaces manual remediation controls if IndexedDB is locked by another tab.
    });
  }, [userId, userPrivacyMode]);

  let logoutButtonLabel = '退出';
  if (loggingOut) {
    logoutButtonLabel = '退出中...';
  } else if (logoutError) {
    logoutButtonLabel = '重试退出';
  }

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    setLogoutError(null);
    try {
      const outcome = await performVerifiedLogout();
      if (!outcome.ok) {
        setLogoutError(outcome.errorMessage ?? '退出登录失败，请点击重试');
        return;
      }
      router.push('/auth');
      router.refresh();
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <header className="sticky top-0 z-30 border-b border-zinc-200/80 bg-[#faf8f5]/90 backdrop-blur-md">
      <div className="mx-auto max-w-[1600px] px-3 py-2.5 sm:px-6 md:py-3.5">
        {/* Row 1: Brand + (Desktop Nav) + Quota & Auth */}
        <div className="flex items-center justify-between gap-2 md:gap-3">
          <div className="flex min-w-0 items-center gap-6 lg:gap-8">
            <Link
              href="/"
              aria-label="FitCheck AI 首页"
              className="flex shrink-0 items-center text-zinc-900"
            >
              <img
                src="/images/fitcheck-lace-title.png"
                alt="Fit Check"
                className="h-9 w-auto select-none object-contain mix-blend-multiply sm:h-11"
              />
            </Link>

            <nav
              aria-label="主导航"
              className="hidden items-center gap-4 text-sm font-medium text-zinc-600 md:flex lg:gap-6 lg:text-base"
            >
              {NAV_ITEMS.map((item) => {
                const isActive = pathname === item.href;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    prefetch={Boolean(user)}
                    aria-current={isActive ? 'page' : undefined}
                    className={`inline-flex items-center rounded-lg px-2 py-1 transition ${
                      isActive
                        ? 'bg-[#edf2f9] font-semibold text-[#3b5577]'
                        : 'hover:text-zinc-950'
                    }`}
                  >
                    {item.label}
                    <NavLinkPendingIndicator />
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5 md:gap-3">
            {user ? (
              <>
                <div
                  className="flex items-center gap-1 rounded-full border border-amber-300/80 bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-950 sm:gap-1.5 sm:px-3 sm:text-xs"
                  title="尺码与毒舌避雷体检永久免费；试穿生图按次消耗免费额度"
                >
                  <span className="hidden sm:inline">今日免费试穿</span>
                  <span className="sm:hidden">免费</span>
                  <strong className="font-bold text-orange-700">
                    {liveDailyCredits ?? '--'} 次
                  </strong>
                </div>
                <span className="hidden text-sm font-medium text-zinc-700 md:inline">
                  {user.username}
                </span>
                <button
                  type="button"
                  onClick={handleLogout}
                  disabled={loggingOut}
                  className="min-h-[34px] rounded-lg border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 transition hover:border-zinc-400 hover:bg-zinc-50 disabled:opacity-50 sm:px-3 sm:py-1.5"
                >
                  {logoutButtonLabel}
                </button>
              </>
            ) : (
              <Link
                href="/auth"
                className="min-h-[34px] inline-flex items-center rounded-lg bg-[#5c7da8] px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-[#4b6a94] sm:px-4 sm:py-2"
              >
                <span className="hidden sm:inline">登录 / 注册领 3 次免费试穿</span>
                <span className="sm:hidden">登录 / 注册</span>
              </Link>
            )}
          </div>
        </div>

        {/* Row 2 (Mobile < md): Horizontally scrollable single-line nav */}
        <nav
          aria-label="移动端主导航"
          className="no-scrollbar mt-2 flex items-center gap-1.5 overflow-x-auto whitespace-nowrap border-t border-zinc-200/70 pt-2 md:hidden"
        >
          {NAV_ITEMS.map((item) => {
            const isActive = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                prefetch={Boolean(user)}
                aria-current={isActive ? 'page' : undefined}
                className={`inline-flex min-h-[38px] shrink-0 items-center rounded-full px-3 text-xs font-medium transition ${
                  isActive
                    ? 'bg-[#5c7da8] font-semibold text-white shadow-xs'
                    : 'border border-zinc-200 bg-white/90 text-zinc-700 hover:border-zinc-300'
                }`}
              >
                {item.label}
                <NavLinkPendingIndicator />
              </Link>
            );
          })}
        </nav>
      </div>
      {user && logoutError ? (
        <div
          role="alert"
          className="border-t border-red-200 bg-red-50 px-4 py-2 text-center text-xs font-medium text-red-800"
        >
          {logoutError}
        </div>
      ) : null}
    </header>
  );
}
