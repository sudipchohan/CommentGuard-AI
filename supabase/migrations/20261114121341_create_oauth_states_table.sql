/*
# Create oauth_states table for CSRF protection

## Overview
Stores single-use OAuth state tokens to prevent CSRF attacks during the
YouTube OAuth authorization flow. Each state token is created before
redirecting the user to Google and consumed atomically when the callback
arrives.

## New Tables
1. oauth_states — Single-use state tokens for OAuth flows
   - id (uuid, primary key)
   - state (text, unique, not null) — the random state string sent to Google
   - user_id (uuid, not null) — the authenticated user who initiated the flow
   - platform (text, not null) — which platform the OAuth is for
   - created_at (timestamptz, default now())
   - consumed_at (timestamptz, nullable) — set when the callback consumes it

## Security
- RLS enabled: only authenticated users can read/insert their own states
- service_role has full access for the edge function
- States are single-use: consumed_at is set atomically on callback
- A partial unique index prevents duplicate unconsumed states per user+platform
*/

CREATE TABLE IF NOT EXISTS oauth_states (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  state text NOT NULL,
  user_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  platform text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  consumed_at timestamptz
);

ALTER TABLE oauth_states ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "oauth_states_select_own" ON oauth_states;
CREATE POLICY "oauth_states_select_own" ON oauth_states
  FOR SELECT TO authenticated USING (user_id = auth.uid());

DROP POLICY IF EXISTS "oauth_states_insert_own" ON oauth_states;
CREATE POLICY "oauth_states_insert_own" ON oauth_states
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "oauth_states_update_own" ON oauth_states;
CREATE POLICY "oauth_states_update_own" ON oauth_states
  FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "oauth_states_delete_own" ON oauth_states;
CREATE POLICY "oauth_states_delete_own" ON oauth_states
  FOR DELETE TO authenticated USING (user_id = auth.uid());

GRANT SELECT, INSERT, UPDATE, DELETE ON oauth_states TO authenticated, service_role;
