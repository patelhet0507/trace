import { useCallback } from "react";
import { Link } from "react-router-dom";
import { overviewApi } from "../api/endpoints";
import { ReplayStatusBadge } from "../components/ReplayStatusBadge";
import {
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  PageHeader,
  SkeletonCards,
  StatCard,
} from "../components/ui";
import { useAsyncData } from "../hooks/useAsyncData";
import { formatDateTime } from "../lib/format";

export function OverviewPage() {
  const load = useCallback(() => overviewApi.get(), []);
  const { data, error, loading, refresh } = useAsyncData(load, []);

  const finished = data
    ? data.replay_succeeded_count + data.replay_failed_count
    : 0;
  const successRate =
    data && finished > 0
      ? `${Math.round((data.replay_succeeded_count / finished) * 100)}%`
      : "—";

  return (
    <div className="space-y-7">
      <PageHeader
        eyebrow="Workspace"
        title="Overview"
        description="A live snapshot of your workflows, replays and shared links."
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={refresh} disabled={loading}>
              Refresh
            </Button>
            <Link to="/app/workflows">
              <Button size="sm">Open workflow library</Button>
            </Link>
          </>
        }
      />

      {error ? <ErrorBanner message={error.message} onRetry={refresh} /> : null}

      {loading && !data ? <SkeletonCards count={4} /> : null}

      {data ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label="Workflows"
              value={data.workflow_count}
              hint="Saved in your library"
            />
            <StatCard
              label="Replay runs"
              value={data.replay_count}
              hint={
                data.replay_active_count > 0
                  ? `${data.replay_active_count} active right now`
                  : "None running right now"
              }
            />
            <StatCard
              label="Success rate"
              value={successRate}
              hint={`${data.replay_succeeded_count} succeeded · ${data.replay_failed_count} failed`}
            />
            <StatCard
              label="Shared with me"
              value={data.shared_with_me_count}
              hint={`${data.share_count} share link${data.share_count === 1 ? "" : "s"} created by you`}
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="p-5">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-white">Recent workflows</h2>
                <Link
                  to="/app/workflows"
                  className="text-[11px] font-semibold text-brand-2 hover:underline"
                >
                  View all →
                </Link>
              </div>
              {data.recent_workflows.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title="No workflows yet"
                    description="Record a workflow in the TRACE extension or import one from a shared link."
                  />
                </div>
              ) : (
                <ul className="mt-3 divide-y divide-white/5">
                  {data.recent_workflows.map((workflow) => (
                    <li key={workflow.id}>
                      <Link
                        to={`/app/workflows/${workflow.id}`}
                        className="flex items-center justify-between gap-3 rounded-lg px-1 py-3 transition hover:bg-white/[0.025]"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-[12.5px] font-medium text-slate-200">
                            {workflow.name}
                          </p>
                          <p className="mt-0.5 truncate text-[10.5px] text-slate-500">
                            {workflow.website_origin} · {workflow.action_count} actions
                          </p>
                        </div>
                        <span className="flex-none text-[10px] text-slate-600">
                          {formatDateTime(workflow.updated_at)}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card className="p-5">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-white">Recent replays</h2>
                <Link
                  to="/app/replays"
                  className="text-[11px] font-semibold text-brand-2 hover:underline"
                >
                  View history →
                </Link>
              </div>
              {data.recent_replays.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title="No replay runs yet"
                    description="Replay runs recorded through the TRACE API will appear here with their real status."
                  />
                </div>
              ) : (
                <ul className="mt-3 divide-y divide-white/5">
                  {data.recent_replays.map((replay) => (
                    <li
                      key={replay.id}
                      className="flex items-center justify-between gap-3 py-3"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-[12.5px] font-medium text-slate-200">
                          {replay.workflow_name}
                        </p>
                        <p className="mt-0.5 text-[10.5px] text-slate-500">
                          {formatDateTime(replay.created_at)}
                        </p>
                      </div>
                      <ReplayStatusBadge status={replay.status} />
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          <Card className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-semibold text-white">Shared with you</h2>
              <p className="mt-1 text-[11.5px] text-slate-500">
                {data.shared_with_me_count === 0
                  ? "No invited workflow shares are waiting for your account."
                  : `${data.shared_with_me_count} workflow share${data.shared_with_me_count === 1 ? "" : "s"} are waiting for your account.`}
              </p>
            </div>
            <Link to="/app/shared">
              <Button variant="secondary" size="sm">
                Open shared workflows
              </Button>
            </Link>
          </Card>
        </>
      ) : null}
    </div>
  );
}
