export default function HomeLoading() {
  return (
    <div
      aria-busy="true"
      aria-label="正在加载穿搭工作台"
      className="grid min-h-[600px] gap-3 rounded-2xl border border-zinc-200/90 bg-[#f6f3ee] p-3 sm:gap-4 sm:rounded-3xl sm:p-5 lg:min-h-[calc(100vh-125px)] lg:grid-cols-12"
    >
      <div className="space-y-4 rounded-2xl border border-zinc-200 bg-white p-4 shadow-xs lg:col-span-3">
        <div className="h-6 w-28 animate-pulse rounded-lg bg-zinc-200/80" />
        <div className="flex flex-wrap gap-2">
          <div className="h-7 w-14 animate-pulse rounded-full bg-zinc-100" />
          <div className="h-7 w-14 animate-pulse rounded-full bg-zinc-100" />
          <div className="h-7 w-14 animate-pulse rounded-full bg-zinc-100" />
        </div>
        <div className="h-10 w-full animate-pulse rounded-xl bg-zinc-200/70" />
        <div className="grid grid-cols-2 gap-3 pt-2">
          <div className="h-28 animate-pulse rounded-xl bg-zinc-100" />
          <div className="h-28 animate-pulse rounded-xl bg-zinc-100" />
        </div>
      </div>

      <div className="flex flex-col gap-3 rounded-2xl border border-zinc-200 bg-white p-4 shadow-xs lg:col-span-5">
        <div className="flex items-center justify-between">
          <div className="h-6 w-36 animate-pulse rounded-full bg-zinc-200/80" />
          <div className="h-6 w-20 animate-pulse rounded-full bg-amber-100/80" />
        </div>
        <div className="min-h-[420px] flex-1 animate-pulse rounded-2xl bg-[#f2efea]" />
        <div className="h-10 w-full animate-pulse rounded-xl bg-zinc-200/70" />
      </div>

      <div className="space-y-4 rounded-2xl border border-zinc-200 bg-white p-4 shadow-xs lg:col-span-4">
        <div className="h-6 w-32 animate-pulse rounded-lg bg-zinc-200/80" />
        <div className="h-24 w-full animate-pulse rounded-xl bg-zinc-100" />
        <div className="h-10 w-full animate-pulse rounded-full bg-zinc-200/70" />
        <div className="space-y-2.5 pt-2">
          <div className="h-4 w-full animate-pulse rounded bg-zinc-100" />
          <div className="h-4 w-5/6 animate-pulse rounded bg-zinc-100" />
          <div className="h-4 w-4/6 animate-pulse rounded bg-zinc-100" />
        </div>
      </div>
    </div>
  );
}
