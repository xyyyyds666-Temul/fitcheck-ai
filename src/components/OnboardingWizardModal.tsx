'use client';

import { useRouter } from 'next/navigation';
import { type DragEvent, useEffect, useRef, useState } from 'react';
import { saveLocalAvatar } from '@/lib/idb-media';
import { processLocalAvatarImage } from '@/lib/image-privacy';
import { BODY_SHAPE_OPTIONS } from '@/lib/profile-shared';
import {
  DEFAULT_PRIORITY_RANKING,
  type DimensionPreferences,
  type ScoreDimensionKey,
} from '@/lib/scoring';
import { PriorityRankingEditor } from './PriorityRankingEditor';

interface OnboardingWizardModalProps {
  userId: string;
  username: string;
  hasBodyProfile: boolean;
}

function buildDismissKey(userId: string): string {
  return `fitcheck:${userId}:onboarding-dismissed`;
}

function recommendSizeLabel(heightCm: number, weightKg: number): string {
  const bmi = weightKg / Math.pow(heightCm / 100, 2);
  if (heightCm < 158 && bmi < 20.5) return 'S';
  if (bmi < 19.5) return 'S';
  if (bmi < 22.5) return 'M';
  if (bmi < 25.5) return 'L';
  return 'XL';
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

export function OnboardingWizardModal({
  userId,
  username,
  hasBodyProfile,
}: OnboardingWizardModalProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Step 1: Uploaded local reference photo (IndexedDB only, never stored on server)
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [photoBlob, setPhotoBlob] = useState<Blob | null>(null);
  const [photoMeta, setPhotoMeta] = useState<{
    name: string;
    width: number;
    height: number;
  } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  // Step 2: Body measurements (persisted to server BodyProfile)
  const [heightCm, setHeightCm] = useState<number>(163);
  const [heightInput, setHeightInput] = useState<string>('163');
  const [weightKg, setWeightKg] = useState<number>(50);
  const [weightInput, setWeightInput] = useState<string>('50');
  const [chestCm, setChestCm] = useState('');
  const [waistCm, setWaistCm] = useState('');
  const [hipCm, setHipCm] = useState('');
  const [shoulderCm, setShoulderCm] = useState('');
  const [bodyShape, setBodyShape] = useState('');

  // Step 3: Personalized 6-dim priority ranking
  const [priorityRanking, setPriorityRanking] = useState<ScoreDimensionKey[]>([
    ...DEFAULT_PRIORITY_RANKING,
  ]);
  const [dimensionPreferences, setDimensionPreferences] = useState<DimensionPreferences>({});
  const [savingProfile, setSavingProfile] = useState(false);
  const [stepError, setStepError] = useState<string | null>(null);
  const profileSavedRef = useRef(false);

  useEffect(() => {
    if (hasBodyProfile) return;
    try {
      const dismissed = localStorage.getItem(buildDismissKey(userId));
      if (!dismissed) {
        setOpen(true);
      }
    } catch {
      setOpen(true);
    }
  }, [userId, hasBodyProfile]);

  function handleDismiss() {
    try {
      localStorage.setItem(buildDismissKey(userId), '1');
    } catch {
      // Ignore restricted storage.
    }
    setOpen(false);
    if (profileSavedRef.current) {
      window.dispatchEvent(new CustomEvent('fitcheck:avatar-updated'));
      router.refresh();
    }
  }

  async function ingestPhotoFile(file: File | undefined) {
    if (!file) return;
    setStepError(null);
    setUploadingPhoto(true);
    try {
      const processed = await processLocalAvatarImage(file, {
        mode: 'L3_FULL_LOCAL',
        maxDimension: 1024,
      });
      const dataUrl = await blobToDataUrl(processed.blob);
      setPhotoDataUrl(dataUrl);
      setPhotoBlob(processed.blob);
      setPhotoMeta({
        name: file.name || '个人全身照',
        width: processed.width,
        height: processed.height,
      });
    } catch {
      setStepError('照片读取或压缩失败，请换一张清晰的 JPG / PNG / WebP 全身照重试。');
    } finally {
      setUploadingPhoto(false);
    }
  }

  function handleDrop(e: DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    setDragging(false);
    const file = Array.from(e.dataTransfer.files ?? []).find((f) => f.type.startsWith('image/'));
    if (!file) {
      setStepError('请拖入 JPG / PNG / WebP 格式的图片文件。');
      return;
    }
    void ingestPhotoFile(file);
  }

  function validateBodyMeasurements(): { height: number; weight: number } | null {
    const parsedHeight = Number(heightInput.trim());
    const parsedWeight = Number(weightInput.trim());
    if (!Number.isFinite(parsedHeight) || parsedHeight < 120 || parsedHeight > 230) {
      setStepError('请输入有效的身高（120 ~ 230 cm）。');
      return null;
    }
    if (!Number.isFinite(parsedWeight) || parsedWeight < 25 || parsedWeight > 250) {
      setStepError('请输入有效的体重（25 ~ 250 kg）。');
      return null;
    }
    setHeightCm(parsedHeight);
    setWeightKg(parsedWeight);
    return { height: parsedHeight, weight: parsedWeight };
  }

  async function saveProfileAndEnterWorkbench() {
    if (!photoDataUrl || !photoBlob) {
      setStepError('请先在第 1 步上传一张个人照片。');
      setStep(1);
      return;
    }

    const validated = validateBodyMeasurements();
    if (!validated) {
      setStep(2);
      return;
    }

    setStepError(null);
    setSavingProfile(true);
    try {
      const profileRes = await fetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          heightCm: validated.height,
          weightKg: validated.weight,
          chestCm: chestCm.trim() ? Number(chestCm.trim()) : null,
          waistCm: waistCm.trim() ? Number(waistCm.trim()) : null,
          hipCm: hipCm.trim() ? Number(hipCm.trim()) : null,
          shoulderCm: shoulderCm.trim() ? Number(shoulderCm.trim()) : null,
          bodyShape: bodyShape.trim() || null,
          privacyMode: 'L3_FULL_LOCAL',
          styleMemory: {
            priorityRanking,
            dimensionPreferences,
            liked: [],
            avoid: [],
          },
        }),
      });
      const profileJson = (await profileRes.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
      };
      if (!profileRes.ok || !profileJson.ok) {
        setStepError(profileJson.message ?? '身材数据保存失败，请检查数值范围后重试。');
        return;
      }

      // Save the uploaded photo directly to local IndexedDB as the try-on avatar base (zero wait, zero quota).
      await saveLocalAvatar(userId, {
        mode: 'L3_FULL_LOCAL',
        blob: photoBlob,
        width: photoMeta?.width ?? 512,
        height: photoMeta?.height ?? 768,
      });
      profileSavedRef.current = true;

      try {
        localStorage.setItem(buildDismissKey(userId), '1');
      } catch {
        // Ignore restricted storage.
      }
      window.dispatchEvent(new CustomEvent('fitcheck:avatar-updated'));
      setOpen(false);
      router.refresh();
    } catch {
      setStepError('保存身材数据失败，请检查网络或浏览器存储权限。');
    } finally {
      setSavingProfile(false);
    }
  }

  if (!open) return null;

  const estimatedSize = recommendSizeLabel(heightCm, weightKg);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#f3efe8]/85 p-2.5 backdrop-blur-sm sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="FitCheck AI 首次使用引导"
    >
      <div className="relative flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-zinc-200/90 bg-white shadow-2xl">
        {/* Header: Brand + 3-step indicator */}
        <div className="border-b border-zinc-100 px-4 pb-4 pt-4 text-center sm:px-8 sm:pb-5 sm:pt-6">
          <div className="inline-flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-zinc-900 text-[11px] font-bold tracking-wider text-amber-50">
              FC
            </span>
            <span className="text-base font-bold tracking-tight text-zinc-900">
              FitCheck AI · 专属试衣档案
            </span>
          </div>
          <p className="mt-1 text-[11px] text-zinc-500">
            欢迎你，{username}！只需 3 步建立长期身材记忆与个性化评分权重（原图仅存本机浏览器，零等待、不消耗每日试穿额度）
          </p>

          <div className="mt-4 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-2 text-[11px] sm:mt-5 sm:gap-4 sm:text-xs">
            {(
              [
                { num: 1, label: '上传照片' },
                { num: 2, label: '身材数据' },
                { num: 3, label: '评分权重' },
              ] as const
            ).map((item, idx) => {
              const isDone = step > item.num;
              const isCurrent = step === item.num;
              return (
                <div key={item.num} className="flex items-center gap-1.5 sm:gap-2">
                  <span
                    className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold transition ${
                      isDone
                        ? 'bg-emerald-600 text-white'
                        : isCurrent
                          ? 'bg-zinc-900 text-amber-50 ring-4 ring-amber-100'
                          : 'bg-zinc-100 text-zinc-400'
                    }`}
                  >
                    {isDone ? '✓' : item.num}
                  </span>
                  <span
                    className={`font-medium ${
                      isCurrent ? 'text-zinc-900' : isDone ? 'text-emerald-700' : 'text-zinc-400'
                    }`}
                  >
                    {item.label}
                  </span>
                  {idx < 2 ? <span className="ml-0.5 hidden h-px w-5 bg-zinc-200 sm:inline-block" /> : null}
                </div>
              );
            })}
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-8 sm:py-6">
          {step === 1 ? (
            <div className="space-y-4 text-center">
              <div>
                <h2 className="text-lg font-bold text-zinc-900">
                  {photoDataUrl ? '照片已准备就绪' : '上传一张你的个人全身照'}
                </h2>
                <p className="mt-1 text-xs text-zinc-500">
                  原图仅存本机浏览器 IndexedDB，直接作为试衣底座，零等待、不消耗每日试穿额度
                </p>
              </div>

              <label
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={handleDrop}
                className={`group relative mx-auto flex h-72 w-full max-w-sm cursor-pointer flex-col items-center justify-center overflow-hidden rounded-2xl border-2 border-dashed transition ${
                  dragging
                    ? 'border-orange-400 bg-orange-50/50'
                    : photoDataUrl
                      ? 'border-zinc-200 bg-zinc-50'
                      : 'border-zinc-300 bg-zinc-50/60 hover:border-zinc-400 hover:bg-amber-50/30'
                }`}
              >
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="sr-only"
                  onChange={(e) => void ingestPhotoFile(e.target.files?.[0])}
                />
                {photoDataUrl ? (
                  <>
                    <img
                      src={photoDataUrl}
                      alt="已上传个人参考照片"
                      className="h-full w-full object-contain p-2"
                    />
                    <span className="absolute bottom-3 left-3 right-3 truncate rounded-full bg-zinc-900/75 px-3 py-1 text-[11px] font-medium text-white backdrop-blur-xs">
                      {photoMeta?.name} · 已在本地压缩准备就绪（点击可重选）
                    </span>
                  </>
                ) : (
                  <div className="space-y-2 p-6 text-xs text-zinc-500">
                    <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-100 text-lg font-bold text-orange-700">
                      +
                    </div>
                    <div className="font-semibold text-zinc-800">
                      {uploadingPhoto ? '正在本地压缩处理...' : '点击或拖拽上传个人全身照'}
                    </div>
                    <p className="text-[11px] text-zinc-400">支持 JPG / PNG / WebP，建议正面站立、光线均匀</p>
                  </div>
                )}
              </label>
            </div>
          ) : null}

          {step === 2 ? (
            <div className="space-y-5">
              <div className="text-center">
                <h2 className="text-lg font-bold text-zinc-900">设置你的个人身材数据</h2>
                <p className="mt-1 text-xs text-zinc-500">
                  自动存入「身材与衣橱记忆」长期保存，后续可随时修改；原图仅存本机浏览器，零等待、不消耗每日试穿额度
                </p>
              </div>

              {/* Required sliders: Height & Weight */}
              <div className="grid gap-4 rounded-2xl border border-amber-200/80 bg-amber-50/40 p-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-zinc-800">身高 *（必填）</span>
                    <span className="font-mono text-sm font-bold text-orange-700">
                      {heightInput.trim() ? `${heightInput} cm` : '-- cm'}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={140}
                    max={200}
                    value={Math.min(200, Math.max(140, heightCm))}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setHeightCm(val);
                      setHeightInput(String(val));
                    }}
                    className="w-full accent-zinc-900"
                  />
                  <input
                    type="number"
                    min={120}
                    max={230}
                    placeholder="120 ~ 230"
                    value={heightInput}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setHeightInput(raw);
                      const num = Number(raw);
                      if (raw.trim() && Number.isFinite(num)) {
                        setHeightCm(num);
                      }
                    }}
                    className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900"
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-zinc-800">体重 *（必填）</span>
                    <span className="font-mono text-sm font-bold text-orange-700">
                      {weightInput.trim() ? `${weightInput} kg` : '-- kg'}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={35}
                    max={120}
                    value={Math.min(120, Math.max(35, weightKg))}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setWeightKg(val);
                      setWeightInput(String(val));
                    }}
                    className="w-full accent-zinc-900"
                  />
                  <input
                    type="number"
                    min={25}
                    max={250}
                    placeholder="25 ~ 250"
                    value={weightInput}
                    onChange={(e) => {
                      const raw = e.target.value;
                      setWeightInput(raw);
                      const num = Number(raw);
                      if (raw.trim() && Number.isFinite(num)) {
                        setWeightKg(num);
                      }
                    }}
                    className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-900"
                  />
                </div>

                <div className="flex items-center justify-center gap-2 text-xs text-zinc-600 sm:col-span-2">
                  <span>根据当前数据预估常穿尺码：</span>
                  <span className="rounded-md bg-zinc-900 px-2.5 py-0.5 font-bold text-amber-50">
                    {estimatedSize}
                  </span>
                </div>
              </div>

              {/* Optional measurements */}
              <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                <label className="space-y-1">
                  <span className="font-medium text-zinc-700">净胸围 (cm)</span>
                  <input
                    type="number"
                    placeholder="选填"
                    value={chestCm}
                    onChange={(e) => setChestCm(e.target.value)}
                    className="w-full rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-zinc-700">净腰围 (cm)</span>
                  <input
                    type="number"
                    placeholder="选填"
                    value={waistCm}
                    onChange={(e) => setWaistCm(e.target.value)}
                    className="w-full rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-zinc-700">净臀围 (cm)</span>
                  <input
                    type="number"
                    placeholder="选填"
                    value={hipCm}
                    onChange={(e) => setHipCm(e.target.value)}
                    className="w-full rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-medium text-zinc-700">肩宽 (cm)</span>
                  <input
                    type="number"
                    placeholder="选填"
                    value={shoulderCm}
                    onChange={(e) => setShoulderCm(e.target.value)}
                    className="w-full rounded-lg border border-zinc-300 px-2.5 py-1.5 text-xs"
                  />
                </label>
              </div>

              {/* Optional body shape chips */}
              <div className="space-y-2 text-xs">
                <span className="font-medium text-zinc-700">身型特征标签（选填）</span>
                <div className="flex flex-wrap gap-2">
                  {BODY_SHAPE_OPTIONS.map((tag) => {
                    const active = bodyShape === tag;
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => setBodyShape(active ? '' : tag)}
                        className={`rounded-full border px-3 py-1 text-[11px] font-medium transition ${
                          active
                            ? 'border-zinc-900 bg-zinc-900 text-amber-50'
                            : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400'
                        }`}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : null}

          {step === 3 ? (
            <div className="space-y-4">
              <div className="text-center">
                <h2 className="text-lg font-bold text-zinc-900">排序你的买前评分权重</h2>
                <p className="mt-1 text-xs text-zinc-500">
                  不同人买衣服在意点不同，排好顺序后 AI 会按你的权重打分；后续可在「身材与衣橱记忆」中随时修改
                </p>
              </div>
              <PriorityRankingEditor
                value={priorityRanking}
                onChange={setPriorityRanking}
                preferences={dimensionPreferences}
                onPreferencesChange={setDimensionPreferences}
                disabled={savingProfile}
              />
            </div>
          ) : null}

          {stepError ? (
            <div className="mt-4 space-y-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-left text-xs text-red-700">
              <div className="font-semibold">{stepError}</div>
            </div>
          ) : null}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-zinc-100 bg-zinc-50/70 px-4 py-3 sm:gap-3 sm:px-8 sm:py-4">
          <button
            type="button"
            onClick={handleDismiss}
            className="text-xs font-medium text-zinc-500 transition hover:text-zinc-900"
          >
            先逛逛，跳过引导
          </button>

          <div className="flex items-center gap-2.5">
            {step === 2 ? (
              <button
                type="button"
                disabled={savingProfile}
                onClick={() => {
                  setStepError(null);
                  setStep(1);
                }}
                className="rounded-xl border border-zinc-300 bg-white px-4 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
              >
                上一步
              </button>
            ) : null}

            {step === 3 ? (
              <button
                type="button"
                disabled={savingProfile}
                onClick={() => {
                  setStepError(null);
                  setStep(2);
                }}
                className="rounded-xl border border-zinc-300 bg-white px-4 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
              >
                上一步
              </button>
            ) : null}

            {step === 1 ? (
              <button
                type="button"
                disabled={!photoDataUrl || uploadingPhoto}
                onClick={() => {
                  setStepError(null);
                  setStep(2);
                }}
                className="rounded-xl bg-zinc-900 px-5 py-2 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-40"
              >
                下一步
              </button>
            ) : null}

            {step === 2 ? (
              <button
                type="button"
                onClick={() => {
                  setStepError(null);
                  if (validateBodyMeasurements()) {
                    setStep(3);
                  }
                }}
                className="rounded-xl bg-zinc-900 px-5 py-2 text-xs font-semibold text-white hover:bg-zinc-800"
              >
                下一步
              </button>
            ) : null}

            {step === 3 ? (
              <button
                type="button"
                disabled={savingProfile}
                onClick={() => void saveProfileAndEnterWorkbench()}
                className="rounded-xl bg-zinc-900 px-5 py-2 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-40"
              >
                {savingProfile ? '正在保存档案...' : '完成并进入工作台'}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
