export interface User {
  id: string;
  email: string;
  display_name: string;
  created_at: string;
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
  expires_at: string;
  user: User;
}

export interface WorkflowStep {
  id: string;
  action_id: string;
  sequence: number;
  action_type: string;
  action: Record<string, unknown>;
  element_fingerprint: Record<string, unknown> | null;
  expected_condition: Record<string, unknown> | null;
}

export interface WorkflowVersion {
  id: string;
  version_number: number;
  schema_version: string;
  name_snapshot: string;
  description_snapshot: string | null;
  website_origin: string;
  action_count: number;
  change_note: string | null;
  created_by_id: string;
  created_at: string;
}

export interface WorkflowSummary {
  id: string;
  name: string;
  description: string | null;
  website_origin: string;
  is_favorite: boolean;
  action_count: number;
  latest_version_id: string;
  latest_version_number: number;
  created_at: string;
  updated_at: string;
}

export interface WorkflowDetail extends WorkflowSummary {
  versions: WorkflowVersion[];
  latest_steps: WorkflowStep[];
}

export interface WorkflowVersionDetail {
  version: WorkflowVersion;
  steps: WorkflowStep[];
}

export interface WorkflowListResponse {
  items: WorkflowSummary[];
  total: number;
  limit: number;
  offset: number;
}

export type SharePermission = "view" | "duplicate";
export type ShareAudience = "anyone" | "invited";

export interface Share {
  id: string;
  workflow_id: string;
  version_id: string;
  permission: SharePermission;
  audience: ShareAudience;
  invited_emails: string[];
  expires_at: string | null;
  revoked_at: string | null;
  access_count: number;
  last_accessed_at: string | null;
  created_at: string;
}

export interface ShareCreateResponse {
  share: Share;
  token: string;
  share_url: string;
}

export interface SharePreview {
  share_id: string;
  workflow_name: string;
  description: string | null;
  website_origin: string;
  action_count: number;
  action_summary: Record<string, number>;
  permission: SharePermission;
  expires_at: string | null;
  created_at: string;
  shared_by_display_name: string | null;
}

export interface ShareInboxResponse {
  items: SharePreview[];
  total: number;
}

export type ReplayStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export interface ReplayStep {
  id: string;
  sequence: number;
  action_type: string;
  status: "pending" | "running" | "succeeded" | "failed" | "skipped";
  started_at: string | null;
  finished_at: string | null;
  error_message: string | null;
  metadata: Record<string, unknown>;
}

export interface ReplayRun {
  id: string;
  workflow_id: string;
  version_id: string;
  status: ReplayStatus;
  started_at: string | null;
  finished_at: string | null;
  error_message: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  steps: ReplayStep[];
}

export interface ReplayListResponse {
  items: ReplayRun[];
  total: number;
  limit: number;
  offset: number;
}

export interface RecentWorkflow {
  id: string;
  name: string;
  website_origin: string;
  action_count: number;
  updated_at: string;
}

export interface RecentReplay {
  id: string;
  workflow_id: string;
  workflow_name: string;
  status: string;
  created_at: string;
}

export interface OverviewStats {
  workflow_count: number;
  replay_count: number;
  replay_succeeded_count: number;
  replay_failed_count: number;
  replay_active_count: number;
  share_count: number;
  shared_with_me_count: number;
  recent_workflows: RecentWorkflow[];
  recent_replays: RecentReplay[];
}
