export default function ProfileLoading() {
  return (
    <div aria-busy="true" aria-label="正在加载身材与衣橱记忆" className="space-y-6">
      <div className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="h-7 w-48 animate-pulse rounded-lg bg-zinc-200/80" />
        <div className="mt-2 h-4 w-80 max-w-full animate-pulse rounded bg-zinc-100" />
        <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="h-16 animate-pulse rounded-xl bg-zinc-100" />
          <div className="h-16 animate-pulse rounded-xl bg-zinc-100" />
          <div className="h-16 animate-pulse rounded-xl bg-zinc-100" />
          <div className="h-16 animate-pulse rounded-xl bg-zinc-100" />
        </div>
      </div>

      <div className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-xs sm:p-8">
        <div className="h-6 w-36 animate-pulse rounded-lg bg-zinc-200/80" />
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="h-36 animate-pulse rounded-xl bg-zinc-100" />
          <div className="h-36 animate-pulse rounded-xl bg-zinc-100" />
          <div className="h-36 animate-pulse rounded-xl bg-zinc-100" />
          <div className="h-36 animate-pulse rounded-xl bg-zinc-100" />
        </div>
      </div>
    </div>
  );
}
