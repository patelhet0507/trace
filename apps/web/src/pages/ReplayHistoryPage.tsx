import { useCallback, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { replaysApi, workflowsApi } from "../api/endpoints";
import { ReplayStatusBadge } from "../components/ReplayStatusBadge";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  LoadingBlock,
  PageHeader,
  Select,
} from "../components/ui";
import { useAsyncData } from "../hooks/useAsyncData";
import { formatDateTime } from "../lib/format";

const PAGE_SIZE = 25;

export function ReplayHistoryPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const workflowFilter = searchParams.get("workflow_id") ?? "";
  const [offset, setOffset] = useState(0);

  const load = useCallback(async () => {
    const [replays, workflows] = await Promise.all([
      replaysApi.list({
        workflow_id: workflowFilter || undefined,
        limit: PAGE_SIZE,
        offset,
      }),
      workflowsApi.list({ limit: 100 }),
    ]);
    return { replays, workflows: workflows.items };
  }, [workflowFilter, offset]);

  const { data, error, loading, refresh } = useAsyncData(load, [workflowFilter, offset]);
  const runs = data?.replays.items ?? [];
  const workflows = data?.workflows ?? [];
  const workflowNames = new Map(workflows.map((workflow) => [workflow.id, workflow.name]));
  const total = data?.replays.total ?? 0;
  const filterName = workflowFilter
    ? (workflowNames.get(workflowFilter) ?? "Selected workflow")
    : null;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Activity"
        title="Replay history"
        description="Every replay run recorded in your TRACE account, with its real status and per-step results."
        actions={
          <Button variant="secondary" size="sm" onClick={refresh} disabled={loading}>
            Refresh
          </Button>
        }
      />

      {error ? <ErrorBanner message={error.message} onRetry={refresh} /> : null}

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Select
          aria-label="Filter replays by workflow"
          value={workflowFilter}
          onChange={(event) => {
            const value = event.target.value;
            setOffset(0);
            if (value) setSearchParams({ workflow_id: value });
            else setSearchParams({});
          }}
          className="sm:max-w-xs"
        >
          <option value="">All workflows</option>
          {workflowFilter && !workflowNames.has(workflowFilter) ? (
            <option value={workflowFilter}>{filterName}</option>
          ) : null}
          {workflows.map((workflow) => (
            <option key={workflow.id} value={workflow.id}>
              {workflow.name}
            </option>
          ))}
        </Select>
        {filterName ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setOffset(0);
              setSearchParams({});
            }}
          >
            Clear filter
          </Button>
        ) : null}
      </div>

      {loading && !data ? <LoadingBlock label="Loading replay history…" /> : null}

      {!loading && runs.length === 0 ? (
        <EmptyState
          title="No replay runs yet"
          description="Replay runs appear here when a TRACE client records them through the API. The extension's replay engine currently keeps its runs local."
        />
      ) : null}

      <div className="space-y-3">
        {runs.map((run) => (
          <Card key={run.id} className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to={`/app/workflows/${run.workflow_id}`}
                    className="truncate text-sm font-semibold text-white hover:text-[#d7d0ff]"
                  >
                    {workflowNames.get(run.workflow_id) ?? "Unknown workflow"}
                  </Link>
                  <ReplayStatusBadge status={run.status} />
                  <Badge>{run.steps.length} steps</Badge>
                </div>
                <p className="mt-1 text-[10.5px] text-slate-500">
                  Created {formatDateTime(run.created_at)} · Started{" "}
                  {formatDateTime(run.started_at)} · Finished{" "}
                  {formatDateTime(run.finished_at)}
                </p>
                {run.error_message ? (
                  <p className="mt-2 rounded-lg border border-rose-400/20 bg-rose-400/[0.06] px-2.5 py-1.5 text-[11px] text-rose-200">
                    {run.error_message}
                  </p>
                ) : null}
              </div>
              <span className="font-mono text-[9.5px] text-slate-600">
                {run.id.slice(0, 8)}
              </span>
            </div>

            <details className="mt-3 border-t border-white/5 pt-3">
              <summary className="cursor-pointer text-[11px] font-medium text-slate-400 hover:text-slate-200">
                Step results
              </summary>
              {run.steps.length === 0 ? (
                <p className="mt-2 text-[11px] text-slate-500">
                  No step results were recorded for this run.
                </p>
              ) : (
                <ul className="mt-2 space-y-1.5">
                  {run.steps.map((step) => (
                    <li
                      key={step.id}
                      className="flex flex-wrap items-center gap-2 rounded-lg bg-white/[0.02] px-2.5 py-1.5 text-[11px]"
                    >
                      <span className="tabular-nums text-slate-600">
                        {String(step.sequence).padStart(2, "0")}
                      </span>
                      <span className="text-slate-300">{step.action_type}</span>
                      <ReplayStatusBadge status={step.status} />
                      {step.error_message ? (
                        <span className="text-rose-300">{step.error_message}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </details>
          </Card>
        ))}
      </div>

      {total > PAGE_SIZE ? (
        <div className="flex items-center justify-between gap-3 border-t border-white/5 pt-4 text-[11px] text-slate-500">
          <span>
            {offset + 1}–{Math.min(offset + PAGE_SIZE, total)} of {total}
          </span>
          <div className="flex gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={offset === 0 || loading}
              onClick={() => setOffset((value) => Math.max(0, value - PAGE_SIZE))}
            >
              Previous
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={offset + PAGE_SIZE >= total || loading}
              onClick={() => setOffset((value) => value + PAGE_SIZE)}
            >
              Next
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
