'use client';

import Link from 'next/link';
import { useEffect, useRef } from 'react';
import type { ErrorDiagnosisItem } from '@/lib/byok-store';

interface ApiErrorDiagnosisModalProps {
  open: boolean;
  errorMessage: string;
  diagnosis: ErrorDiagnosisItem | null;
  onClose: () => void;
}

export function ApiErrorDiagnosisModal({
  open,
  errorMessage,
  diagnosis,
  onClose,
}: ApiErrorDiagnosisModalProps) {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    closeBtnRef.current?.focus();
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="模型调用失败原因与排查建议"
      onClick={onClose}
    >
      <div
        className="max-h-[92dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-2xl border border-red-200 bg-white p-4 shadow-xl sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-red-100 px-2.5 py-0.5 text-[11px] font-bold text-red-800">
              调用失败
            </span>
            {diagnosis ? (
              <span className="font-mono text-[11px] font-semibold text-zinc-500">
                {diagnosis.code}
              </span>
            ) : null}
          </div>
          <h3 className="text-base font-bold text-zinc-900">
            {diagnosis?.title ?? '模型调用失败'}
          </h3>
          <p className="text-xs text-red-700">{errorMessage}</p>
        </div>

        {diagnosis ? (
          <div className="space-y-2.5 rounded-xl border border-zinc-200 bg-zinc-50 p-3.5 text-xs">
            <div>
              <div className="font-semibold text-zinc-800">可能原因</div>
              <p className="mt-0.5 leading-relaxed text-zinc-600">{diagnosis.reason}</p>
            </div>
            <div className="border-t border-zinc-200/80 pt-2">
              <div className="font-semibold text-zinc-800">怎么解决</div>
              <p className="mt-0.5 leading-relaxed text-zinc-600">{diagnosis.fix}</p>
            </div>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <Link
            href="/keys"
            onClick={onClose}
            className="rounded-xl bg-orange-600 px-4 py-2 text-xs font-semibold text-white hover:bg-orange-700"
          >
            前往个人 API 密钥管理
          </Link>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            className="rounded-xl border border-zinc-300 bg-white px-4 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
          >
            知道了
          </button>
        </div>
      </div>
    </div>
  );
}
