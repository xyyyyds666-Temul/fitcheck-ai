'use client';

import {
  RANK_WEIGHT_LADDER,
  SCORE_DIMENSION_META,
  type ScoreDimensionKey,
} from '@/lib/scoring';

interface PriorityRankingEditorProps {
  value: ScoreDimensionKey[];
  onChange: (next: ScoreDimensionKey[]) => void;
  disabled?: boolean;
  hasSavedRanking?: boolean;
  showStatusBadge?: boolean;
  helperText?: string;
}

export function PriorityRankingEditor({
  value,
  onChange,
  disabled = false,
  hasSavedRanking = false,
  showStatusBadge = false,
  helperText = '按你买衣服时最在意的顺序排好这 5 项，系统会按名次自动映射权重（35% / 25% / 20% / 12% / 8%）为你个性化打分',
}: PriorityRankingEditorProps) {
  function moveItem(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= value.length) return;
    const next = [...value];
    const temp = next[index]!;
    next[index] = next[target]!;
    next[target] = temp;
    onChange(next);
  }

  return (
    <div className="space-y-3 rounded-2xl border border-zinc-200 bg-zinc-50/70 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-zinc-900">
            买前评分权重排序 <span className="text-xs font-semibold text-orange-600">（必选）</span>
          </h3>
          <p className="mt-0.5 text-[11px] text-zinc-600">{helperText}</p>
        </div>
        {showStatusBadge ? (
          !hasSavedRanking ? (
            <span className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-800">
              待保存个性化排序（当前为默认顺序）
            </span>
          ) : (
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-800">
              已启用个性化权重
            </span>
          )
        ) : null}
      </div>

      <ol className="space-y-2" aria-label="评分指标优先级排序">
        {value.map((key, idx) => {
          const meta = SCORE_DIMENSION_META[key];
          const weightPct = RANK_WEIGHT_LADDER[idx] ?? 0;
          return (
            <li
              key={key}
              className="flex items-center gap-3 rounded-xl border border-zinc-200 bg-white px-3 py-2.5 shadow-xs"
            >
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-zinc-900 text-xs font-bold text-white">
                {idx + 1}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-bold text-zinc-900">{meta.label}</div>
                <div className="truncate text-[11px] text-zinc-500">{meta.description}</div>
              </div>
              <span className="shrink-0 rounded-full bg-orange-50 px-2.5 py-0.5 text-xs font-bold text-orange-700">
                {weightPct}%
              </span>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={disabled || idx === 0}
                  onClick={() => moveItem(idx, -1)}
                  aria-label={`将「${meta.label}」上移`}
                  className="rounded-lg border border-zinc-300 bg-white px-2 py-1 text-xs font-semibold text-zinc-700 hover:bg-zinc-100 disabled:opacity-30"
                >
                  ↑
                </button>
                <button
                  type="button"
                  disabled={disabled || idx === value.length - 1}
                  onClick={() => moveItem(idx, 1)}
                  aria-label={`将「${meta.label}」下移`}
                  className="rounded-lg border border-zinc-300 bg-white px-2 py-1 text-xs font-semibold text-zinc-700 hover:bg-zinc-100 disabled:opacity-30"
                >
                  ↓
                </button>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
