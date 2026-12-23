import { apiRequest } from "./client";
import type {
  OverviewStats,
  ReplayListResponse,
  ReplayRun,
  Share,
  ShareCreateResponse,
  ShareInboxResponse,
  SharePermission,
  SharePreview,
  ShareAudience,
  TokenResponse,
  User,
  WorkflowDetail,
  WorkflowListResponse,
  WorkflowVersionDetail,
} from "./types";

function query(
  params: Record<string, string | number | boolean | undefined>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const serialized = search.toString();
  return serialized ? `?${serialized}` : "";
}

export const authApi = {
  register: (input: { email: string; password: string; display_name: string }) =>
    apiRequest<TokenResponse>("/api/v1/auth/register", {
      method: "POST",
      body: input,
      auth: false,
    }),
  login: (input: { email: string; password: string }) =>
    apiRequest<TokenResponse>("/api/v1/auth/login", {
      method: "POST",
      body: input,
      auth: false,
    }),
  me: () => apiRequest<User>("/api/v1/auth/me"),
  updateProfile: (input: { display_name: string }) =>
    apiRequest<User>("/api/v1/auth/me", { method: "PATCH", body: input }),
  changePassword: (input: { current_password: string; new_password: string }) =>
    apiRequest<void>("/api/v1/auth/change-password", {
      method: "POST",
      body: input,
    }),
};

export const workflowsApi = {
  list: (params: {
    search?: string;
    sort?: string;
    favorite?: boolean;
    limit?: number;
    offset?: number;
  } = {}) =>
    apiRequest<WorkflowListResponse>(`/api/v1/workflows${query(params)}`),
  get: (id: string) => apiRequest<WorkflowDetail>(`/api/v1/workflows/${id}`),
  create: (input: {
    name: string;
    description?: string;
    website_origin: string;
    actions: unknown[];
    is_favorite?: boolean;
  }) =>
    apiRequest<WorkflowDetail>("/api/v1/workflows", {
      method: "POST",
      body: input,
    }),
  update: (
    id: string,
    input: { name?: string; description?: string | null; is_favorite?: boolean },
  ) =>
    apiRequest<WorkflowDetail>(`/api/v1/workflows/${id}`, {
      method: "PATCH",
      body: input,
    }),
  delete: (id: string) => apiRequest<void>(`/api/v1/workflows/${id}`, { method: "DELETE" }),
  addVersion: (id: string, input: { actions: unknown[]; change_note?: string }) =>
    apiRequest<WorkflowDetail>(`/api/v1/workflows/${id}/versions`, {
      method: "POST",
      body: input,
    }),
  getVersion: (workflowId: string, versionId: string) =>
    apiRequest<WorkflowVersionDetail>(
      `/api/v1/workflows/${workflowId}/versions/${versionId}`,
    ),
  shares: (workflowId: string) =>
    apiRequest<{ items: Share[] }>(`/api/v1/workflows/${workflowId}/shares`),
  createShare: (
    workflowId: string,
    input: {
      permission: SharePermission;
      audience: ShareAudience;
      invited_emails?: string[];
      expires_in_hours?: number;
      version_id?: string;
    },
  ) =>
    apiRequest<ShareCreateResponse>(`/api/v1/workflows/${workflowId}/shares`, {
      method: "POST",
      body: input,
    }),
  revokeShare: (shareId: string) =>
    apiRequest<void>(`/api/v1/shares/${shareId}`, { method: "DELETE" }),
};

export const shareInboxApi = {
  list: () => apiRequest<ShareInboxResponse>("/api/v1/share-inbox"),
  getPackage: (shareId: string) =>
    apiRequest<{ package: unknown }>(
      `/api/v1/share-inbox/${shareId}/package`,
    ),
};

export const publicShareApi = {
  preview: (token: string, signal?: AbortSignal) =>
    apiRequest<{ preview: SharePreview }>(
      `/api/v1/shares/${encodeURIComponent(token)}`,
      { signal, auth: false },
    ).then((body) => body.preview),
  getPackage: (token: string) =>
    apiRequest<{ package: unknown }>(
      `/api/v1/shares/${encodeURIComponent(token)}/package`,
      { auth: false },
    ).then((body) => body.package),
};

export const replaysApi = {
  list: (params: { workflow_id?: string; limit?: number; offset?: number } = {}) =>
    apiRequest<ReplayListResponse>(`/api/v1/replays${query(params)}`),
  get: (id: string) => apiRequest<ReplayRun>(`/api/v1/replays/${id}`),
};

export const overviewApi = {
  get: () => apiRequest<OverviewStats>("/api/v1/overview"),
};
