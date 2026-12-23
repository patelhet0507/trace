import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import { workflowsApi } from "../api/endpoints";
import type { WorkflowSummary } from "../api/types";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Input,
  LoadingBlock,
  PageHeader,
  Select,
  SuccessBanner,
} from "../components/ui";
import { useAsyncData } from "../hooks/useAsyncData";
import { useDebouncedValue } from "../hooks/useDebouncedValue";
import { formatDate } from "../lib/format";

const PAGE_SIZE = 20;

const SORT_OPTIONS = [
  { value: "updated_desc", label: "Recently updated" },
  { value: "created_desc", label: "Newest first" },
  { value: "name_asc", label: "Name A–Z" },
  { value: "name_desc", label: "Name Z–A" },
];

export function WorkflowsPage() {
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search, 300);
  const [sort, setSort] = useState("updated_desc");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [offset, setOffset] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(
    () =>
      workflowsApi.list({
        search: debouncedSearch || undefined,
        sort,
        favorite: favoritesOnly ? true : undefined,
        limit: PAGE_SIZE,
        offset,
      }),
    [debouncedSearch, sort, favoritesOnly, offset],
  );
  const { data, error, loading, refresh } = useAsyncData(load, [
    debouncedSearch,
    sort,
    favoritesOnly,
    offset,
  ]);

  const toggleFavorite = async (workflow: WorkflowSummary) => {
    setBusyId(workflow.id);
    setNotice(null);
    try {
      await workflowsApi.update(workflow.id, {
        is_favorite: !workflow.is_favorite,
      });
      setNotice(
        workflow.is_favorite
          ? `Removed “${workflow.name}” from favorites.`
          : `Added “${workflow.name}” to favorites.`,
      );
      refresh();
    } catch (reason) {
      setNotice(reason instanceof Error ? reason.message : "Could not update the workflow.");
    } finally {
      setBusyId(null);
    }
  };

  const resetFilters = () => {
    setSearch("");
    setFavoritesOnly(false);
    setOffset(0);
  };

  const items = data?.items ?? [];
  const total = data?.total ?? 0;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Library"
        title="Workflows"
        description="Every workflow saved to your account, with real versions and action counts."
        actions={
          <Button variant="secondary" size="sm" onClick={refresh} disabled={loading}>
            Refresh
          </Button>
        }
      />

      {error ? <ErrorBanner message={error.message} onRetry={refresh} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Input
          type="search"
          aria-label="Search workflows"
          placeholder="Search by name or website…"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setOffset(0);
          }}
          className="sm:max-w-sm"
        />
        <Select
          aria-label="Sort workflows"
          value={sort}
          onChange={(event) => {
            setSort(event.target.value);
            setOffset(0);
          }}
          className="sm:w-44"
        >
          {SORT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
        <Button
          variant={favoritesOnly ? "primary" : "secondary"}
          size="sm"
          aria-pressed={favoritesOnly}
          onClick={() => {
            setFavoritesOnly((value) => !value);
            setOffset(0);
          }}
        >
          ★ Favorites
        </Button>
      </div>

      {loading && !data ? <LoadingBlock label="Loading workflows…" /> : null}

      {!loading && items.length === 0 ? (
        <EmptyState
          title={
            search || favoritesOnly ? "No matching workflows" : "No workflows yet"
          }
          description={
            search || favoritesOnly
              ? "Try a different search or clear the filters."
              : "Record a workflow in the TRACE extension or import one from a shared link; it will appear here."
          }
          action={
            search || favoritesOnly ? (
              <Button variant="secondary" size="sm" onClick={resetFilters}>
                Clear filters
              </Button>
            ) : undefined
          }
        />
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        {items.map((workflow) => (
          <Card
            key={workflow.id}
            className="group flex flex-col p-5 transition hover:border-brand/30"
          >
            <div className="flex items-start justify-between gap-2">
              <Link to={`/app/workflows/${workflow.id}`} className="min-w-0 flex-1">
                <h2 className="truncate text-sm font-semibold text-white group-hover:text-[#d7d0ff]">
                  {workflow.name}
                </h2>
                <p className="mt-0.5 truncate text-[10.5px] text-slate-500">
                  {workflow.website_origin}
                </p>
              </Link>
              <button
                type="button"
                disabled={busyId === workflow.id}
                aria-pressed={workflow.is_favorite}
                aria-label={
                  workflow.is_favorite
                    ? `Remove ${workflow.name} from favorites`
                    : `Add ${workflow.name} to favorites`
                }
                onClick={() => void toggleFavorite(workflow)}
                className={
                  workflow.is_favorite
                    ? "text-lg leading-none text-amber-300 transition hover:scale-110"
                    : "text-lg leading-none text-slate-600 transition hover:text-amber-300"
                }
              >
                ★
              </button>
            </div>

            {workflow.description ? (
              <p className="mt-3 line-clamp-2 text-[11.5px] leading-5 text-slate-400">
                {workflow.description}
              </p>
            ) : null}

            <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-4">
              <Badge>{workflow.action_count} actions</Badge>
              <Badge tone="brand">v{workflow.latest_version_number}</Badge>
              {workflow.is_favorite ? <Badge tone="warning">Favorite</Badge> : null}
              <span className="ml-auto text-[10px] text-slate-600">
                {formatDate(workflow.updated_at)}
              </span>
            </div>
          </Card>
        ))}
      </div>

      {total > PAGE_SIZE ? (
        <div className="flex items-center justify-between gap-3 border-t border-white/5 pt-4 text-[11px] text-slate-500">
          <span>
            {total === 0 ? 0 : offset + 1}–{Math.min(offset + PAGE_SIZE, total)} of {total}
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
