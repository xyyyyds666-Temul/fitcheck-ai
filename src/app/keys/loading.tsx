export default function KeysLoading() {
  return (
    <div aria-busy="true" aria-label="正在加载个人 API 密钥管理" className="space-y-6">
      <div className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="h-7 w-48 animate-pulse rounded-lg bg-zinc-200/80" />
        <div className="mt-2 h-4 w-96 max-w-full animate-pulse rounded bg-zinc-100" />
        <div className="mt-6 grid gap-5 md:grid-cols-2">
          <div className="h-64 animate-pulse rounded-2xl bg-zinc-100" />
          <div className="h-64 animate-pulse rounded-2xl bg-zinc-100" />
        </div>
      </div>
    </div>
  );
}
