'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ACCOUNT_LIFECYCLE_CHANNEL,
  type AccountLifecycleMessage,
  deleteLocalTryOnResult,
  listLocalTryOnResults,
  setLocalDestroyingBarrier,
} from '@/lib/idb-media';
import {
  MAX_PK_SELECTION,
  MIN_PK_SELECTION,
  type SerializedTryOnLook,
  buildLookSummaryMetrics,
} from '@/lib/looks-shared';
import { TRYON_SLOT_KEYS, TRYON_SLOT_LABELS } from '@/lib/tryon-shared';

interface PkRecommendationView {
  winnerLookId: string;
  headline: string;
  confidence: 'high' | 'medium' | 'low';
  reasons: string[];
  othersComparison: Array<{ lookId: string; note: string }>;
  dataWarning: string;
  source: 'live_llm' | 'mock' | 'rule_fallback';
  degraded: boolean;
}

interface CompareBoardClientProps {
  userId: string;
  initialLooks: SerializedTryOnLook[];
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('READ_BLOB_FAILED'));
    };
    reader.onerror = () => reject(new Error('READ_BLOB_FAILED'));
    reader.readAsDataURL(blob);
  });
}

export function CompareBoardClient({ userId, initialLooks }: CompareBoardClientProps) {
  const router = useRouter();
  const [looks, setLooks] = useState<SerializedTryOnLook[]>(initialLooks);
  const [localImages, setLocalImages] = useState<Record<string, string>>({});
  const [localImagesLoaded, setLocalImagesLoaded] = useState(false);

  const [selectedGroup, setSelectedGroup] = useState<string>('ALL');
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [showPkPanel, setShowPkPanel] = useState(false);

  const [busyLookId, setBusyLookId] = useState<string | null>(null);
  const [editingGroupLookId, setEditingGroupLookId] = useState<string | null>(null);
  const [editingGroupValue, setEditingGroupValue] = useState('');
  const [pkRecommendation, setPkRecommendation] = useState<PkRecommendationView | null>(null);
  const [recommending, setRecommending] = useState(false);
  const recommendSeqRef = useRef(0);
  const pkCardRefs = useRef<Record<string, HTMLElement | null>>({});

  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);

  // Load local try-on result images strictly from browser IndexedDB (never from server).
  // Also subscribe to cross-tab account lifecycle events so destroyed account images are purged from memory immediately.
  useEffect(() => {
    let cancelled = false;
    void listLocalTryOnResults(userId)
      .then(async (records) => {
        const entries: Array<[string, string]> = [];
        for (const rec of records) {
          try {
            const url = await blobToDataUrl(rec.blob);
            entries.push([rec.key, url]);
          } catch {
            // Skip unreadable local blob and fall back to placeholder UI.
          }
        }
        if (!cancelled) {
          setLocalImages(Object.fromEntries(entries));
          setLocalImagesLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLocalImagesLoaded(true);
        }
      });

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(ACCOUNT_LIFECYCLE_CHANNEL);
        channel.onmessage = (event: MessageEvent<AccountLifecycleMessage>) => {
          const msg = event.data;
          if (!msg || msg.userId !== userId) return;
          if (msg.type === 'ACCOUNT_DESTROYING') {
            setLocalDestroyingBarrier(userId, true);
          } else if (msg.type === 'ACCOUNT_DESTROY_ABORTED') {
            setLocalDestroyingBarrier(userId, false);
          } else if (msg.type === 'ACCOUNT_DESTROYED') {
            setLocalDestroyingBarrier(userId, false);
            setLocalImages({});
            setLooks([]);
            setSelectedIds([]);
            setShowPkPanel(false);
            router.push('/auth?destroyed=1');
            router.refresh();
          }
        };
      } catch {
        channel = null;
      }
    }

    return () => {
      cancelled = true;
      channel?.close();
    };
  }, [userId, router]);

  const pkGroups = useMemo(() => {
    const set = new Set<string>();
    for (const look of looks) {
      if (look.pkGroupName?.trim()) {
        set.add(look.pkGroupName.trim());
      }
    }
    return [...set];
  }, [looks]);

  const filteredLooks = useMemo(() => {
    return looks.filter((look) => {
      if (onlyFavorites && !look.isFavorite) return false;
      if (selectedGroup !== 'ALL' && (look.pkGroupName?.trim() ?? '') !== selectedGroup) {
        return false;
      }
      return true;
    });
  }, [looks, onlyFavorites, selectedGroup]);

  const selectedLooks = useMemo(() => {
    const byId = new Map(looks.map((l) => [l.id, l]));
    return selectedIds.map((id) => byId.get(id)).filter((l): l is SerializedTryOnLook => Boolean(l));
  }, [looks, selectedIds]);

  async function handleAiRecommend() {
    if (recommending || selectedLooks.length < MIN_PK_SELECTION) return;
    const reqSeq = ++recommendSeqRef.current;
    const targetKey = selectedLooks.map((l) => l.id).join('|');
    setRecommending(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/looks/recommend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lookIds: selectedLooks.map((l) => l.id) }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        recommendation?: PkRecommendationView;
      };
      if (recommendSeqRef.current !== reqSeq) return;
      if (!res.ok || !data.ok || !data.recommendation) {
        setFeedback({ tone: 'error', text: data.message ?? 'AI 综合推荐失败，请稍后重试。' });
        return;
      }
      if (selectedIds.join('|') !== targetKey) return;
      setPkRecommendation(data.recommendation);
    } catch {
      if (recommendSeqRef.current !== reqSeq) return;
      setFeedback({ tone: 'error', text: '网络请求失败，请稍后重试。' });
    } finally {
      if (recommendSeqRef.current === reqSeq) setRecommending(false);
    }
  }

  function toggleSelectForPk(lookId: string) {
    setFeedback(null);
    setPkRecommendation(null);
    setSelectedIds((prev) => {
      if (prev.includes(lookId)) {
        const next = prev.filter((id) => id !== lookId);
        if (next.length < MIN_PK_SELECTION) setShowPkPanel(false);
        return next;
      }
      if (prev.length >= MAX_PK_SELECTION) {
        setFeedback({
          tone: 'info',
          text: `同屏 PK 最多对比 ${MAX_PK_SELECTION} 套，请先取消勾选一套再选择新的搭配。`,
        });
        return prev;
      }
      return [...prev, lookId];
    });
  }

  async function handleToggleFavorite(look: SerializedTryOnLook) {
    setBusyLookId(look.id);
    setFeedback(null);
    try {
      const nextFavorite = !look.isFavorite;
      const res = await fetch(`/api/looks/${encodeURIComponent(look.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          nextFavorite ? { isFavorite: true, verdict: 'favorite' } : { isFavorite: false },
        ),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        look?: SerializedTryOnLook;
        addedTags?: string[];
        hasBodyProfile?: boolean;
      };
      if (!res.ok || !data.ok || !data.look) {
        setFeedback({ tone: 'error', text: data.message ?? '操作失败，请稍后重试。' });
        return;
      }

      setLooks((prev) => prev.map((item) => (item.id === look.id ? data.look! : item)));
      recommendSeqRef.current += 1;
      setPkRecommendation(null);
      router.refresh();

      if (nextFavorite) {
        if (!data.hasBodyProfile) {
          setFeedback({
            tone: 'info',
            text: '已收藏该搭配！你尚未填写身材档案，前往「身材与衣橱记忆」建档后即可自动沉淀审美偏好。',
          });
        } else if (data.addedTags && data.addedTags.length > 0) {
          setFeedback({
            tone: 'success',
            text: `已收藏并反哺长期记忆！新增偏好标签：${data.addedTags.join('、')}`,
          });
        } else {
          setFeedback({
            tone: 'success',
            text: '已收藏该搭配。',
          });
        }
      } else {
        setFeedback({
          tone: 'info',
          text: '已取消收藏（此前沉淀的偏好记忆标签不会被误删）。',
        });
      }
    } catch {
      setFeedback({ tone: 'error', text: '网络请求失败，请稍后重试。' });
    } finally {
      setBusyLookId(null);
    }
  }

  async function handleEliminate(look: SerializedTryOnLook) {
    setBusyLookId(look.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/looks/${encodeURIComponent(look.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ verdict: 'eliminate' }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        look?: SerializedTryOnLook;
        addedTags?: string[];
        hasBodyProfile?: boolean;
      };
      if (!res.ok || !data.ok || !data.look) {
        setFeedback({ tone: 'error', text: data.message ?? '标记失败，请稍后重试。' });
        return;
      }

      setLooks((prev) => prev.map((item) => (item.id === look.id ? data.look! : item)));
      recommendSeqRef.current += 1;
      setPkRecommendation(null);
      router.refresh();

      if (!data.hasBodyProfile) {
        setFeedback({
          tone: 'info',
          text: '已标记淘汰避雷！前往「身材与衣橱记忆」建档后即可自动记录避雷标签。',
        });
      } else if (data.addedTags && data.addedTags.length > 0) {
        setFeedback({
          tone: 'success',
          text: `已标记淘汰并反哺避雷记忆！新增避雷标签：${data.addedTags.join('、')}`,
        });
      } else {
        setFeedback({
          tone: 'info',
          text: '已标记淘汰避雷。',
        });
      }
    } catch {
      setFeedback({ tone: 'error', text: '网络请求失败，请稍后重试。' });
    } finally {
      setBusyLookId(null);
    }
  }

  async function handleSaveGroup(look: SerializedTryOnLook) {
    setBusyLookId(look.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/looks/${encodeURIComponent(look.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pkGroupName: editingGroupValue.trim() || null }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        look?: SerializedTryOnLook;
      };
      if (!res.ok || !data.ok || !data.look) {
        setFeedback({ tone: 'error', text: data.message ?? '更新分组失败，请稍后重试。' });
        return;
      }

      setLooks((prev) => prev.map((item) => (item.id === look.id ? data.look! : item)));
      recommendSeqRef.current += 1;
      setPkRecommendation(null);
      setEditingGroupLookId(null);
      setEditingGroupValue('');
      router.refresh();
      setFeedback({ tone: 'success', text: '已更新 PK 分组名称。' });
    } catch {
      setFeedback({ tone: 'error', text: '网络请求失败，请稍后重试。' });
    } finally {
      setBusyLookId(null);
    }
  }

  async function handleDelete(look: SerializedTryOnLook) {
    setBusyLookId(look.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/looks/${encodeURIComponent(look.id)}`, {
        method: 'DELETE',
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        localImageKey?: string;
        canDeleteLocalImage?: boolean;
      };
      if (!res.ok || !data.ok) {
        setFeedback({ tone: 'error', text: data.message ?? '删除失败，请稍后重试。' });
        return;
      }

      let localCleanupFailed = false;
      if (data.canDeleteLocalImage && data.localImageKey) {
        try {
          await deleteLocalTryOnResult(userId, data.localImageKey);
        } catch {
          localCleanupFailed = true;
        }
        if (!localCleanupFailed) {
          setLocalImages((prev) => {
            const next = { ...prev };
            delete next[data.localImageKey!];
            return next;
          });
        }
      }

      setLooks((prev) => prev.filter((item) => item.id !== look.id));
      recommendSeqRef.current += 1;
      setPkRecommendation(null);
      router.refresh();
      setSelectedIds((prev) => {
        const next = prev.filter((id) => id !== look.id);
        if (next.length < MIN_PK_SELECTION) setShowPkPanel(false);
        return next;
      });
      setFeedback(
        localCleanupFailed
          ? {
              tone: 'info',
              text: '云端记录已删除，但本机 IndexedDB 成片清理失败（可能被其他标签页占用）。请关闭多余标签页后在工作台历史区重试删除。',
            }
          : { tone: 'success', text: '已删除该试穿记录。' },
      );
    } catch {
      setFeedback({ tone: 'error', text: '网络请求失败，请稍后重试。' });
    } finally {
      setBusyLookId(null);
    }
  }

  const pkGridColsClass =
    selectedLooks.length >= 4
      ? 'lg:grid-cols-4 sm:grid-cols-2'
      : selectedLooks.length === 3
        ? 'md:grid-cols-3 sm:grid-cols-2'
        : 'sm:grid-cols-2';

  return (
    <div className="mx-auto max-w-6xl space-y-5 py-2 sm:space-y-6 sm:px-6 sm:py-8">
      {/* Header */}
      <section className="rounded-2xl border border-zinc-200 bg-white p-4 shadow-xs sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight text-zinc-900">
                跨平台 PK 对比板
              </h1>
              <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
                最多 4 套同屏
              </span>
            </div>
            <p className="text-xs text-zinc-500 sm:text-sm">
              勾选 2~4 套来自淘宝 / 拼多多 / 小红书 / 抖音等不同平台的试穿图并排比较。
              点击「❤️ 收藏」或「淘汰避雷」会自动反哺你的
              <Link href="/profile" className="mx-1 font-medium text-orange-700 underline">
                个人长期记忆库
              </Link>
              。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={selectedLooks.length < MIN_PK_SELECTION}
              onClick={() => setShowPkPanel((prev) => !prev)}
              className="rounded-xl bg-[#5c7da8] px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-[#4b6a94] disabled:cursor-not-allowed disabled:bg-[#c6d3e4]"
            >
              {showPkPanel
                ? '收起同屏 PK 面板'
                : `开始同屏 PK（${selectedLooks.length}/${MAX_PK_SELECTION}）`}
            </button>
          </div>
        </div>

        {/* Filter bar */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs text-zinc-600">
              <span>PK 分组：</span>
              <select
                value={selectedGroup}
                onChange={(e) => setSelectedGroup(e.target.value)}
                className="rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-800"
              >
                <option value="ALL">全部分组（{looks.length}）</option>
                {pkGroups.map((group) => (
                  <option key={group} value={group}>
                    {group}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={() => setOnlyFavorites((prev) => !prev)}
              className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                onlyFavorites
                  ? 'border-rose-300 bg-rose-50 text-rose-700'
                  : 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50'
              }`}
            >
              {onlyFavorites ? '❤️ 仅看已收藏（开启）' : '♡ 只看收藏'}
            </button>
          </div>
        </div>

        {feedback ? (
          <div
            className={`mt-4 rounded-xl border px-3.5 py-2.5 text-xs ${
              feedback.tone === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : feedback.tone === 'error'
                  ? 'border-red-200 bg-red-50 text-red-700'
                  : 'border-amber-200 bg-amber-50 text-amber-900'
            }`}
          >
            {feedback.text}
          </div>
        ) : null}
      </section>

      {/* Side-by-side PK Panel */}
      {showPkPanel && selectedLooks.length >= MIN_PK_SELECTION ? (
        <section className="rounded-2xl border-2 border-[#5c7da8] bg-white p-4 shadow-sm sm:p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-bold text-zinc-900">
                同屏 PK 擂台（{selectedLooks.length} 套并排）
              </h2>
              <p className="text-xs text-zinc-500">
                从效果图、平台价格、推荐尺码、毒舌避雷与衣橱百搭分五个维度直接拍板
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={recommending || selectedLooks.length < MIN_PK_SELECTION}
                onClick={() => void handleAiRecommend()}
                className="rounded-lg bg-[#5c7da8] px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:bg-[#4b6a94] disabled:cursor-not-allowed disabled:bg-[#c6d3e4]"
              >
                {recommending ? 'AI 评估中...' : 'AI 帮我选最优'}
              </button>
              <button
                type="button"
                onClick={() => setShowPkPanel(false)}
                className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
              >
                收起擂台
              </button>
            </div>
          </div>

          {pkRecommendation ? (
            <div className="mb-5 rounded-xl border border-[#c9d7ea] bg-[#edf2f9]/85 p-4 text-xs text-zinc-800">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full bg-[#5c7da8] px-2.5 py-0.5 text-[11px] font-bold text-white">
                    AI 推荐结论
                  </span>
                  <span className="text-sm font-bold text-[#2b4260]">
                    {pkRecommendation.headline}
                  </span>
                </div>
                <span className="rounded-full border border-[#c9d7ea] bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#3b5577]">
                  {pkRecommendation.degraded
                    ? '已切换基础规则评分'
                    : pkRecommendation.source === 'mock'
                      ? '规则引擎演示'
                      : 'AI 综合拍板'}
                  {' · '}
                  把握度
                  {pkRecommendation.confidence === 'high'
                    ? '高'
                    : pkRecommendation.confidence === 'medium'
                      ? '中'
                      : '低'}
                </span>
              </div>

              <ul className="mt-2.5 space-y-1 text-xs leading-relaxed text-zinc-700">
                {pkRecommendation.reasons.map((reason, idx) => (
                  <li key={`rec-reason-${idx}`}>• {reason}</li>
                ))}
              </ul>

              {pkRecommendation.othersComparison.length > 0 ? (
                <div className="mt-2.5 flex flex-wrap gap-2 border-t border-[#d8e3f2] pt-2.5">
                  {pkRecommendation.othersComparison.map((other) => {
                    const target = selectedLooks.find((l) => l.id === other.lookId);
                    const label = target ? target.title.slice(0, 14) : '其他方案';
                    return (
                      <span
                        key={other.lookId}
                        className="rounded-lg bg-white/85 px-2.5 py-1 text-[11px] text-zinc-600"
                      >
                        <strong className="font-semibold text-zinc-800">{label}：</strong>
                        {other.note}
                      </span>
                    );
                  })}
                </div>
              ) : null}

              {pkRecommendation.dataWarning ? (
                <p className="mt-2.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
                  {pkRecommendation.dataWarning}
                </p>
              ) : null}
            </div>
          ) : null}

          {/* Mobile-only quick-jump pills & swipe hint for PK rail */}
          <div className="mb-3 space-y-2 sm:hidden">
            <p className="text-[11px] font-medium text-zinc-500">
              左右滑动切换对比（共 {selectedLooks.length} 套）
            </p>
            <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {selectedLooks.map((look, idx) => (
                <button
                  key={`pk-jump-${look.id}`}
                  type="button"
                  onClick={() =>
                    pkCardRefs.current[look.id]?.scrollIntoView({
                      behavior: 'smooth',
                      inline: 'center',
                      block: 'nearest',
                    })
                  }
                  className={`inline-flex min-h-[34px] shrink-0 items-center rounded-full border px-3 text-xs font-medium transition ${
                    pkRecommendation?.winnerLookId === look.id
                      ? 'border-[#5c7da8] bg-[#5c7da8] text-white'
                      : 'border-zinc-200 bg-zinc-50 text-zinc-700 active:bg-[#edf2f9]'
                  }`}
                >
                  {idx + 1}. {look.platformTag || look.title.slice(0, 8)}
                </button>
              ))}
            </div>
          </div>

          <div
            className={`no-scrollbar flex gap-3 overflow-x-auto pb-3 snap-x snap-mandatory sm:grid sm:gap-4 sm:overflow-visible sm:pb-0 ${pkGridColsClass}`}
          >
            {selectedLooks.map((look) => {
              const imgUrl = localImages[look.localImageKey];
              const metrics = buildLookSummaryMetrics(look);
              const isAiWinner = pkRecommendation?.winnerLookId === look.id;
              return (
                <article
                  key={`pk-${look.id}`}
                  ref={(el) => {
                    pkCardRefs.current[look.id] = el;
                  }}
                  className={`flex w-[84vw] max-w-[320px] shrink-0 snap-center flex-col overflow-hidden rounded-xl border sm:w-auto sm:max-w-none sm:shrink ${
                    isAiWinner
                      ? 'border-[#5c7da8] ring-2 ring-[#c9d7ea] bg-white shadow-sm'
                      : look.isFavorite
                        ? 'border-rose-400 ring-2 ring-rose-100'
                        : look.verdict === 'eliminate'
                          ? 'border-zinc-300 bg-zinc-50/70 opacity-85'
                          : 'border-zinc-200 bg-white'
                  }`}
                >
                  <div className="relative flex h-64 items-center justify-center bg-zinc-50 p-2">
                    {imgUrl ? (
                      <img
                        src={imgUrl}
                        alt={look.title}
                        className="max-h-full w-auto max-w-full object-contain"
                      />
                    ) : (
                      <div className="px-4 text-center text-xs text-zinc-400">
                        {localImagesLoaded
                          ? '本机原图已清理或不在当前设备，仍可对比文字参数'
                          : '正在读取本机成片...'}
                      </div>
                    )}
                    <div className="absolute left-2 top-2 flex flex-wrap gap-1">
                      {isAiWinner ? (
                        <span className="rounded-md bg-[#5c7da8] px-2 py-0.5 text-[10px] font-bold text-white shadow-xs">
                          AI 推荐首选
                        </span>
                      ) : null}
                      {look.platformTag ? (
                        <span className="rounded-md bg-[#5c7da8]/90 px-2 py-0.5 text-[10px] font-semibold text-white">
                          {look.platformTag}
                        </span>
                      ) : null}
                      {look.priceCny !== null ? (
                        <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-950">
                          ¥{look.priceCny}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-1 flex-col space-y-2.5 p-3.5 text-xs">
                    <h3 className="font-bold text-zinc-900">{look.title}</h3>

                    <div className="grid grid-cols-2 gap-2 rounded-lg bg-zinc-50 p-2 text-[11px]">
                      <div>
                        <div className="text-zinc-400">推荐尺码</div>
                        <div className="font-semibold text-zinc-800">
                          {metrics.recommendedSizes.length > 0
                            ? metrics.recommendedSizes.join(' / ')
                            : '未关联体检'}
                        </div>
                      </div>
                      <div>
                        <div className="text-zinc-400">衣橱百搭分</div>
                        <div className="font-semibold text-zinc-800">
                          {metrics.avgWardrobeScore !== null
                            ? `${metrics.avgWardrobeScore} 分`
                            : '未评估'}
                        </div>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="text-[11px] font-semibold text-zinc-600">毒舌避雷提醒</div>
                      {metrics.roastWarnings.length > 0 ? (
                        <ul className="space-y-1 text-[11px] text-amber-900">
                          {metrics.roastWarnings.map((w, idx) => (
                            <li
                              key={`${look.id}-warn-${idx}`}
                              className="rounded-md bg-amber-50 px-2 py-1"
                            >
                              • {w}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-[11px] text-zinc-400">暂无显著雷区提示</p>
                      )}
                    </div>

                    <div className="mt-auto flex gap-2 pt-2">
                      <button
                        type="button"
                        disabled={busyLookId === look.id}
                        onClick={() => void handleToggleFavorite(look)}
                        className={`min-h-[38px] flex-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition sm:min-h-0 ${
                          look.isFavorite
                            ? 'bg-rose-600 text-white hover:bg-rose-700'
                            : 'border border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100'
                        }`}
                      >
                        {look.isFavorite ? '❤️ 已收藏' : '❤️ 收藏'}
                      </button>
                      <button
                        type="button"
                        disabled={busyLookId === look.id}
                        onClick={() => void handleEliminate(look)}
                        className={`min-h-[38px] flex-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition sm:min-h-0 ${
                          look.verdict === 'eliminate'
                            ? 'border-zinc-700 bg-zinc-800 text-white'
                            : 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50'
                        }`}
                      >
                        {look.verdict === 'eliminate' ? '已避雷淘汰' : '淘汰避雷'}
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      ) : null}

      {/* Saved Looks Library */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-zinc-900">
            我的试衣库（{filteredLooks.length} 套）
          </h2>
        </div>

        {filteredLooks.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-zinc-300 bg-white px-6 py-12 text-center">
            <p className="text-sm font-semibold text-zinc-700">
              {looks.length === 0
                ? '还没有保存任何试穿搭配'
                : '当前筛选条件下没有匹配的试穿搭配'}
            </p>
            <p className="mt-1.5 text-xs text-zinc-500">
              {looks.length === 0
                ? '前往工作台生成试穿图后，点击「保存到 PK / 试衣库」即可加入对比。'
                : '可以尝试切换回「全部分组」或关闭「只看收藏」。'}
            </p>
            {looks.length === 0 ? (
              <Link
                href="/"
                className="mt-4 inline-block rounded-xl bg-[#5c7da8] px-5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-[#4b6a94]"
              >
                去工作台试穿第一套
              </Link>
            ) : null}
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filteredLooks.map((look) => {
              const isSelected = selectedIds.includes(look.id);
              const selectionFull = !isSelected && selectedIds.length >= MAX_PK_SELECTION;
              const imgUrl = localImages[look.localImageKey];
              const metrics = buildLookSummaryMetrics(look);
              const slotLabels = TRYON_SLOT_KEYS.map((key) => {
                const slot = look.slots[key];
                if (!slot) return null;
                return `${TRYON_SLOT_LABELS[key]}: ${slot.label || '单品'}`;
              }).filter(Boolean) as string[];

              return (
                <article
                  key={look.id}
                  className={`flex flex-col overflow-hidden rounded-2xl border bg-white shadow-xs transition ${
                    isSelected
                      ? 'border-[#5c7da8] ring-2 ring-[#c9d7ea]'
                      : look.isFavorite
                        ? 'border-rose-300'
                        : 'border-zinc-200'
                  }`}
                >
                  {/* Top image + checkbox */}
                  <div className="relative flex h-60 items-center justify-center bg-zinc-50 p-2">
                    {imgUrl ? (
                      <img
                        src={imgUrl}
                        alt={look.title}
                        className="max-h-full w-auto max-w-full object-contain"
                      />
                    ) : (
                      <div className="px-6 text-center text-xs text-zinc-400">
                        {localImagesLoaded
                          ? '本机原图已清理或不在当前设备'
                          : '正在读取本机成片...'}
                      </div>
                    )}

                    <label
                      className={`absolute left-2.5 top-2.5 flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold shadow-xs ${
                        isSelected
                          ? 'border-[#5c7da8] bg-[#5c7da8] text-white'
                          : selectionFull
                            ? 'cursor-not-allowed border-zinc-200 bg-white/80 text-zinc-400'
                            : 'cursor-pointer border-zinc-300 bg-white/95 text-zinc-800 hover:bg-zinc-50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        disabled={selectionFull}
                        onChange={() => toggleSelectForPk(look.id)}
                        className="accent-zinc-900"
                      />
                      <span>{isSelected ? '已选 PK' : '勾选 PK'}</span>
                    </label>

                    <div className="absolute right-2.5 top-2.5 flex flex-wrap justify-end gap-1">
                      {look.isFavorite ? (
                        <span className="rounded-md bg-rose-600 px-2 py-0.5 text-[10px] font-semibold text-white">
                          ❤️ 收藏
                        </span>
                      ) : null}
                      {look.verdict === 'eliminate' ? (
                        <span className="rounded-md bg-zinc-800 px-2 py-0.5 text-[10px] font-semibold text-white">
                          已避雷
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {/* Metadata */}
                  <div className="flex flex-1 flex-col space-y-2.5 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-sm font-bold text-zinc-900">{look.title}</h3>
                      {look.priceCny !== null ? (
                        <span className="shrink-0 text-sm font-bold text-orange-700">
                          ¥{look.priceCny}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      {look.platformTag ? (
                        <span className="rounded-full bg-zinc-100 px-2 py-0.5 font-medium text-zinc-700">
                          {look.platformTag}
                        </span>
                      ) : null}
                      {look.pkGroupName ? (
                        <span className="rounded-full bg-sky-50 px-2 py-0.5 font-medium text-sky-800">
                          分组：{look.pkGroupName}
                        </span>
                      ) : null}
                      {metrics.recommendedSizes.length > 0 ? (
                        <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-medium text-emerald-800">
                          推荐 {metrics.recommendedSizes.join('/')}
                        </span>
                      ) : null}
                      {metrics.avgWardrobeScore !== null ? (
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 font-medium text-amber-900">
                          百搭 {metrics.avgWardrobeScore} 分
                        </span>
                      ) : null}
                    </div>

                    {/* Group inline editor */}
                    {editingGroupLookId === look.id ? (
                      <div className="flex items-center gap-1.5 pt-1">
                        <input
                          type="text"
                          value={editingGroupValue}
                          onChange={(e) => setEditingGroupValue(e.target.value)}
                          placeholder="输入 PK 分组名（留空清除）"
                          maxLength={40}
                          className="min-w-0 flex-1 rounded-lg border border-zinc-300 px-2 py-1 text-xs"
                        />
                        <button
                          type="button"
                          disabled={busyLookId === look.id}
                          onClick={() => void handleSaveGroup(look)}
                          className="rounded-lg bg-[#5c7da8] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#4b6a94]"
                        >
                          保存
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingGroupLookId(null)}
                          className="rounded-lg border border-zinc-300 px-2 py-1 text-[11px] text-zinc-600"
                        >
                          取消
                        </button>
                      </div>
                    ) : null}

                    <div className="mt-auto flex flex-wrap items-center gap-1.5 border-t border-zinc-100 pt-3">
                      <button
                        type="button"
                        disabled={busyLookId === look.id}
                        onClick={() => void handleToggleFavorite(look)}
                        className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition ${
                          look.isFavorite
                            ? 'bg-rose-600 text-white hover:bg-rose-700'
                            : 'border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100'
                        }`}
                      >
                        {look.isFavorite ? '❤️ 已收藏' : '❤️ 收藏'}
                      </button>
                      <button
                        type="button"
                        disabled={busyLookId === look.id}
                        onClick={() => void handleEliminate(look)}
                        className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition ${
                          look.verdict === 'eliminate'
                            ? 'border-zinc-800 bg-zinc-800 text-white'
                            : 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50'
                        }`}
                      >
                        {look.verdict === 'eliminate' ? '已避雷' : '淘汰'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingGroupLookId(look.id);
                          setEditingGroupValue(look.pkGroupName ?? '');
                        }}
                        className="rounded-lg border border-zinc-200 px-2 py-1.5 text-[11px] text-zinc-600 hover:bg-zinc-50"
                      >
                        改分组
                      </button>
                      <button
                        type="button"
                        disabled={busyLookId === look.id}
                        onClick={() => void handleDelete(look)}
                        className="ml-auto rounded-lg px-2 py-1.5 text-[11px] text-zinc-400 hover:bg-red-50 hover:text-red-600"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
