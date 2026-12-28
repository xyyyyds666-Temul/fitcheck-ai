import Link from 'next/link';
import { GarmentAnalyzerWorkbench } from '@/components/GarmentAnalyzerWorkbench';
import { OnboardingWizardModal } from '@/components/OnboardingWizardModal';
import { TryOnWorkbench } from '@/components/TryOnWorkbench';
import { listUserGarmentAnalyses } from '@/lib/analyze';
import { getCurrentUser } from '@/lib/auth';
import { getPrismaClient } from '@/lib/db';
import { buildLiveQuotaSummary } from '@/lib/quota';

const PRIVACY_LABELS: Record<string, string> = {
  L1_PRESET: '专属试衣形象（原图仅存本机浏览器）',
  L2_BLUR_FACE: '专属试衣形象（原图仅存本机浏览器）',
  L3_FULL_LOCAL: '专属试衣形象（原图仅存本机浏览器）',
};

export default async function HomePage() {
  const user = await getCurrentUser();

  if (!user) {
    return (
      <div className="space-y-10 py-6">
        <section className="rounded-3xl border border-zinc-200 bg-white p-8 shadow-xs sm:p-12">
          <div className="max-w-2xl space-y-5">
            <span className="inline-block rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-900">
              适配国内全网网购截图 · 零反爬 · 零云端原图留存
            </span>
            <h1 className="text-3xl font-bold tracking-tight text-zinc-900 sm:text-4xl">
              买衣服前截张图，让懂你身材和衣柜的 AI 先帮你避雷
            </h1>
            <p className="text-base leading-relaxed text-zinc-600">
              淘宝、拼多多、小红书、抖音、京东全平台通用。记住你的身高体重三围与家里常穿单品，先免费测尺码和面料坑点，再按需生成虚拟人物试穿与叠穿对比图。
            </p>
            <div className="flex flex-wrap gap-3 pt-2">
              <Link
                href="/auth"
                className="rounded-xl bg-zinc-900 px-6 py-3 text-sm font-semibold text-white transition hover:bg-zinc-800"
              >
                免费注册 · 领 3 次试穿额度
              </Link>
            </div>
          </div>
        </section>

        <section className="grid gap-5 sm:grid-cols-3">
          <div className="rounded-2xl border border-zinc-200 bg-white p-6">
            <h2 className="text-base font-bold text-zinc-900">毒舌拔草 + 精准尺码测算</h2>
            <p className="mt-2 text-xs leading-relaxed text-zinc-600">
              上传衣服截图与商家尺码表（也可一键跳过），结合你的净身高三围计算真实衣长比例，揪出廉价易皱起球面料。
            </p>
          </div>
          <div className="rounded-2xl border border-zinc-200 bg-white p-6">
            <h2 className="text-base font-bold text-zinc-900">联动家里现有衣橱百搭测试</h2>
            <p className="mt-2 text-xs leading-relaxed text-zinc-600">
              个人账号长期记住你衣柜里最常穿的裤子、外套与审美偏好，直接判断新衣服买回家能不能搭出多套造型。
            </p>
          </div>
          <div className="rounded-2xl border border-zinc-200 bg-white p-6">
            <h2 className="text-base font-bold text-zinc-900">槽位叠穿 + 跨平台同屏 PK</h2>
            <p className="mt-2 text-xs leading-relaxed text-zinc-600">
              上衣、裤子、帽子、首饰基于原始人物底座一次合成防人脸漂移，支持 2~4 套跨平台候选并排对比与收藏沉淀。
            </p>
          </div>
        </section>
      </div>
    );
  }

  const quota = await buildLiveQuotaSummary(user);
  const initialAnalyses = await listUserGarmentAnalyses(user.id, 16);
  const bodyProfileMeta = await getPrismaClient().bodyProfile.findUnique({
    where: { userId: user.id },
    select: { presetAvatarId: true },
  });

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <span className="inline-block rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
              已登录个人工作台 · 账号记忆已隔离激活
            </span>
            <h1 className="text-2xl font-bold text-zinc-900">欢迎回来，{user.username}</h1>
            <p className="text-xs text-zinc-500">
              绑定邮箱：{user.email} · 当前隐私模式：{PRIVACY_LABELS[user.privacyMode] ?? user.privacyMode}
            </p>
          </div>

          <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs">
            <div className="font-semibold text-amber-950">
              今日免费试穿剩余：<span className="text-base font-bold text-orange-700">{quota.dailyFreeTryOnRemaining}</span> / {quota.dailyFreeTryOnLimit} 次
            </div>
            <div className="mt-0.5 text-amber-800">
              北京时间 00:00 重置 · 尺码测算 & 毒舌避雷免费不限次
            </div>
          </div>
        </div>

        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          <Link
            href="/profile"
            className="group rounded-xl border border-zinc-200 bg-zinc-50/70 p-4 transition hover:border-zinc-900 hover:bg-white"
          >
            <div className="flex items-center justify-between text-xs font-medium text-zinc-500">
              <span>个人身材长期记忆</span>
              <span className="text-orange-700 group-hover:underline">管理档案 →</span>
            </div>
            <div className="mt-1 text-sm font-bold text-zinc-900">
              {user.hasBodyProfile ? '已建立身材档案' : '待建立（身高/体重必填）'}
            </div>
            <p className="mt-1 text-xs text-zinc-500">
              管理你的专属试衣形象、身材数据与一键物理销毁（原图仅存本机浏览器）
            </p>
          </Link>

          <Link
            href="/profile"
            className="group rounded-xl border border-zinc-200 bg-zinc-50/70 p-4 transition hover:border-zinc-900 hover:bg-white"
          >
            <div className="flex items-center justify-between text-xs font-medium text-zinc-500">
              <span>家里现有常穿衣橱</span>
              <span className="text-orange-700 group-hover:underline">增删单品 →</span>
            </div>
            <div className="mt-1 text-sm font-bold text-zinc-900">{user.wardrobeCount} 件主力单品</div>
            <p className="mt-1 text-xs text-zinc-500">用于评估新衣服买回家能否一衣多搭</p>
          </Link>

          <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-4">
            <div className="text-xs font-medium text-zinc-500">国内直连模型通道</div>
            <div className="mt-1 text-sm font-bold text-zinc-900">
              视觉：{quota.vlmProvider} / 试穿：{quota.tryOnProvider}
            </div>
            <p className="mt-1 text-xs text-zinc-500">
              全局每日实模试穿保护上限：{quota.dailyLiveTryOnCap} 次
              {quota.vlmProvider === 'mock' && quota.tryOnProvider === 'mock'
                ? '（当前为 Mock 演示模式）'
                : quota.vlmProvider === 'mock' || quota.tryOnProvider === 'mock'
                  ? '（当前为混合模式：仅实模通道计费）'
                  : '（当前为实模运行模式）'}
            </p>
          </div>
        </div>
      </section>

      <GarmentAnalyzerWorkbench
        userId={user.id}
        activeVlmProvider={quota.vlmProvider}
        hasBodyProfile={user.hasBodyProfile}
        initialAnalyses={initialAnalyses}
      />

      <TryOnWorkbench
        userId={user.id}
        initialDailyRemaining={quota.dailyFreeTryOnRemaining}
        dailyFreeLimit={quota.dailyFreeTryOnLimit}
        defaultTryOnProvider={quota.tryOnProvider}
        defaultPrivacyMode={user.privacyMode}
        defaultPresetAvatarId={bodyProfileMeta?.presetAvatarId ?? undefined}
        recentAnalyses={initialAnalyses.map((a) => ({
          id: a.id,
          title: a.title || a.parsedSpecs?.garmentName || '未命名商品',
          category: a.category,
          platformTag: a.platformTag,
          priceCny: a.priceCny,
          recommendedSize: a.fitReport?.recommendedSize ?? null,
          wardrobeScore: a.wardrobeScore,
        }))}
      />
      <OnboardingWizardModal
        userId={user.id}
        username={user.username}
        hasBodyProfile={user.hasBodyProfile}
      />
    </div>
  );
}
