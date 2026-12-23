import type { WorkflowStep } from "../api/types";
import {
  ACTION_LABELS,
  describeStep,
  stepOrigin,
  stepPrivacyBadge,
} from "../lib/actions";
import { formatTime } from "../lib/format";

const BADGE_TONES: Record<string, string> = {
  muted: "border-white/10 bg-white/[0.04] text-slate-500",
  warn: "border-amber-400/30 bg-amber-400/10 text-amber-200",
  ok: "border-emerald-400/30 bg-emerald-400/10 text-emerald-300",
};

export function ActionTimeline({
  steps,
  emptyLabel = "No steps in this version.",
}: {
  steps: WorkflowStep[];
  emptyLabel?: string;
}) {
  if (steps.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-white/10 px-4 py-6 text-center text-xs text-slate-500">
        {emptyLabel}
      </p>
    );
  }
  return (
    <ol className="relative ml-2 border-l border-white/10">
      {steps.map((step, index) => {
        const badge = stepPrivacyBadge(step);
        const origin = stepOrigin(step);
        const timestamp =
          typeof step.action.timestamp === "string" ? step.action.timestamp : undefined;
        return (
          <li key={step.id} className="relative pb-5 pl-5 last:pb-0">
            <span
              aria-hidden="true"
              className="absolute -left-[5px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-panel bg-brand"
            />
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="text-[10px] tabular-nums text-slate-600">
                {String(index + 1).padStart(2, "0")}
              </span>
              <strong className="text-[12px] font-semibold text-slate-200">
                {ACTION_LABELS[step.action_type] ?? step.action_type}
              </strong>
              {origin ? (
                <span className="text-[10px] text-slate-500">{origin}</span>
              ) : null}
              <span className="text-[10px] text-slate-600">{formatTime(timestamp)}</span>
              {badge ? (
                <span
                  className={`rounded-full border px-1.5 py-px text-[8.5px] font-semibold uppercase tracking-[0.05em] ${BADGE_TONES[badge.tone]}`}
                >
                  {badge.label}
                </span>
              ) : null}
            </div>
            <p className="mt-1 break-words text-[11.5px] leading-5 text-slate-400">
              {describeStep(step)}
            </p>
          </li>
        );
      })}
    </ol>
  );
}
