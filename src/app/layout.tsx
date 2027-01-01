import type { Metadata } from 'next';
import { Navbar } from '@/components/Navbar';
import { getCurrentUser } from '@/lib/auth';
import { getCachedLiveQuotaSummary } from '@/lib/quota';
import './globals.css';

export const metadata: Metadata = {
  title: 'FitCheck AI — 跨平台个人穿搭避雷与试穿决策台',
  description: '国内全网截图上传，免费尺码精准测算、毒舌拔草避雷、现有衣橱百搭打分与隐私级虚拟试穿对比。',
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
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

  return (
    <html lang="zh-CN">
      <body className="min-h-screen flex flex-col">
        <Navbar user={user} initialDailyCredits={initialDailyCredits} />
        <main className="mx-auto w-full max-w-[1600px] flex-1 px-4 py-5 sm:px-6">{children}</main>
        <footer className="border-t border-zinc-200/80 py-5 text-center text-xs text-zinc-500">
          FitCheck AI · 个人原图仅存本机浏览器（零云端留存，绝不用于模型训练）
        </footer>
      </body>
    </html>
  );
}
