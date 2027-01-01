import Link from 'next/link';
import { OnboardingWizardModal } from '@/components/OnboardingWizardModal';
import { StudioWorkbench } from '@/components/StudioWorkbench';
import { listUserGarmentAnalyses } from '@/lib/analyze';
import { getCurrentUser } from '@/lib/auth';
import { listUserLooks } from '@/lib/looks';
import { listWardrobeItems } from '@/lib/profile';
import { getCachedLiveQuotaSummary } from '@/lib/quota';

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
                className="rounded-xl bg-[#5c7da8] px-6 py-3 text-sm font-semibold text-white shadow-xs transition hover:bg-[#4b6a94]"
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

  const [quota, initialAnalyses, initialWardrobeItems, initialLooks] = await Promise.all([
    getCachedLiveQuotaSummary(user),
    listUserGarmentAnalyses(user.id, 16),
    listWardrobeItems(user.id),
    listUserLooks(user.id),
  ]);

  return (
    <div className="space-y-4">
      <StudioWorkbench
        userId={user.id}
        initialDailyRemaining={quota.dailyFreeTryOnRemaining}
        dailyFreeLimit={quota.dailyFreeTryOnLimit}
        defaultTryOnProvider={quota.tryOnProvider}
        activeVlmProvider={quota.vlmProvider}
        initialAnalyses={initialAnalyses}
        initialWardrobeItems={initialWardrobeItems}
        initialLooks={initialLooks}
      />
      <OnboardingWizardModal
        userId={user.id}
        username={user.username}
        hasBodyProfile={user.hasBodyProfile}
      />
    </div>
  );
}
