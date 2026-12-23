import type { PendingImportReview } from "../handshake/pending-imports";
import { ACTION_LABELS, describeAction } from "../lib/action-description";

interface ReviewCardProps {
  record: PendingImportReview;
  busy: boolean;
  onApprove: (importId: string) => void;
  onDecline: (importId: string) => void;
}

export function ReviewCard({ record, busy, onApprove, onDecline }: ReviewCardProps) {
  const workflow = record.package.workflow;
  const summary = workflow.actions.reduce<Record<string, number>>((counts, action) => {
    counts[action.type] = (counts[action.type] ?? 0) + 1;
    return counts;
  }, {});
  const expiresAt = record.package.share.expiresAt;

  return (
    <article className="review-card" aria-label={`Import request for ${workflow.name}`}>
      <div className="review-topline">
        <span className="eyebrow">Import request</span>
        <span className="chip chip-accent">
          {record.package.share.permission === "duplicate" ? "Can import" : "View only"}
        </span>
      </div>

      <h2 className="workflow-name">{workflow.name}</h2>
      <p className="origin-line">
        {workflow.website.origin}
        <span className="dot">·</span>
        {workflow.actions.length} action{workflow.actions.length === 1 ? "" : "s"}
      </p>

      <div className="chips">
        {Object.entries(summary).map(([type, count]) => (
          <span className="chip" key={type}>
            {ACTION_LABELS[type] ?? type} × {count}
          </span>
        ))}
      </div>

      <p className="meta-line">
        {record.package.share.sharedBy ? `Shared by ${record.package.share.sharedBy}` : "Shared link"}
        <span className="dot">·</span>
        {expiresAt
          ? `Expires ${new Date(expiresAt).toLocaleString(undefined, {
              month: "short",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            })}`
          : "No link expiry"}
      </p>

      <details className="steps">
        <summary>
          Review all {workflow.actions.length} step
          {workflow.actions.length === 1 ? "" : "s"}
        </summary>
        <ol className="steps-list">
          {workflow.actions.map((action, index) => (
            <li key={action.id}>
              <span className="step-index">{String(index + 1).padStart(2, "0")}</span>
              <span className="step-type">{ACTION_LABELS[action.type] ?? action.type}</span>
              <span className="step-desc">
                {describeAction(action)}
                <span className="step-origin">
                  {action.origin.replace(/^https?:\/\//, "")}
                </span>
              </span>
            </li>
          ))}
        </ol>
      </details>

      <ul className="warnings">
        {record.warnings.map((warning) => (
          <li key={warning}>{warning}</li>
        ))}
      </ul>

      <div className="review-actions">
        <button
          className="btn btn-primary"
          disabled={busy}
          onClick={() => onApprove(record.importId)}
        >
          {busy ? "Working…" : "Import workflow"}
        </button>
        <button
          className="btn btn-ghost"
          disabled={busy}
          onClick={() => onDecline(record.importId)}
        >
          Decline
        </button>
      </div>
      <p className="fine-print">Nothing runs until you start a replay yourself.</p>
    </article>
  );
}
