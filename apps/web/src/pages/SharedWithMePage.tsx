import { useCallback } from "react";
import { shareInboxApi } from "../api/endpoints";
import { ExtensionImport } from "../components/ExtensionImport";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  LoadingBlock,
  PageHeader,
} from "../components/ui";
import { useAsyncData } from "../hooks/useAsyncData";
import { formatDateTime } from "../lib/format";

export function SharedWithMePage() {
  const load = useCallback(() => shareInboxApi.list(), []);
  const { data, error, loading, refresh } = useAsyncData(load, []);
  const items = data?.items ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Inbox"
        title="Shared with me"
        description="Workflows other TRACE users invited you to. The extension validates every import and asks for your approval before anything is saved or replayed."
        actions={
          <Button variant="secondary" size="sm" onClick={refresh} disabled={loading}>
            Refresh
          </Button>
        }
      />

      {error ? <ErrorBanner message={error.message} onRetry={refresh} /> : null}
      {loading && !data ? <LoadingBlock label="Loading shared workflows…" /> : null}

      {!loading && items.length === 0 ? (
        <EmptyState
          title="Nothing shared with you"
          description="When someone invites your account email to a workflow share, it appears here."
        />
      ) : null}

      <div className="space-y-3">
        {items.map((item) => (
          <Card key={item.share_id} className="p-5">
            <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold text-white">
                    {item.workflow_name}
                  </h2>
                  <Badge tone={item.permission === "duplicate" ? "success" : "neutral"}>
                    {item.permission === "duplicate" ? "Can import" : "View only"}
                  </Badge>
                </div>
                <p className="mt-1 text-[11px] text-slate-500">
                  {item.website_origin}
                </p>
                {item.description ? (
                  <p className="mt-2 max-w-xl text-[12px] leading-5 text-slate-400">
                    {item.description}
                  </p>
                ) : null}
                <p className="mt-2 text-[10.5px] text-slate-500">
                  Shared by {item.shared_by_display_name ?? "a TRACE user"} ·{" "}
                  {item.action_count} actions · expires{" "}
                  {formatDateTime(item.expires_at)}
                </p>
              </div>

              <div className="w-full flex-none sm:w-72">
                {item.permission === "duplicate" ? (
                  <ExtensionImport
                    getPackage={() => shareInboxApi.getPackage(item.share_id)}
                    label="Send to TRACE extension"
                  />
                ) : (
                  <p className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5 text-[11px] leading-5 text-slate-500">
                    View-only share. The owner did not allow importing this
                    workflow.
                  </p>
                )}
              </div>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
