'use client';

import { useState } from 'react';
import {
  BUDGET_PREFERENCE_OPTIONS,
  COLOR_TONE_PREFERENCE_OPTIONS,
  type DimensionPreferences,
  FABRIC_PREFERENCE_OPTIONS,
  FIT_PREFERENCE_OPTIONS,
  RANK_WEIGHT_LADDER,
  SCORE_DIMENSION_META,
  STYLE_PREFERENCE_OPTIONS,
  type ScoreDimensionKey,
  WARMTH_PREFERENCE_OPTIONS,
} from '@/lib/scoring';

interface PriorityRankingEditorProps {
  value: ScoreDimensionKey[];
  onChange: (next: ScoreDimensionKey[]) => void;
  preferences?: DimensionPreferences;
  onPreferencesChange?: (next: DimensionPreferences) => void;
  disabled?: boolean;
  hasSavedRanking?: boolean;
  showStatusBadge?: boolean;
  helperText?: string;
}

export function PriorityRankingEditor({
  value,
  onChange,
  preferences = {},
  onPreferencesChange,
  disabled = false,
  hasSavedRanking = false,
  showStatusBadge = false,
  helperText = '按在意程度排序这 6 项（权重 30% / 22% / 18% / 13% / 10% / 7%），并点选每项更偏好的具体类型，模型会据此个性化打分',
}: PriorityRankingEditorProps) {
  const [customStyleInput, setCustomStyleInput] = useState('');

  function moveItem(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= value.length) return;
    const next = [...value];
    const temp = next[index]!;
    next[index] = next[target]!;
    next[target] = temp;
    onChange(next);
  }

  function updatePrefs(patch: Partial<DimensionPreferences>) {
    onPreferencesChange?.({ ...preferences, ...patch });
  }

  function toggleMulti(
    field: 'fabricMaterials' | 'colorTones' | 'styleTags',
    option: string,
    maxCount: number,
  ) {
    const current = preferences[field] ?? [];
    if (current.includes(option)) {
      updatePrefs({ [field]: current.filter(item => item !== option) });
      return;
    }
    if (current.length >= maxCount) return;
    updatePrefs({ [field]: [...current, option] });
  }

  function addCustomStyleTag() {
    const cleaned = customStyleInput.trim().slice(0, 16);
    if (!cleaned) return;
    const current = preferences.styleTags ?? [];
    if (!current.includes(cleaned) && current.length < 12) {
      updatePrefs({ styleTags: [...current, cleaned] });
    }
    setCustomStyleInput('');
  }

  function renderSubPreferences(key: ScoreDimensionKey) {
    if (!onPreferencesChange) return null;

    if (key === 'fabric') {
      const selected = preferences.fabricMaterials ?? [];
      return (
        <div className="mt-2.5 flex flex-wrap gap-2 border-t border-zinc-100 pt-2.5">
          <span className="self-center text-xs font-medium text-zinc-500">偏爱材质（多选）：</span>
          {FABRIC_PREFERENCE_OPTIONS.map(opt => {
            const active = selected.includes(opt);
            return (
              <button
                key={opt}
                type="button"
                disabled={disabled}
                onClick={() => toggleMulti('fabricMaterials', opt, 9)}
                className={`rounded-full border px-3 py-1 text-xs transition sm:text-[13px] ${
                  active
                    ? 'border-[#5c7da8] bg-[#5c7da8] text-white'
                    : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:border-[#8fa9c9]'
                }`}
              >
                {opt}
              </button>
            );
          })}
        </div>
      );
    }

    if (key === 'fit') {
      const current = preferences.fitPreference ?? null;
      return (
        <div className="mt-2.5 flex flex-wrap gap-2 border-t border-zinc-100 pt-2.5">
          <span className="self-center text-xs font-medium text-zinc-500">松紧偏好（单选）：</span>
          {FIT_PREFERENCE_OPTIONS.map(opt => {
            const active = current === opt;
            return (
              <button
                key={opt}
                type="button"
                disabled={disabled}
                onClick={() => updatePrefs({ fitPreference: active ? null : opt })}
                className={`rounded-full border px-3 py-1 text-xs transition sm:text-[13px] ${
                  active
                    ? 'border-[#5c7da8] bg-[#5c7da8] text-white'
                    : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:border-[#8fa9c9]'
                }`}
              >
                {opt}
              </button>
            );
          })}
        </div>
      );
    }

    if (key === 'appearance') {
      const selected = preferences.colorTones ?? [];
      return (
        <div className="mt-2.5 flex flex-wrap gap-2 border-t border-zinc-100 pt-2.5">
          <span className="self-center text-xs font-medium text-zinc-500">偏爱色系（多选）：</span>
          {COLOR_TONE_PREFERENCE_OPTIONS.map(opt => {
            const active = selected.includes(opt);
            return (
              <button
                key={opt}
                type="button"
                disabled={disabled}
                onClick={() => toggleMulti('colorTones', opt, 6)}
                className={`rounded-full border px-3 py-1 text-xs transition sm:text-[13px] ${
                  active
                    ? 'border-[#5c7da8] bg-[#5c7da8] text-white'
                    : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:border-[#8fa9c9]'
                }`}
              >
                {opt}
              </button>
            );
          })}
        </div>
      );
    }

    if (key === 'warmth') {
      const current = preferences.warmthPreference ?? null;
      return (
        <div className="mt-2.5 flex flex-wrap gap-2 border-t border-zinc-100 pt-2.5">
          <span className="self-center text-xs font-medium text-zinc-500">保暖偏好（单选）：</span>
          {WARMTH_PREFERENCE_OPTIONS.map(opt => {
            const active = current === opt;
            return (
              <button
                key={opt}
                type="button"
                disabled={disabled}
                onClick={() => updatePrefs({ warmthPreference: active ? null : opt })}
                className={`rounded-full border px-3 py-1 text-xs transition sm:text-[13px] ${
                  active
                    ? 'border-[#5c7da8] bg-[#5c7da8] text-white'
                    : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:border-[#8fa9c9]'
                }`}
              >
                {opt}
              </button>
            );
          })}
        </div>
      );
    }

    if (key === 'style') {
      const selected = preferences.styleTags ?? [];
      const customAdded = selected.filter(
        tag => !(STYLE_PREFERENCE_OPTIONS as readonly string[]).includes(tag),
      );
      return (
        <div className="mt-2.5 space-y-2.5 border-t border-zinc-100 pt-2.5">
          <div className="flex flex-wrap gap-2">
            <span className="self-center text-xs font-medium text-zinc-500">风格喜好（多选）：</span>
            {STYLE_PREFERENCE_OPTIONS.map(opt => {
              const active = selected.includes(opt);
              return (
                <button
                  key={opt}
                  type="button"
                  disabled={disabled}
                  onClick={() => toggleMulti('styleTags', opt, 12)}
                  className={`rounded-full border px-3 py-1 text-xs transition sm:text-[13px] ${
                    active
                      ? 'border-[#5c7da8] bg-[#5c7da8] text-white'
                      : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:border-[#8fa9c9]'
                  }`}
                >
                  {opt}
                </button>
              );
            })}
            {customAdded.map(tag => (
              <button
                key={tag}
                type="button"
                disabled={disabled}
                onClick={() => toggleMulti('styleTags', tag, 12)}
                className="rounded-full border border-orange-300 bg-orange-50 px-3 py-1 text-xs font-medium text-orange-800 sm:text-[13px]"
              >
                {tag} ×
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              maxLength={16}
              disabled={disabled}
              value={customStyleInput}
              onChange={e => setCustomStyleInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  addCustomStyleTag();
                }
              }}
              placeholder="补充其他风格，如：知识分子风 / 甜酷"
              className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:bg-white focus:outline-none sm:text-[13px]"
            />
            <button
              type="button"
              disabled={disabled || !customStyleInput.trim()}
              onClick={addCustomStyleTag}
              className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 sm:text-[13px]"
            >
              添加
            </button>
          </div>
        </div>
      );
    }

    if (key === 'value') {
      const current = preferences.budgetRange ?? null;
      return (
        <div className="mt-2.5 flex flex-wrap gap-2 border-t border-zinc-100 pt-2.5">
          <span className="self-center text-xs font-medium text-zinc-500">心理价位（单选）：</span>
          {BUDGET_PREFERENCE_OPTIONS.map(opt => {
            const active = current === opt;
            return (
              <button
                key={opt}
                type="button"
                disabled={disabled}
                onClick={() => updatePrefs({ budgetRange: active ? null : opt })}
                className={`rounded-full border px-3 py-1 text-xs transition sm:text-[13px] ${
                  active
                    ? 'border-[#5c7da8] bg-[#5c7da8] text-white'
                    : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:border-[#8fa9c9]'
                }`}
              >
                {opt}
              </button>
            );
          })}
        </div>
      );
    }

    return null;
  }

  return (
    <div className="space-y-3.5 rounded-2xl border border-zinc-200 bg-zinc-50/70 p-3.5 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-bold text-zinc-900 sm:text-lg">
            买前评分权重排序与偏好 <span className="text-sm font-semibold text-orange-600">（必选）</span>
          </h3>
          <p className="mt-1 text-xs text-zinc-600 sm:text-sm">{helperText}</p>
        </div>
        {showStatusBadge ? (
          !hasSavedRanking ? (
            <span className="rounded-full border border-amber-300 bg-amber-50 px-3 py-1 text-xs font-medium text-amber-800">
              待保存个性化排序（当前为默认顺序）
            </span>
          ) : (
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-800">
              已启用个性化权重
            </span>
          )
        ) : null}
      </div>

      <ol className="space-y-2.5" aria-label="评分指标优先级排序与偏好">
        {value.map((key, idx) => {
          const meta = SCORE_DIMENSION_META[key];
          const weightPct = RANK_WEIGHT_LADDER[idx] ?? 0;
          return (
            <li
              key={key}
              className="rounded-xl border border-zinc-200 bg-white px-3 py-2.5 shadow-xs sm:px-4 sm:py-3"
            >
              <div className="flex items-center gap-2 sm:gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#5c7da8] text-xs font-bold text-white sm:h-7 sm:w-7 sm:text-sm">
                  {idx + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold text-zinc-900 sm:text-[15px]">{meta.label}</div>
                  <div className="truncate text-[11px] text-zinc-500 sm:text-[13px]">{meta.description}</div>
                </div>
                <span className="shrink-0 rounded-full bg-orange-50 px-2 py-0.5 text-xs font-bold text-orange-700 sm:px-3 sm:text-sm">
                  {weightPct}%
                </span>
                <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
                  <button
                    type="button"
                    disabled={disabled || idx === 0}
                    onClick={() => moveItem(idx, -1)}
                    aria-label={`将「${meta.label}」上移`}
                    className="min-h-[34px] min-w-[34px] rounded-lg border border-zinc-300 bg-white px-2 py-1 text-sm font-semibold text-zinc-700 hover:bg-zinc-100 disabled:opacity-30 sm:min-h-0 sm:min-w-0 sm:px-2.5"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    disabled={disabled || idx === value.length - 1}
                    onClick={() => moveItem(idx, 1)}
                    aria-label={`将「${meta.label}」下移`}
                    className="min-h-[34px] min-w-[34px] rounded-lg border border-zinc-300 bg-white px-2 py-1 text-sm font-semibold text-zinc-700 hover:bg-zinc-100 disabled:opacity-30 sm:min-h-0 sm:min-w-0 sm:px-2.5"
                  >
                    ↓
                  </button>
                </div>
              </div>
              {renderSubPreferences(key)}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
