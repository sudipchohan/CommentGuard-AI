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

// The exact fail-closed guard header for a Vault variable.
function guardHeaderFor(variable: string): string {
  return `IF ${variable} IS NULL OR ${variable} = '' THEN`;
}

// Escape a literal string for safe interpolation into a RegExp.
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// A regex that matches the COMPLETE fail-closed guard for `variable`: from its
// exact `IF ... THEN` header through the matching, terminating `END IF;`. The
// body is tempered so it can never cross a sibling secret's guard header nor the
// outbound HTTP call, so a missing guard (or a missing `END IF`) produces no
// match rather than borrowing a later guard or an unrelated `END IF`.
function guardRegexFor(variable: string): RegExp {
  const header = escapeRegExp(guardHeaderFor(variable));
  const forbidden = [
    ...REQUIRED_VAULT_SECRETS
      .filter((secret) => secret.variable !== variable)
      .map((secret) => escapeRegExp(guardHeaderFor(secret.variable))),
    escapeRegExp("PERFORM net.http_post"),
  ];
  const body = `(?:(?!${forbidden.join("|")})[\\s\\S])*?`;
  return new RegExp(`${header}${body}\\bEND\\s+IF\\b\\s*;`);
}

Deno.test("migration: missing or empty URL / API key / internal secret each skip before the request", () => {
  for (const { name, variable } of REQUIRED_VAULT_SECRETS) {
    const match = SQL.match(guardRegexFor(variable));
    assert(match, `no complete guard block (IF ... END IF;) for ${variable} (${name})`);

    // Verify the END of the COMPLETE matched guard — not just match.index —
    // finishes before the single outbound HTTP call.
    const guardEnd = (match.index ?? Infinity) + match[0].length;
    assert(
      guardEnd < HTTP_POST_INDEX,
      `complete guard for ${variable} must finish before net.http_post`,
    );

    // The complete match itself must contain both fail-closed statements and the
    // terminating `END IF;`.
    assert(
      match[0].includes("RAISE NOTICE"),
      `complete guard for ${variable} must contain RAISE NOTICE`,
    );
    assert(
      match[0].includes("RETURN;"),
      `complete guard for ${variable} must contain RETURN;`,
    );
    assert(
      match[0].includes("END IF;"),
      `complete guard for ${variable} must contain END IF;`,
    );

    // The match is a single, well-formed IF ... END IF that tests its own
    // NULL/empty condition and never absorbs a sibling's guard.
    assert(
      match[0].includes(guardHeaderFor(variable)),
      `complete guard for ${variable} must test its own NULL/empty condition`,
    );
    assertEquals(
      (match[0].replace(/\bEND\s+IF\b/g, "").match(/\bIF\b/g) ?? []).length,
      1,
      `complete guard for ${variable} must contain exactly one IF`,
    );
    assertEquals(
      (match[0].match(/\bEND\s+IF\b/g) ?? []).length,
      1,
      `complete guard for ${variable} must contain exactly one END IF`,
    );
    for (const other of REQUIRED_VAULT_SECRETS) {
      if (other.variable === variable) continue;
      assert(
        !match[0].includes(guardHeaderFor(other.variable)),
        `complete guard for ${variable} must not include the guard for ${other.variable}`,
      );
    }
  }
});

// (6) Negative controls: a missing guard or a missing `END IF` must fail closed
// instead of silently matching the next variable's guard or an unrelated
// `END IF`.
Deno.test("migration: a missing guard or missing END IF cannot match a sibling guard", () => {
  for (const { variable } of REQUIRED_VAULT_SECRETS) {
    const regex = guardRegexFor(variable);

    // Remove this guard's own `IF` header: the regex must not match at all.
    const withoutGuard = SQL.replace(guardHeaderFor(variable), "-- guard removed");
    assert(withoutGuard !== SQL, `negative control must alter the ${variable} guard`);
    assertEquals(
      withoutGuard.match(regex),
      null,
      `removing the ${variable} guard must not match a later guard`,
    );

    // Remove only this guard's matching `END IF;`: the tempered body cannot
    // reach a sibling guard's `END IF`, so the regex must not match at all.
    const match = SQL.match(regex);
    assert(match, `expected a complete guard block for ${variable}`);
    const endIfAt = SQL.indexOf("END IF;", match.index);
    assert(endIfAt !== -1, `expected an END IF; terminating the ${variable} guard`);
    const withoutEndIf = SQL.slice(0, endIfAt) + SQL.slice(endIfAt + "END IF;".length);
    assertEquals(
      withoutEndIf.match(regex),
      null,
      `removing the ${variable} END IF must not match a later END IF`,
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
