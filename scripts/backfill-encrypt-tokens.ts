// One-off, idempotent migration: encrypt legacy plaintext Google tokens stored
// in `connected_accounts` under the `encrypted_*` columns.
//
// READ-ONLY BY DEFAULT (dry run). Pass --apply to write.
//
// Usage:
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... OAUTH_TOKEN_ENC_KEY=... \
//     deno run --allow-env --allow-net scripts/backfill-encrypt-tokens.ts \
//     [--apply] [--batch-size=500]
//
// Guarantees:
// - Never prints token values or encryption keys (only account ids and counts).
// - Idempotent: rows already carrying a valid vN envelope are skipped, so a
//   re-run (or a re-run after an interruption) resumes safely.
// - Paginated: reads in bounded batches, so the whole table is never loaded
//   into memory and processing never silently stops at the server row limit.
// - Optimistic concurrency: an update only lands when the row's token columns
//   are unchanged since the read; concurrent edits become reported conflicts
//   (left for a later retry), never silent overwrites.
// - Fail-closed: unclassifiable (malformed/unsupported) ciphertext aborts the
//   run safely before any write for that batch; other errors are counted and
//   the run exits nonzero so they can be retried.
// - Dry-run and apply share the exact same selection and classification logic.
import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import {
  classifyStoredToken,
  encryptToken,
} from "../supabase/functions/youtube-oauth/crypto.ts";

const TOKEN_COLUMNS = [
  "encrypted_access_token",
  "encrypted_refresh_token",
] as const;
type TokenColumn = (typeof TOKEN_COLUMNS)[number];

const DEFAULT_BATCH_SIZE = 500;

export interface ConnectedAccountRow {
  id: string;
  encrypted_access_token: string | null;
  encrypted_refresh_token: string | null;
}

export interface StoreError {
  message: string;
}
export interface PageResult {
  data: ConnectedAccountRow[];
  error: StoreError | null;
}
export interface UpdateResult {
  affected: number;
  error: StoreError | null;
}

// Minimal storage seam so the migration logic is testable without a live DB.
export interface TokenStore {
  // Reads a page of accounts ordered by id (ascending), inclusive range.
  fetchPage(offset: number, limit: number): Promise<PageResult>;
  // Applies `patch` only when the row identified by `id` still holds exactly
  // the `original` token values; reports the number of rows actually affected.
  updateIfUnchanged(
    id: string,
    original: Record<TokenColumn, string | null>,
    patch: Partial<Record<TokenColumn, string>>,
  ): Promise<UpdateResult>;
}

export interface BackfillReport {
  aborted: boolean;
  scanned: number;
  needsEncryption: number;
  encrypted: number;
  alreadyEncrypted: number;
  empty: number;
  conflicts: string[];
  failures: string[];
  invalid: Array<{ id: string; reason: string }>;
  fetchFailures: number;
}

export interface BackfillOptions {
  apply: boolean;
  batchSize: number;
  encrypt: (plaintext: string) => Promise<string>;
  store: TokenStore;
  log: (line: string) => void;
}

function emptyReport(): BackfillReport {
  return {
    aborted: false,
    scanned: 0,
    needsEncryption: 0,
    encrypted: 0,
    alreadyEncrypted: 0,
    empty: 0,
    conflicts: [],
    failures: [],
    invalid: [],
    fetchFailures: 0,
  };
}

// The run is unresolved (nonzero exit) when any account could not be classified,
// could not be updated, conflicted, or the scan was interrupted.
export function hasUnresolvedFailures(report: BackfillReport): boolean {
  return (
    report.aborted ||
    report.invalid.length > 0 ||
    report.conflicts.length > 0 ||
    report.failures.length > 0 ||
    report.fetchFailures > 0
  );
}

export async function runBackfill(
  opts: BackfillOptions,
): Promise<BackfillReport> {
  const report = emptyReport();
  let offset = 0;

  while (true) {
    const { data, error } = await opts.store.fetchPage(offset, opts.batchSize);
    if (error) {
      opts.log(`Fetch failed at offset ${offset}: ${error.message}`);
      report.fetchFailures++;
      break; // Stop; a re-run resumes idempotently.
    }
    if (data.length === 0) break;

    offset += data.length;

    // Classify the whole page before writing anything, so a malformed record
    // can never leave this batch half-migrated.
    const classified = data.map((row) => {
      report.scanned++;
      const columns = TOKEN_COLUMNS.map((column) => ({
        column,
        value: row[column],
        classification: classifyStoredToken(row[column]),
      }));
      return { row, columns };
    });

    const unclassified = classified.filter((entry) =>
      entry.columns.some((c) => c.classification.kind === "invalid")
    );
    if (unclassified.length > 0) {
      for (const entry of unclassified) {
        for (const c of entry.columns) {
          if (c.classification.kind === "invalid") {
            report.invalid.push({
              id: entry.row.id,
              reason: `${c.column}: ${c.classification.reason}`,
            });
          }
        }
      }
      opts.log(
        `Aborting: ${unclassified.length} account(s) hold unclassifiable ` +
          `ciphertext; no writes performed for this batch.`,
      );
      report.aborted = true;
      return report;
    }

    for (const entry of classified) {
      const plaintextColumns = entry.columns.filter((c) =>
        c.classification.kind === "plaintext"
      );
      const encryptedCount = entry.columns.filter((c) =>
        c.classification.kind === "encrypted"
      ).length;

      if (plaintextColumns.length === 0) {
        if (encryptedCount === 0) report.empty++;
        else report.alreadyEncrypted++;
        continue;
      }

      report.needsEncryption++;

      const patch: Partial<Record<TokenColumn, string>> = {};
      try {
        for (const c of plaintextColumns) {
          patch[c.column] = await opts.encrypt(c.value as string);
        }
      } catch (err) {
        report.failures.push(entry.row.id);
        opts.log(
          `Encrypt failed for account ${entry.row.id}: ${(err as Error).message}`,
        );
        continue;
      }

      if (!opts.apply) {
        report.encrypted++;
        opts.log(
          `[dry-run] would encrypt ${plaintextColumns.length} token(s) for account ${entry.row.id}`,
        );
        continue;
      }

      const original: Record<TokenColumn, string | null> = {
        encrypted_access_token: entry.row.encrypted_access_token,
        encrypted_refresh_token: entry.row.encrypted_refresh_token,
      };
      const { affected, error: updateError } = await opts.store
        .updateIfUnchanged(entry.row.id, original, patch);

      if (updateError) {
        report.failures.push(entry.row.id);
        opts.log(
          `Update failed for account ${entry.row.id}: ${updateError.message}`,
        );
        continue;
      }
      if (affected === 0) {
        report.conflicts.push(entry.row.id);
        opts.log(
          `Conflict: account ${entry.row.id} changed since read; deferred for retry.`,
        );
        continue;
      }
      report.encrypted++;
    }

    if (data.length < opts.batchSize) break;
  }

  return report;
}

// ── Supabase-backed store ──────────────────────────────────────
// Narrow structural types keep the adapter explicit without `any`.
export interface SupabaseLikeQuery
  extends PromiseLike<{ data: unknown; error: StoreError | null }> {
  select(columns?: string): SupabaseLikeQuery;
  order(column: string, options: { ascending: boolean }): SupabaseLikeQuery;
  range(from: number, to: number): SupabaseLikeQuery;
  update(values: Record<string, unknown>): SupabaseLikeQuery;
  eq(column: string, value: unknown): SupabaseLikeQuery;
  is(column: string, value: unknown): SupabaseLikeQuery;
  maybeSingle(): SupabaseLikeQuery;
}

export interface SupabaseLikeClient {
  from(table: string): SupabaseLikeQuery;
}

export function createSupabaseTokenStore(client: SupabaseLikeClient): TokenStore {
  return {
    async fetchPage(offset, limit) {
      const { data, error } = await client
        .from("connected_accounts")
        .select("id, encrypted_access_token, encrypted_refresh_token")
        .order("id", { ascending: true })
        .range(offset, offset + limit - 1);
      return {
        data: (data ?? []) as ConnectedAccountRow[],
        error: error ?? null,
      };
    },
    async updateIfUnchanged(id, original, patch) {
      // Preserve both token values captured from the initial page read.
      const accessValue = original.encrypted_access_token;
      const refreshValue = original.encrypted_refresh_token;

      // Optimistic lock: the update is applied only when BOTH original token
      // columns still hold the exact values read earlier. A null is matched
      // with `is`, a value with `eq`; either mismatch filters the row out, so
      // concurrent edits affect zero rows instead of being overwritten.
      let query = client
        .from("connected_accounts")
        .update(patch)
        .eq("id", id);

      query = accessValue === null
        ? query.is("encrypted_access_token", null)
        : query.eq("encrypted_access_token", accessValue);

      query = refreshValue === null
        ? query.is("encrypted_refresh_token", null)
        : query.eq("encrypted_refresh_token", refreshValue);

      // `maybeSingle` returns the affected row id, or null when no row matched
      // (a concurrent change). A null result is a conflict, never a success.
      const { data, error } = await query.select("id").maybeSingle();
      return {
        affected: data ? 1 : 0,
        error: error ?? null,
      };
    },
  };
}

// ── CLI ────────────────────────────────────────────────────────
export function parseBatchSize(args: string[]): number {
  const flag = args.find((arg) => arg.startsWith("--batch-size"));
  const inline = flag && flag.includes("=")
    ? flag.slice(flag.indexOf("=") + 1)
    : undefined;
  const raw = inline ?? (flag ? args[args.indexOf(flag) + 1] : undefined) ??
    Deno.env.get("BACKFILL_BATCH_SIZE");
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.floor(parsed)
    : DEFAULT_BATCH_SIZE;
}

function printSummary(report: BackfillReport, apply: boolean): void {
  const verb = apply ? "encrypted" : "would encrypt";
  console.log(
    [
      `${apply ? "Applied" : "Dry run"} — scanned: ${report.scanned}`,
      `  accounts needing encryption: ${report.needsEncryption}`,
      `  ${verb}: ${report.encrypted}`,
      `  already encrypted: ${report.alreadyEncrypted}`,
      `  empty (no tokens): ${report.empty}`,
      `  conflicts: ${report.conflicts.length}`,
      `  failures: ${report.failures.length}`,
      `  unclassified (aborted): ${report.invalid.length}`,
      `  fetch failures: ${report.fetchFailures}`,
    ].join("\n"),
  );
}

if (import.meta.main) {
  const apply = Deno.args.includes("--apply");
  const batchSize = parseBatchSize(Deno.args);

  const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceRole = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!SUPABASE_URL || !serviceRole) {
    console.error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.");
    Deno.exit(1);
  }
  if (!Deno.env.get("OAUTH_TOKEN_ENC_KEY")) {
    console.error("Missing OAUTH_TOKEN_ENC_KEY (required to encrypt).");
    Deno.exit(1);
  }

  const client = createClient(SUPABASE_URL, serviceRole, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const store = createSupabaseTokenStore(client as unknown as SupabaseLikeClient);

  const report = await runBackfill({
    apply,
    batchSize,
    encrypt: encryptToken,
    store,
    log: console.log,
  });
  printSummary(report, apply);

  if (hasUnresolvedFailures(report)) {
    console.error(
      "Migration finished with unresolved conflicts/failures; re-run after review.",
    );
    Deno.exit(1);
  }
}
