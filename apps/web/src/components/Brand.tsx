export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <span
        aria-hidden="true"
        className="grid h-9 w-9 place-items-center rounded-[11px] bg-gradient-to-br from-brand to-brand-2 text-[15px] font-extrabold text-white shadow-[0_8px_24px_rgba(124,92,255,0.35)]"
      >
        T
      </span>
      <div className="leading-tight">
        <span className="block text-[13px] font-bold tracking-[0.16em] text-white">
          TRACE
        </span>
        {!compact ? (
          <span className="block text-[10px] text-slate-500">
            Record once. Replay anywhere.
          </span>
        ) : null}
      </div>
    </div>
  );
}
