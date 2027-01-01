import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Navbar } from '@/components/Navbar';
import { getCurrentUser } from '@/lib/auth';
import { getCachedLiveQuotaSummary } from '@/lib/quota';
import './globals.css';

export const metadata: Metadata = {
  title: 'FitCheck AI — 跨平台个人穿搭避雷与试穿决策台',
  description: '国内全网截图上传，免费尺码精准测算、毒舌拔草避雷、现有衣橱百搭打分与隐私级虚拟试穿对比。',
};

function NavbarFallbackShell() {
  return (
    <header
      aria-hidden="true"
      className="sticky top-0 z-30 border-b border-zinc-200/80 bg-[#faf8f5]/90 backdrop-blur-md"
    >
      <div className="mx-auto max-w-[1600px] px-3 py-2.5 sm:px-6 md:py-3.5">
        <div className="flex items-center justify-between gap-2 md:gap-3">
          <div className="flex min-w-0 items-center gap-6 lg:gap-8">
            <img
              src="/images/fitcheck-lace-title.png"
              alt=""
              width={120}
              height={44}
              className="h-9 w-auto select-none object-contain mix-blend-multiply sm:h-11"
            />
          </div>
          <div className="h-[34px] w-28 animate-pulse rounded-full bg-zinc-200/60" />
        </div>
        <div className="mt-2 flex items-center gap-1.5 border-t border-zinc-200/70 pt-2 md:hidden">
          <div className="h-[38px] w-20 animate-pulse rounded-full bg-zinc-200/60" />
          <div className="h-[38px] w-24 animate-pulse rounded-full bg-zinc-200/60" />
          <div className="h-[38px] w-24 animate-pulse rounded-full bg-zinc-200/60" />
        </div>
      </div>
    </header>
  );
}

async function NavbarServer() {
  const user = await getCurrentUser();
  let initialDailyCredits: number | null = null;
  if (user) {
    try {
      const quota = await getCachedLiveQuotaSummary(user);
      initialDailyCredits = quota.dailyFreeTryOnRemaining;
    } catch {
      initialDailyCredits = null;
    }
  }
  return <Navbar user={user} initialDailyCredits={initialDailyCredits} />;
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className="min-h-screen flex flex-col">
        <Suspense fallback={<NavbarFallbackShell />}>
          <NavbarServer />
        </Suspense>
        <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-5 sm:px-6">{children}</main>
        <footer className="border-t border-zinc-200/80 py-5 text-center text-xs text-zinc-500">
          FitCheck AI · 个人原图仅存本机浏览器（零云端留存，绝不用于模型训练）
        </footer>
      </body>
    </html>
  );
}
