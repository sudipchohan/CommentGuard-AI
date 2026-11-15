// One-off, idempotent backfill: encrypt any legacy plaintext Google tokens
// stored in `connected_accounts` under the `encrypted_*` columns.
//
// DRY-RUN BY DEFAULT. Pass --apply to actually write.
//
// Usage:
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... OAUTH_TOKEN_ENC_KEY=... \
//     deno run --allow-env --allow-net scripts/backfill-encrypt-tokens.ts [--apply]
//
// Properties:
// - Never prints token values (only account ids and counts).
// - Idempotent: rows whose tokens already carry a vN. envelope are skipped, so
//   it is safe to re-run.
// - Uses the same encryption helper as the Edge Function, so the format matches.
import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import {
  encryptToken,
  isEncryptedToken,
} from "../supabase/functions/youtube-oauth/crypto.ts";

const apply = Deno.args.includes("--apply");

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

if (!SUPABASE_URL || !SERVICE_ROLE) {
  console.error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.");
  Deno.exit(1);
}
if (!Deno.env.get("OAUTH_TOKEN_ENC_KEY")) {
  console.error("Missing OAUTH_TOKEN_ENC_KEY (required to encrypt).");
  Deno.exit(1);
}

const supabase = createClient(SUPABASE_URL, SERVICE_ROLE, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const { data: rows, error } = await supabase
  .from("connected_accounts")
  .select("id, encrypted_access_token, encrypted_refresh_token");

if (error) {
  console.error("Failed to load connected_accounts:", error.message);
  Deno.exit(1);
}

const TOKEN_COLUMNS = [
  "encrypted_access_token",
  "encrypted_refresh_token",
] as const;

let scanned = 0;
let touched = 0;
let skipped = 0;

for (const row of rows ?? []) {
  scanned++;
  const patch: Record<string, string> = {};
  for (const column of TOKEN_COLUMNS) {
    const value = row[column] as string | null;
    if (!value) continue;
    if (isEncryptedToken(value)) continue; // already encrypted — idempotent
    patch[column] = await encryptToken(value);
  }

  if (Object.keys(patch).length === 0) {
    skipped++;
    continue;
  }

  if (!apply) {
    console.log(
      `[dry-run] would encrypt ${Object.keys(patch).length} token(s) for account ${row.id}`,
    );
    touched++;
    continue;
  }

  const { error: updateError } = await supabase
    .from("connected_accounts")
    .update(patch)
    .eq("id", row.id);
  if (updateError) {
    console.error(`Failed to update account ${row.id}:`, updateError.message);
    continue;
  }
  touched++;
}

console.log(
  `${apply ? "Applied" : "Dry-run complete"} — scanned: ${scanned}, ` +
    `${apply ? "updated" : "would update"}: ${touched}, ` +
    `already-encrypted/skipped: ${skipped}`,
);
