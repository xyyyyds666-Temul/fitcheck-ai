export default function CompareLoading() {
  return (
    <div aria-busy="true" aria-label="正在加载跨平台 PK 擂台" className="space-y-6">
      <div className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-xs">
        <div className="h-7 w-44 animate-pulse rounded-lg bg-zinc-200/80" />
        <div className="mt-2 h-4 w-72 max-w-full animate-pulse rounded bg-zinc-100" />
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="h-80 animate-pulse rounded-2xl border border-zinc-200 bg-white" />
        <div className="h-80 animate-pulse rounded-2xl border border-zinc-200 bg-white" />
        <div className="h-80 animate-pulse rounded-2xl border border-zinc-200 bg-white" />
        <div className="h-80 animate-pulse rounded-2xl border border-zinc-200 bg-white" />
      </div>
    </div>
  );
}
