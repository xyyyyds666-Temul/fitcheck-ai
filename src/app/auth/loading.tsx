export default function AuthLoading() {
  return (
    <div
      aria-busy="true"
      aria-label="正在加载登录页面"
      className="relative -my-6 min-h-[calc(100vh-112px)] w-full overflow-hidden bg-white"
    >
      <div className="mx-auto flex min-h-[calc(100vh-112px)] max-w-6xl flex-col px-4 pb-8 pt-6 sm:px-10 sm:pb-10 sm:pt-7">
        <div className="h-14 w-52 animate-pulse rounded-xl bg-zinc-100 sm:h-16" />
        <div className="mt-6 w-full max-w-[400px] space-y-5 sm:mt-11">
          <div className="h-9 w-72 animate-pulse rounded-lg bg-zinc-200/70" />
          <div className="space-y-4 rounded-2xl border border-zinc-200/90 bg-white p-5 shadow-sm sm:p-6">
            <div className="h-10 w-full animate-pulse rounded-xl bg-zinc-100" />
            <div className="h-11 w-full animate-pulse rounded-xl bg-zinc-100" />
            <div className="h-11 w-full animate-pulse rounded-xl bg-zinc-100" />
            <div className="h-10 w-full animate-pulse rounded-full bg-zinc-200/70" />
          </div>
        </div>
      </div>
    </div>
  );
}
