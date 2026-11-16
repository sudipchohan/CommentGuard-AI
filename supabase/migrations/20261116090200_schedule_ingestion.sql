/*
# Schedule background YouTube ingestion (pg_cron + pg_net + Supabase Vault)

## Overview
Runs the `youtube-sync` Edge Function on a fixed cadence using only
Supabase-native infrastructure. The scheduled job:

1. reads the internal callback URL, the project's Supabase secret API key and
   the internal ingest secret from Supabase Vault (`vault.decrypted_secrets`) —
   privileged values are never stored in a table, in source control, or exposed
   to clients;
2. performs an async HTTP POST via pg_net to the Edge Function.

Authentication (two independent credentials, both required by the function):
  - `apikey: <supabase_secret_key>`       — the project's Supabase secret API
    key, so the Edge gateway accepts the server-to-server call.
  - `x-ingest-secret: <internal secret>`  — a SEPARATE internal credential that
    only this job and the function know. It is never reused as the API key.

The Edge Function itself enforces the overlap guard (one running job per
connected account), incremental cursors, conservative batch limits and quota
accounting, so a missed or duplicated trigger is harmless.

## Required one-time setup (do NOT commit real values)
Run these once as a project admin, then the schedule becomes live:

    select vault.create_secret(
      'https://<project-ref>.supabase.co/functions/v1/youtube-sync',
      'youtube_sync_url',
      'CommentGuard AI: scheduled ingestion callback URL'
    );

    select vault.create_secret(
      '<project secret API key: sb_secret_... | service_role>',
      'supabase_secret_key',
      'CommentGuard AI: Supabase secret API key used in the apikey header'
    );

    select vault.create_secret(
      '<long-random-internal-secret>',
      'youtube_sync_internal_secret',
      'CommentGuard AI: internal x-ingest-secret used by the cron job'
    );

The `youtube_sync_internal_secret` value must match the Edge Function secret
`INGEST_INTERNAL_SECRET` (set with `supabase secrets set`). The
`supabase_secret_key` value must be a key that the function accepts in the
`apikey` header: on a new-keys project the `sb_secret_...` secret key, or on a
legacy-keys project the service_role key.

## Safety
- Everything is wrapped so a missing extension or a hosted-project permission
  restriction raises a notice instead of aborting the migration.
- The trigger function is SECURITY DEFINER and EXECUTE is revoked from
  public/anon/authenticated — only the cron job (owned by a privileged role)
  can call it.
- If any of the three required Vault values (youtube_sync_url,
  supabase_secret_key, youtube_sync_internal_secret) is absent or empty, the
  function logs a notice and no-ops (nothing is sent).

## Verification
    select * from cron.job where jobname = 'commentguard-ingest';
    select status, return_message, start_time
      from cron.job_run_details
     order by start_time desc limit 10;
    select * from net._http_response order by created desc limit 10;
*/

CREATE OR REPLACE FUNCTION public.trigger_scheduled_ingestion()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_url text;
  v_apikey text;
  v_secret text;
BEGIN
  SELECT decrypted_secret INTO v_url
    FROM vault.decrypted_secrets
   WHERE name = 'youtube_sync_url'
   LIMIT 1;

  SELECT decrypted_secret INTO v_apikey
    FROM vault.decrypted_secrets
   WHERE name = 'supabase_secret_key'
   LIMIT 1;

  SELECT decrypted_secret INTO v_secret
    FROM vault.decrypted_secrets
   WHERE name = 'youtube_sync_internal_secret'
   LIMIT 1;

  -- All three Vault values are required. If any is missing or empty, skip
  -- without issuing an HTTP request so a half-configured project never sends a
  -- request with an empty credential.
  IF v_url IS NULL OR v_url = '' THEN
    RAISE NOTICE 'ingestion: vault secret youtube_sync_url is missing or empty; skipping';
    RETURN;
  END IF;

  IF v_apikey IS NULL OR v_apikey = '' THEN
    RAISE NOTICE 'ingestion: vault secret supabase_secret_key is missing or empty; skipping';
    RETURN;
  END IF;

  IF v_secret IS NULL OR v_secret = '' THEN
    RAISE NOTICE 'ingestion: vault secret youtube_sync_internal_secret is missing or empty; skipping';
    RETURN;
  END IF;

  PERFORM net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', v_apikey,
      'x-ingest-secret', v_secret
    ),
    body := jsonb_build_object('action', 'sync_all', 'trigger', 'scheduled'),
    timeout_milliseconds := 5000
  );
END;
$$;

REVOKE ALL ON FUNCTION public.trigger_scheduled_ingestion() FROM PUBLIC, anon, authenticated;

-- Tighten access to the privileged internals this job relies on: Vault secrets
-- and the pg_net request/response queues must not be readable or writable by the
-- public/anon/authenticated roles. Wrapped so a permission restriction on a
-- hosted project raises a notice instead of aborting the migration.
DO $$
BEGIN
  -- Vault: decrypted secret material and the secret store.
  BEGIN
    EXECUTE 'REVOKE ALL ON TABLE vault.decrypted_secrets FROM PUBLIC, anon, authenticated';
    EXECUTE 'REVOKE ALL ON TABLE vault.secrets FROM PUBLIC, anon, authenticated';
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'ingestion: could not tighten Vault grants (%)', SQLERRM;
  END;

  -- pg_net: the outbound request queue and the response log.
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    BEGIN
      EXECUTE 'REVOKE ALL ON TABLE net.http_request_queue FROM PUBLIC, anon, authenticated';
      EXECUTE 'REVOKE ALL ON TABLE net._http_response FROM PUBLIC, anon, authenticated';
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'ingestion: could not tighten pg_net grants (%)', SQLERRM;
    END;
  END IF;
END;
$$;

-- Schedule every 30 minutes (conservative beta cadence; adjust in the Dashboard
-- or with cron.alter_job once the project quota headroom is known).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    BEGIN
      PERFORM cron.unschedule('commentguard-ingest');
    EXCEPTION WHEN OTHERS THEN
      NULL; -- job did not exist yet
    END;

    BEGIN
      PERFORM cron.schedule(
        'commentguard-ingest',
        '*/30 * * * *',
        $cron$ SELECT public.trigger_scheduled_ingestion(); $cron$
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'ingestion: could not schedule cron job (%); enable pg_cron and re-run', SQLERRM;
    END;
  ELSE
    RAISE NOTICE 'ingestion: pg_cron is not enabled; skipping schedule';
  END IF;
END;
$$;
