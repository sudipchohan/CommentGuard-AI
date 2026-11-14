/*
# Create core tables for CommentGuard AI V1.0

## Overview
Creates the foundational schema for user authentication, workspace ownership,
and connected account management (YouTube OAuth).

## New Tables
1. profiles — Extends Supabase Auth users with display data
2. workspaces — Top-level container for all user data
3. workspace_members — Links users to workspaces with a role
4. connected_accounts — OAuth connection state per platform per workspace
5. youtube_channels — Cached YouTube channel data
6. notification_preferences — Per-user notification settings

## Security
- RLS on every table with 4 policies each (SELECT, INSERT, UPDATE, DELETE)
- Workspace-scoped tables check membership via workspace_members subquery
- connected_accounts: column-level GRANT excludes token columns from authenticated
- Trigger auto-provisions profile + workspace + membership + notification prefs
- SECURITY DEFINER function for provisioning, EXECUTE revoked from PUBLIC/anon

## Notes
1. Token columns never granted to authenticated/anon — only service_role
2. handle_new_user trigger fires on auth.users INSERT
3. All workspace tables use workspace_id for RLS membership checks
*/

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================
-- Table definitions (all created first, policies after)
-- ============================================================

CREATE TABLE IF NOT EXISTS profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name text NOT NULL DEFAULT '',
  avatar_url text,
  role text NOT NULL DEFAULT 'Content Creator',
  bio text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL DEFAULT 'My Workspace',
  owner_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  timezone text NOT NULL DEFAULT 'UTC-08:00 (Pacific Time)',
  language text NOT NULL DEFAULT 'English (US)',
  auto_moderation boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workspace_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'owner',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, user_id)
);

CREATE TABLE IF NOT EXISTS connected_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  platform text NOT NULL,
  status text NOT NULL DEFAULT 'not_connected',
  channel_handle text,
  channel_id text,
  follower_count integer,
  encrypted_access_token text,
  encrypted_refresh_token text,
  token_expires_at timestamptz,
  scopes text[],
  last_synced_at timestamptz,
  connected_at timestamptz,
  disconnected_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, platform)
);

CREATE TABLE IF NOT EXISTS youtube_channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connected_account_id uuid NOT NULL REFERENCES connected_accounts(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  youtube_channel_id text NOT NULL,
  title text NOT NULL,
  description text,
  thumbnail_url text,
  subscriber_count integer,
  video_count integer,
  view_count bigint,
  cached_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, youtube_channel_id)
);

CREATE TABLE IF NOT EXISTS notification_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  email_spam_alerts boolean NOT NULL DEFAULT true,
  email_toxicity_alerts boolean NOT NULL DEFAULT true,
  email_digest boolean NOT NULL DEFAULT false,
  push_spam_alerts boolean NOT NULL DEFAULT true,
  push_toxicity_alerts boolean NOT NULL DEFAULT false,
  push_digest boolean NOT NULL DEFAULT true,
  webhook_enabled boolean NOT NULL DEFAULT false,
  webhook_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id)
);

-- ============================================================
-- Enable RLS on all tables
-- ============================================================
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE connected_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE youtube_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- RLS Policies: profiles (scoped to auth.uid())
-- ============================================================
DROP POLICY IF EXISTS "profiles_select_own" ON profiles;
CREATE POLICY "profiles_select_own" ON profiles
  FOR SELECT TO authenticated USING (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_insert_own" ON profiles;
CREATE POLICY "profiles_insert_own" ON profiles
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_update_own" ON profiles;
CREATE POLICY "profiles_update_own" ON profiles
  FOR UPDATE TO authenticated USING (auth.uid() = id) WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_delete_own" ON profiles;
CREATE POLICY "profiles_delete_own" ON profiles
  FOR DELETE TO authenticated USING (auth.uid() = id);

-- ============================================================
-- RLS Policies: workspaces (owner or member)
-- ============================================================
DROP POLICY IF EXISTS "workspaces_select_member" ON workspaces;
CREATE POLICY "workspaces_select_member" ON workspaces
  FOR SELECT TO authenticated
  USING (
    owner_id = auth.uid()
    OR id IN (SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid())
  );

DROP POLICY IF EXISTS "workspaces_insert_own" ON workspaces;
CREATE POLICY "workspaces_insert_own" ON workspaces
  FOR INSERT TO authenticated WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS "workspaces_update_own" ON workspaces;
CREATE POLICY "workspaces_update_own" ON workspaces
  FOR UPDATE TO authenticated USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS "workspaces_delete_own" ON workspaces;
CREATE POLICY "workspaces_delete_own" ON workspaces
  FOR DELETE TO authenticated USING (owner_id = auth.uid());

-- ============================================================
-- RLS Policies: workspace_members
-- ============================================================
DROP POLICY IF EXISTS "wm_select_member" ON workspace_members;
CREATE POLICY "wm_select_member" ON workspace_members
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    OR workspace_id IN (SELECT id FROM workspaces WHERE owner_id = auth.uid())
  );

DROP POLICY IF EXISTS "wm_insert_owner" ON workspace_members;
CREATE POLICY "wm_insert_owner" ON workspace_members
  FOR INSERT TO authenticated
  WITH CHECK (
    workspace_id IN (SELECT id FROM workspaces WHERE owner_id = auth.uid())
  );

DROP POLICY IF EXISTS "wm_update_owner" ON workspace_members;
CREATE POLICY "wm_update_owner" ON workspace_members
  FOR UPDATE TO authenticated
  USING (workspace_id IN (SELECT id FROM workspaces WHERE owner_id = auth.uid()))
  WITH CHECK (workspace_id IN (SELECT id FROM workspaces WHERE owner_id = auth.uid()));

DROP POLICY IF EXISTS "wm_delete_owner" ON workspace_members;
CREATE POLICY "wm_delete_owner" ON workspace_members
  FOR DELETE TO authenticated
  USING (workspace_id IN (SELECT id FROM workspaces WHERE owner_id = auth.uid()));

-- ============================================================
-- RLS Policies: connected_accounts (workspace membership)
-- ============================================================
DROP POLICY IF EXISTS "ca_select_member" ON connected_accounts;
CREATE POLICY "ca_select_member" ON connected_accounts
  FOR SELECT TO authenticated
  USING (workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()));

DROP POLICY IF EXISTS "ca_insert_member" ON connected_accounts;
CREATE POLICY "ca_insert_member" ON connected_accounts
  FOR INSERT TO authenticated
  WITH CHECK (workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()));

DROP POLICY IF EXISTS "ca_update_member" ON connected_accounts;
CREATE POLICY "ca_update_member" ON connected_accounts
  FOR UPDATE TO authenticated
  USING (workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()))
  WITH CHECK (workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()));

DROP POLICY IF EXISTS "ca_delete_member" ON connected_accounts;
CREATE POLICY "ca_delete_member" ON connected_accounts
  FOR DELETE TO authenticated
  USING (workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()));

-- ============================================================
-- RLS Policies: youtube_channels (workspace membership)
-- ============================================================
DROP POLICY IF EXISTS "yc_select_member" ON youtube_channels;
CREATE POLICY "yc_select_member" ON youtube_channels
  FOR SELECT TO authenticated
  USING (workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()));

DROP POLICY IF EXISTS "yc_insert_member" ON youtube_channels;
CREATE POLICY "yc_insert_member" ON youtube_channels
  FOR INSERT TO authenticated
  WITH CHECK (workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()));

DROP POLICY IF EXISTS "yc_update_member" ON youtube_channels;
CREATE POLICY "yc_update_member" ON youtube_channels
  FOR UPDATE TO authenticated
  USING (workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()))
  WITH CHECK (workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()));

DROP POLICY IF EXISTS "yc_delete_member" ON youtube_channels;
CREATE POLICY "yc_delete_member" ON youtube_channels
  FOR DELETE TO authenticated
  USING (workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()));

-- ============================================================
-- RLS Policies: notification_preferences (scoped to auth.uid())
-- ============================================================
DROP POLICY IF EXISTS "np_select_own" ON notification_preferences;
CREATE POLICY "np_select_own" ON notification_preferences
  FOR SELECT TO authenticated USING (user_id = auth.uid());

DROP POLICY IF EXISTS "np_insert_own" ON notification_preferences;
CREATE POLICY "np_insert_own" ON notification_preferences
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "np_update_own" ON notification_preferences;
CREATE POLICY "np_update_own" ON notification_preferences
  FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "np_delete_own" ON notification_preferences;
CREATE POLICY "np_delete_own" ON notification_preferences
  FOR DELETE TO authenticated USING (user_id = auth.uid());

-- ============================================================
-- Grants
-- ============================================================
GRANT SELECT, INSERT, UPDATE, DELETE ON profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON workspaces TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_members TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON youtube_channels TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON notification_preferences TO authenticated;

-- connected_accounts: column-level for authenticated (NO token columns)
GRANT SELECT (
  id, workspace_id, user_id, platform, status, channel_handle,
  channel_id, follower_count, scopes, last_synced_at,
  connected_at, disconnected_at, created_at, updated_at
) ON connected_accounts TO authenticated;

GRANT INSERT (
  id, workspace_id, user_id, platform, status, channel_handle,
  channel_id, follower_count, scopes, last_synced_at,
  connected_at, disconnected_at
) ON connected_accounts TO authenticated;

GRANT UPDATE (
  status, channel_handle, channel_id, follower_count, scopes,
  last_synced_at, connected_at, disconnected_at
) ON connected_accounts TO authenticated;

GRANT DELETE ON connected_accounts TO authenticated;

-- service_role gets full access including token columns
GRANT SELECT, INSERT, UPDATE, DELETE ON connected_accounts TO service_role;

-- ============================================================
-- Auto-provision trigger: handle_new_user
-- ============================================================
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  new_workspace_id uuid;
BEGIN
  INSERT INTO public.profiles (id, display_name)
  VALUES (NEW.id, COALESCE(NEW.raw_user_meta_data->>'display_name', split_part(NEW.email, '@', 1)));

  INSERT INTO public.workspaces (owner_id, name)
  VALUES (NEW.id, COALESCE(NEW.raw_user_meta_data->>'workspace_name', 'My Workspace'))
  RETURNING id INTO new_workspace_id;

  INSERT INTO public.workspace_members (workspace_id, user_id, role)
  VALUES (new_workspace_id, NEW.id, 'owner');

  INSERT INTO public.notification_preferences (user_id)
  VALUES (NEW.id);

  INSERT INTO public.connected_accounts (workspace_id, user_id, platform, status)
  SELECT new_workspace_id, NEW.id, p.platform, 'not_connected'
  FROM (VALUES ('YouTube'), ('Instagram'), ('Facebook'), ('TikTok'), ('X'), ('LinkedIn')) AS p(platform);

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ============================================================
-- updated_at triggers
-- ============================================================
CREATE OR REPLACE FUNCTION public.update_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS profiles_updated_at ON profiles;
CREATE TRIGGER profiles_updated_at BEFORE UPDATE ON profiles
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

DROP TRIGGER IF EXISTS workspaces_updated_at ON workspaces;
CREATE TRIGGER workspaces_updated_at BEFORE UPDATE ON workspaces
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

DROP TRIGGER IF EXISTS connected_accounts_updated_at ON connected_accounts;
CREATE TRIGGER connected_accounts_updated_at BEFORE UPDATE ON connected_accounts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

DROP TRIGGER IF EXISTS youtube_channels_updated_at ON youtube_channels;
CREATE TRIGGER youtube_channels_updated_at BEFORE UPDATE ON youtube_channels
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

DROP TRIGGER IF EXISTS notification_preferences_updated_at ON notification_preferences;
CREATE TRIGGER notification_preferences_updated_at BEFORE UPDATE ON notification_preferences
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();
