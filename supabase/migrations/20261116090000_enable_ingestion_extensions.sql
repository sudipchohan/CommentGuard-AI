/*
# Enable pg_cron + pg_net for background YouTube ingestion

## Overview
Phase 1 ingestion is scheduled entirely on Supabase-native infrastructure — no
paid/external scheduler. This migration makes the two required extensions
available:

- pg_cron — runs the schedule inside the database
- pg_net  — performs the async HTTP call from the database to the
            `youtube-sync` Edge Function

Supabase Vault (schema `vault`, enabled by default on hosted projects) is used
by the follow-up migration to hold the internal callback URL + secret, so no
privileged credential is ever stored in a table, in source control, or exposed
to clients.

## Safety
- `CREATE EXTENSION IF NOT EXISTS` is idempotent: re-running is a no-op and it
  will not fail if the extension is already enabled on the project.

## Verification (run these in the Supabase SQL editor to confirm availability)
    select extname, extversion, extnamespace::regnamespace
      from pg_extension
     where extname in ('pg_cron', 'pg_net', 'supabase_vault');

    select * from cron.job;              -- scheduled jobs
    select * from cron.job_run_details   -- recent runs / failures
     order by start_time desc limit 20;

    select name from vault.secrets;      -- internal secrets (names only)

## Notes
1. On some hosted projects pg_cron can only be enabled by the `supabase_admin`
   role (Dashboard → Database → Extensions). If this migration raises a
   permission error for pg_cron, enable it from the Dashboard and re-run; the
   follow-up scheduling migration degrades gracefully when pg_cron is absent.
2. No cron job, Vault secret or schedule is created here — see
   20261116090200_schedule_ingestion.sql.
*/

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
