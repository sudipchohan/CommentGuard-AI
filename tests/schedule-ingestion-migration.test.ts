// Source-level tests for the third ingestion migration:
//   supabase/migrations/20261116090200_schedule_ingestion.sql
//
// There is no Postgres in the test environment, so these assert the required
// guard/authentication structure of the scheduled trigger directly from the SQL
// source (the same approach used for the config.toml guard in
// tests/youtube-oauth.test.ts).
//
// Run with:
//   deno test --allow-read --allow-net tests/schedule-ingestion-migration.test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";

const SQL = await Deno.readTextFile(
  new URL(
    "../supabase/migrations/20261116090200_schedule_ingestion.sql",
    import.meta.url,
  ),
);

// The three Vault values the job requires, and the local variable each is read
// into inside trigger_scheduled_ingestion().
const REQUIRED_VAULT_SECRETS: Array<{ name: string; variable: string }> = [
  { name: "youtube_sync_url", variable: "v_url" },
  { name: "supabase_secret_key", variable: "v_apikey" },
  { name: "youtube_sync_internal_secret", variable: "v_secret" },
];

// Index of the single outbound HTTP call — every guard must precede it.
const HTTP_POST_INDEX = SQL.indexOf("PERFORM net.http_post");

Deno.test("migration: issues exactly one pg_net HTTP request", () => {
  assert(HTTP_POST_INDEX !== -1, "PERFORM net.http_post is missing");
  assertEquals(SQL.split("net.http_post").length - 1, 1);
});

Deno.test("migration: reads all three required Vault secrets", () => {
  for (const { name, variable } of REQUIRED_VAULT_SECRETS) {
    assert(
      SQL.includes(`INTO ${variable}`),
      `missing SELECT INTO ${variable}`,
    );
    assert(
      SQL.includes(`WHERE name = '${name}'`),
      `missing Vault read for ${name}`,
    );
  }
});

Deno.test("migration: missing or empty URL / API key / internal secret each skip before the request", () => {
  for (const { name, variable } of REQUIRED_VAULT_SECRETS) {
    // A fail-closed guard: NULL or empty → RAISE NOTICE → RETURN.
    const guard = new RegExp(
      `IF ${variable} IS NULL OR ${variable} = '' THEN` +
        `[\\s\\S]*?RAISE NOTICE[\\s\\S]*?RETURN;` +
        `[\\s\\S]*?END IF;`,
    );
    const match = SQL.match(guard);
    assert(match, `missing null/empty guard for ${variable} (${name})`);
    assert(
      (match!.index ?? Infinity) < HTTP_POST_INDEX,
      `guard for ${variable} must run before net.http_post`,
    );
  }
});

Deno.test("migration: sends both auth headers without COALESCE fallbacks", () => {
  // Both credentials are passed through verbatim (already validated above).
  assert(SQL.includes("'apikey', v_apikey"));
  assert(SQL.includes("'x-ingest-secret', v_secret"));
  // No swallowing fallback once values are validated.
  assert(!SQL.includes("COALESCE(v_apikey"));
  assert(!SQL.includes("COALESCE(v_secret"));
  assert(!SQL.includes("COALESCE(v_url"));
});

Deno.test("migration: preserves SECURITY DEFINER, empty search_path, grants and schedule", () => {
  assert(SQL.includes("SECURITY DEFINER"));
  assert(SQL.includes("SET search_path = ''"));
  assert(
    SQL.includes(
      "REVOKE ALL ON FUNCTION public.trigger_scheduled_ingestion() FROM PUBLIC, anon, authenticated",
    ),
  );
  // Privileged internals remain locked down.
  assert(SQL.includes("REVOKE ALL ON TABLE vault.decrypted_secrets"));
  assert(SQL.includes("REVOKE ALL ON TABLE vault.secrets"));
  assert(SQL.includes("REVOKE ALL ON TABLE net.http_request_queue"));
  assert(SQL.includes("REVOKE ALL ON TABLE net._http_response"));
  // Cron job identity and cadence unchanged.
  assert(SQL.includes("'commentguard-ingest'"));
  assert(SQL.includes("'*/30 * * * *'"));
});
