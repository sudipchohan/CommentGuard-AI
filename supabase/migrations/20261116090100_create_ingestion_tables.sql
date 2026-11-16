/*
# Create ingestion tables for YouTube video + comment acquisition (Phase 1)

## Overview
Stores the raw platform data pulled by the `youtube-sync` Edge Function, plus the
bookkeeping required to run the pipeline safely and observably:

1. videos            — one row per platform video (deduped per workspace)
2. comments          — one row per platform comment (deduped per workspace)
3. sync_cursors       — per-account, per-resource incremental watermark
4. ingestion_runs     — one row per ingestion attempt (monitoring + overlap guard)
5. ingestion_logs     — structured failure / progress logging
6. api_usage          — per workspace/account/day API unit accounting (quota)

## Design notes
- Every table is workspace-scoped and protected by RLS. Authenticated users may
  only READ rows in workspaces they are a member of; all writes are performed
  server-side by the Edge Function using the service role. This mirrors the
  existing connected_accounts pattern.
- `videos` / `comments` carry a UNIQUE key on (workspace_id, platform,
  platform_*_id) so re-ingestion is an idempotent UPSERT and never creates
  duplicates.
- `ingestion_runs` has a PARTIAL UNIQUE INDEX on connected_account_id for rows
  still in `running` state. That single index is what makes overlapping sync
  jobs for the same account impossible: a second concurrent run cannot insert a
  second `running` row.
- `api_usage` is unique per (connected_account_id, usage_date, endpoint) so the
  counter is an atomic upsert, and tracks usage per account (and the acting
  user) as required for quota enforcement.

## Security
- RLS enabled on every table
- SELECT granted to authenticated (workspace-member scoped)
- No direct write grants to authenticated/anon — writes are service_role only
- The `ingestion_status` view is security_invoker so the caller's RLS applies
*/

-- ============================================================
-- Table definitions
-- ============================================================

CREATE TABLE IF NOT EXISTS videos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  connected_account_id uuid NOT NULL REFERENCES connected_accounts(id) ON DELETE CASCADE,
  platform text NOT NULL DEFAULT 'YouTube',
  platform_video_id text NOT NULL,
  title text,
  description text,
  thumbnail_url text,
  published_at timestamptz,
  duration_seconds integer,
  view_count bigint,
  like_count bigint,
  comment_count integer,
  raw jsonb,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, platform, platform_video_id)
);

CREATE TABLE IF NOT EXISTS comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  connected_account_id uuid NOT NULL REFERENCES connected_accounts(id) ON DELETE CASCADE,
  video_id uuid REFERENCES videos(id) ON DELETE CASCADE,
  platform text NOT NULL DEFAULT 'YouTube',
  platform_comment_id text NOT NULL,
  parent_platform_comment_id text,
  author_name text,
  author_channel_id text,
  text text,
  like_count integer,
  reply_count integer,
  published_at timestamptz,
  published_updated_at timestamptz,
  moderation_status text NOT NULL DEFAULT 'pending'
    CHECK (moderation_status IN ('approved', 'pending', 'hidden', 'deleted', 'flagged')),
  raw jsonb,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_synced_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, platform, platform_comment_id)
);

CREATE TABLE IF NOT EXISTS sync_cursors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  connected_account_id uuid NOT NULL REFERENCES connected_accounts(id) ON DELETE CASCADE,
  resource text NOT NULL CHECK (resource IN ('videos', 'comments')),
  cursor text,
  watermark_at timestamptz,
  last_synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connected_account_id, resource)
);

CREATE TABLE IF NOT EXISTS ingestion_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  connected_account_id uuid REFERENCES connected_accounts(id) ON DELETE CASCADE,
  platform text NOT NULL DEFAULT 'YouTube',
  trigger text NOT NULL DEFAULT 'manual' CHECK (trigger IN ('manual', 'scheduled', 'backfill')),
  status text NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'succeeded', 'failed', 'skipped', 'timeout')),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  videos_seen integer NOT NULL DEFAULT 0,
  videos_upserted integer NOT NULL DEFAULT 0,
  comments_seen integer NOT NULL DEFAULT 0,
  comments_upserted integer NOT NULL DEFAULT 0,
  units_used integer NOT NULL DEFAULT 0,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Overlap guard: at most one active (running) run per connected account.
CREATE UNIQUE INDEX IF NOT EXISTS ingestion_runs_one_active
  ON ingestion_runs (connected_account_id)
  WHERE status = 'running';

CREATE TABLE IF NOT EXISTS ingestion_logs (
  id bigserial PRIMARY KEY,
  run_id uuid REFERENCES ingestion_runs(id) ON DELETE CASCADE,
  workspace_id uuid,
  connected_account_id uuid,
  level text NOT NULL DEFAULT 'info' CHECK (level IN ('debug', 'info', 'warn', 'error')),
  message text NOT NULL,
  context jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  connected_account_id uuid,
  user_id uuid,
  platform text NOT NULL DEFAULT 'YouTube',
  usage_date date NOT NULL DEFAULT ((now() AT TIME ZONE 'utc')::date),
  endpoint text NOT NULL,
  calls integer NOT NULL DEFAULT 0,
  units integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connected_account_id, usage_date, endpoint)
);

-- ============================================================
-- Indexes
-- ============================================================
CREATE INDEX IF NOT EXISTS videos_workspace_published_idx
  ON videos (workspace_id, published_at DESC);
CREATE INDEX IF NOT EXISTS comments_workspace_video_idx
  ON comments (workspace_id, video_id);
CREATE INDEX IF NOT EXISTS comments_workspace_status_idx
  ON comments (workspace_id, moderation_status);
CREATE INDEX IF NOT EXISTS comments_workspace_published_idx
  ON comments (workspace_id, published_at DESC);
CREATE INDEX IF NOT EXISTS ingestion_runs_account_started_idx
  ON ingestion_runs (connected_account_id, started_at DESC);
CREATE INDEX IF NOT EXISTS ingestion_logs_run_idx
  ON ingestion_logs (run_id, created_at DESC);
CREATE INDEX IF NOT EXISTS api_usage_workspace_date_idx
  ON api_usage (workspace_id, usage_date);

-- ============================================================
-- Enable RLS
-- ============================================================
ALTER TABLE videos ENABLE ROW LEVEL SECURITY;
ALTER TABLE comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_cursors ENABLE ROW LEVEL SECURITY;
ALTER TABLE ingestion_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ingestion_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_usage ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- RLS Policies: workspace membership (read-only for authenticated)
-- ============================================================
DROP POLICY IF EXISTS "videos_select_member" ON videos;
CREATE POLICY "videos_select_member" ON videos
  FOR SELECT TO authenticated
  USING (workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()));

DROP POLICY IF EXISTS "comments_select_member" ON comments;
CREATE POLICY "comments_select_member" ON comments
  FOR SELECT TO authenticated
  USING (workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()));

DROP POLICY IF EXISTS "sync_cursors_select_member" ON sync_cursors;
CREATE POLICY "sync_cursors_select_member" ON sync_cursors
  FOR SELECT TO authenticated
  USING (workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()));

DROP POLICY IF EXISTS "ingestion_runs_select_member" ON ingestion_runs;
CREATE POLICY "ingestion_runs_select_member" ON ingestion_runs
  FOR SELECT TO authenticated
  USING (workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()));

DROP POLICY IF EXISTS "ingestion_logs_select_member" ON ingestion_logs;
CREATE POLICY "ingestion_logs_select_member" ON ingestion_logs
  FOR SELECT TO authenticated
  USING (workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()));

DROP POLICY IF EXISTS "api_usage_select_member" ON api_usage;
CREATE POLICY "api_usage_select_member" ON api_usage
  FOR SELECT TO authenticated
  USING (workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()));

-- ============================================================
-- Grants (reads only for authenticated; writes server-side)
-- ============================================================
GRANT SELECT ON videos TO authenticated;
GRANT SELECT ON comments TO authenticated;
GRANT SELECT ON sync_cursors TO authenticated;
GRANT SELECT ON ingestion_runs TO authenticated;
GRANT SELECT ON ingestion_logs TO authenticated;
GRANT SELECT ON api_usage TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON videos TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON comments TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON sync_cursors TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ingestion_runs TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ingestion_logs TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON api_usage TO service_role;
GRANT USAGE, SELECT ON SEQUENCE ingestion_logs_id_seq TO service_role;

-- ============================================================
-- updated_at triggers
-- ============================================================
DROP TRIGGER IF EXISTS videos_updated_at ON videos;
CREATE TRIGGER videos_updated_at BEFORE UPDATE ON videos
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

DROP TRIGGER IF EXISTS comments_updated_at ON comments;
CREATE TRIGGER comments_updated_at BEFORE UPDATE ON comments
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

DROP TRIGGER IF EXISTS sync_cursors_updated_at ON sync_cursors;
CREATE TRIGGER sync_cursors_updated_at BEFORE UPDATE ON sync_cursors
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

DROP TRIGGER IF EXISTS api_usage_updated_at ON api_usage;
CREATE TRIGGER api_usage_updated_at BEFORE UPDATE ON api_usage
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

-- ============================================================
-- Monitoring view: latest ingestion run per connected account.
-- security_invoker ensures the caller's RLS on ingestion_runs applies.
-- ============================================================
DROP VIEW IF EXISTS ingestion_status;
CREATE VIEW ingestion_status WITH (security_invoker = true) AS
  SELECT DISTINCT ON (connected_account_id)
    connected_account_id,
    workspace_id,
    platform,
    status,
    trigger,
    started_at,
    finished_at,
    videos_upserted,
    comments_upserted,
    units_used,
    error_message
  FROM ingestion_runs
  WHERE connected_account_id IS NOT NULL
  ORDER BY connected_account_id, started_at DESC;

GRANT SELECT ON ingestion_status TO authenticated;
