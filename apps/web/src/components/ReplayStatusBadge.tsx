import { Badge } from "./ui";

export function ReplayStatusBadge({ status }: { status: string }) {
  const normalized = status.toLowerCase();
  if (normalized === "completed")
    return <Badge tone="success">Completed</Badge>;
  if (normalized === "succeeded")
    return <Badge tone="success">Succeeded</Badge>;
  if (normalized === "failed") return <Badge tone="danger">Failed</Badge>;
  if (normalized === "running") return <Badge tone="brand">Running</Badge>;
  if (normalized === "skipped") return <Badge tone="warning">Skipped</Badge>;
  if (normalized === "cancelled") return <Badge tone="warning">Cancelled</Badge>;
  return <Badge tone="neutral">Pending</Badge>;
}
