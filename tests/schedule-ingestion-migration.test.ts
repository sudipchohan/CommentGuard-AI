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

// Locate the exact fail-closed guard for `variable` and return the COMPLETE
// guard block — from its `IF` header through the matching `END IF`. IF blocks
// are balanced with a depth counter so the matching `END IF` is the one that
// closes THIS guard: a missing guard yields index -1 (asserted below) and a
// sibling secret's guard or an unrelated `END IF` can never be substituted.
function extractGuardBlock(
  sql: string,
  variable: string,
): { block: string; start: number; end: number } {
  const guardHeader = guardHeaderFor(variable);
  const start = sql.indexOf(guardHeader);
  assert(start !== -1, `missing null/empty guard for ${variable}`);

  // Tokenise `END IF` before `IF` so an `END IF` is not mis-read as a new `IF`.
  const token = /\b(END\s+IF|IF)\b/g;
  token.lastIndex = start + guardHeader.length;
  let depth = 1;
  let end = -1;
  let m: RegExpExecArray | null;
  while ((m = token.exec(sql)) !== null) {
    if (m[1].startsWith("END")) {
      depth -= 1;
      if (depth === 0) {
        end = m.index + m[0].length;
        break;
      }
    } else {
      depth += 1;
    }
  }
  assert(end !== -1, `missing matching END IF for ${variable}`);
  return { block: sql.slice(start, end), start, end };
}

Deno.test("migration: missing or empty URL / API key / internal secret each skip before the request", () => {
  const siblingGuards = REQUIRED_VAULT_SECRETS.map((s) => s.variable);

  for (const { name, variable } of REQUIRED_VAULT_SECRETS) {
    const { block, start, end } = extractGuardBlock(SQL, variable);

    // (1-4) The COMPLETE guard block must end before the outbound HTTP call.
    assert(start >= 0 && end > start, `bad guard block bounds for ${variable} (${name})`);
    assert(
      end < HTTP_POST_INDEX,
      `complete guard block for ${variable} must end before net.http_post`,
    );

    // (5) Both fail-closed statements live INSIDE this specific guard block.
    assert(
      block.includes("RAISE NOTICE"),
      `guard for ${variable} must RAISE NOTICE inside its block`,
    );
    assert(
      block.includes("RETURN;"),
      `guard for ${variable} must RETURN; inside its block`,
    );

    // The block tests this variable's own NULL/empty condition and is a single,
    // well-formed IF ... END IF (no swallowed siblings).
    assert(
      block.includes(guardHeaderFor(variable)),
      `guard block for ${variable} must test its own NULL/empty condition`,
    );
    assertEquals(
      (block.replace(/\bEND\s+IF\b/g, "").match(/\bIF\b/g) ?? []).length,
      1,
      `guard block for ${variable} must contain exactly one IF`,
    );
    assertEquals(
      (block.match(/\bEND\s+IF\b/g) ?? []).length,
      1,
      `guard block for ${variable} must contain exactly one END IF`,
    );

    // (6) A block must never absorb a sibling secret's guard.
    for (const other of siblingGuards) {
      if (other === variable) continue;
      assert(
        !block.includes(guardHeaderFor(other)),
        `guard block for ${variable} must not include the guard for ${other}`,
      );
    }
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
