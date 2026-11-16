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

type GuardBlock = {
  block: string;
  start: number;
  headerEnd: number;
  endIfStart: number;
  endIfEnd: number;
  end: number;
};

// Pure, non-throwing locator for the COMPLETE guard block of `variable`: from
// its exact `IF ... THEN` header through the matching, terminating `END IF;`
// (semicolon included). Returns null when either the guard header or its
// matching `END IF` is absent.
//
// `IF` / `END IF` are balanced with a depth counter (tokenising `END IF` before
// `IF` so an `END IF` is never mis-read as a new `IF`). The matching `END IF` is
// only accepted when it returns the depth to zero, so a missing guard yields
// null and a missing `END IF` runs off the end of the routine to null — it can
// never borrow a sibling secret's guard or a later, unrelated `END IF`.
function findGuardBlock(sql: string, variable: string): GuardBlock | null {
  const guardHeader = guardHeaderFor(variable);
  const start = sql.indexOf(guardHeader);
  if (start === -1) return null;

  const headerEnd = start + guardHeader.length;
  const token = /\b(END\s+IF|IF)\b/g;
  token.lastIndex = headerEnd;
  let depth = 1;
  let endIfStart = -1;
  let endIfEnd = -1;
  let m: RegExpExecArray | null;
  while ((m = token.exec(sql)) !== null) {
    if (m[1].startsWith("END")) {
      depth -= 1;
      if (depth === 0) {
        endIfStart = m.index;
        endIfEnd = m.index + m[0].length;
        break;
      }
    } else {
      depth += 1;
    }
  }
  if (endIfEnd === -1) return null;

  // Include the terminating semicolon so the block ends at the full `END IF;`.
  const semi = sql.indexOf(";", endIfEnd);
  const end = semi === -1 ? endIfEnd : semi + 1;
  return {
    block: sql.slice(start, end),
    start,
    headerEnd,
    endIfStart,
    endIfEnd,
    end,
  };
}

// Strict wrapper used by the test bodies: fails if the complete block is absent.
function guardBlockFor(sql: string, variable: string): GuardBlock {
  const found = findGuardBlock(sql, variable);
  assert(found, `no complete guard block (IF ... END IF;) for ${variable}`);
  return found;
}

Deno.test("migration: missing or empty URL / API key / internal secret each skip before the request", () => {
  for (const { name, variable } of REQUIRED_VAULT_SECRETS) {
    const { block, start, end } = guardBlockFor(SQL, variable);

    // (1-3) The COMPLETE guard block — from the IF header through the matching,
    // terminating `END IF;` — must finish before the single outbound HTTP call.
    assert(start >= 0 && end > start, `bad guard block bounds for ${variable} (${name})`);
    assert(
      block.trimEnd().endsWith("END IF;"),
      `guard block for ${variable} must finish at the complete 'END IF;'`,
    );
    assert(
      end < HTTP_POST_INDEX,
      `complete guard block for ${variable} must finish before net.http_post`,
    );

    // (4) Both fail-closed statements live INSIDE this specific guard block.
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

    // (5) A block must never absorb a sibling secret's guard.
    for (const other of REQUIRED_VAULT_SECRETS) {
      if (other.variable === variable) continue;
      assert(
        !block.includes(guardHeaderFor(other.variable)),
        `guard block for ${variable} must not include the guard for ${other.variable}`,
      );
    }
  }
});

// (6) Negative controls: a missing guard or a missing `END IF` must fail closed
// instead of silently matching the next variable's guard or an unrelated
// `END IF`.
Deno.test("migration: a missing guard or missing END IF cannot match a sibling guard", () => {
  for (const { variable } of REQUIRED_VAULT_SECRETS) {
    // Remove this guard's own `IF` header: no block may be located for it.
    const withoutGuard = SQL.replace(guardHeaderFor(variable), "-- guard removed");
    assert(withoutGuard !== SQL, `negative control must alter the ${variable} guard`);
    assertEquals(
      findGuardBlock(withoutGuard, variable),
      null,
      `removing the ${variable} guard must not match a later guard`,
    );

    // Remove only this guard's matching `END IF`: the depth counter must run off
    // the routine to null rather than reuse the next guard's `END IF`.
    const found = guardBlockFor(SQL, variable);
    const withoutEndIf = SQL.slice(0, found.endIfStart) + SQL.slice(found.endIfEnd);
    assert(withoutEndIf !== SQL, `negative control must alter the ${variable} END IF`);
    assertEquals(
      findGuardBlock(withoutEndIf, variable),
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
