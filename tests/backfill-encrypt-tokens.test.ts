// Tests for the token-encryption backfill migration.
//
// Run with:
//   deno test --allow-env --allow-read --allow-net tests/backfill-encrypt-tokens.test.ts
//
// The migration logic is exercised through an in-memory TokenStore, so no live
// Supabase database is ever touched and the script is never executed.
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  classifyStoredToken,
  encryptToken,
} from "../supabase/functions/youtube-oauth/crypto.ts";
import {
  type BackfillReport,
  type ConnectedAccountRow,
  createSupabaseTokenStore,
  hasUnresolvedFailures,
  parseBatchSize,
  runBackfill,
  type StoreError,
  type SupabaseLikeClient,
  type SupabaseLikeQuery,
  type TokenStore,
} from "../scripts/backfill-encrypt-tokens.ts";

// Test-only key (never a real secret): 32 bytes, base64.
Deno.env.set(
  "OAUTH_TOKEN_ENC_KEY",
  btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
);
const encrypt = (plaintext: string) => encryptToken(plaintext);

const row = (
  id: string,
  access: string | null,
  refresh: string | null,
): ConnectedAccountRow => ({
  id,
  encrypted_access_token: access,
  encrypted_refresh_token: refresh,
});

const noopLog = () => {};

function collectingLog() {
  const lines: string[] = [];
  return { lines, log: (line: string) => lines.push(line) };
}

// In-memory TokenStore that models optimistic concurrency: an update only
// affects a row whose current token columns still equal the originals.
class FakeStore implements TokenStore {
  rows: ConnectedAccountRow[];
  failOnFetchCall: number | null = null;
  updateErrors = new Set<string>();
  afterFetch: (() => void) | null = null;
  fetchCalls: Array<{ offset: number; limit: number }> = [];
  updates: Array<{ id: string; patch: Record<string, string>; original: Record<string, string | null> }> = [];

  constructor(rows: ConnectedAccountRow[]) {
    this.rows = rows.map((r) => ({ ...r }));
  }

  fetchPage(offset: number, limit: number) {
    this.fetchCalls.push({ offset, limit });
    if (this.failOnFetchCall === this.fetchCalls.length) {
      return Promise.resolve({ data: [], error: { message: "network down" } });
    }
    const data = this.rows.slice(offset, offset + limit).map((r) => ({ ...r }));
    const hook = this.afterFetch;
    this.afterFetch = null;
    hook?.();
    return Promise.resolve({ data, error: null });
  }

  updateIfUnchanged(
    id: string,
    original: Record<"encrypted_access_token" | "encrypted_refresh_token", string | null>,
    patch: Partial<Record<"encrypted_access_token" | "encrypted_refresh_token", string>>,
  ) {
    this.updates.push({
      id,
      patch: { ...patch } as Record<string, string>,
      original: { ...original },
    });
    if (this.updateErrors.has(id)) {
      return Promise.resolve({ affected: 0, error: { message: "db error" } });
    }
    const target = this.rows.find((r) => r.id === id);
    if (!target) return Promise.resolve({ affected: 0, error: null });
    const unchanged =
      target.encrypted_access_token === original.encrypted_access_token &&
      target.encrypted_refresh_token === original.encrypted_refresh_token;
    if (!unchanged) return Promise.resolve({ affected: 0, error: null });
    Object.assign(target, patch);
    return Promise.resolve({ affected: 1, error: null });
  }
}

const isEnvelope = (value: string | null) =>
  typeof value === "string" && value.startsWith("v1.");

// ── Real Supabase adapter test doubles ─────────────────────────
// These exercise `createSupabaseTokenStore` itself (not just the fake store),
// so the actual OCC query the migration issues is verified end to end.

type QueryResult = { data: unknown; error: StoreError | null };

// In-memory table that evaluates the filters the adapter builds, mirroring SQL
// semantics: `IS NULL`/`IS value` compares by identity, while `=` never matches
// NULL (so a wrongly-generated `.eq(col, null)` would wrongly affect 0 rows).
class MemoryQuery implements SupabaseLikeQuery {
  private op: "select" | "update" | null = null;
  private updateValues: Record<string, unknown> | null = null;
  private filters: Array<{ type: "eq" | "is"; column: string; value: unknown }> = [];
  private orderBy: { column: string; ascending: boolean } | null = null;
  private bounds: { from: number; to: number } | null = null;
  private single = false;

  constructor(private readonly client: MemoryClient) {}

  select(): SupabaseLikeQuery {
    this.op = this.op ?? "select";
    return this;
  }
  order(column: string, options: { ascending: boolean }): SupabaseLikeQuery {
    this.orderBy = { column, ascending: options.ascending };
    return this;
  }
  range(from: number, to: number): SupabaseLikeQuery {
    this.bounds = { from, to };
    return this;
  }
  update(values: Record<string, unknown>): SupabaseLikeQuery {
    this.op = "update";
    this.updateValues = values;
    return this;
  }
  eq(column: string, value: unknown): SupabaseLikeQuery {
    this.filters.push({ type: "eq", column, value });
    return this;
  }
  is(column: string, value: unknown): SupabaseLikeQuery {
    this.filters.push({ type: "is", column, value });
    return this;
  }
  maybeSingle(): SupabaseLikeQuery {
    this.single = true;
    return this;
  }

  then<TResult1 = QueryResult, TResult2 = never>(
    onfulfilled?:
      | ((value: QueryResult) => TResult1 | PromiseLike<TResult1>)
      | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve(this.execute()).then(onfulfilled, onrejected);
  }

  private matches(row: ConnectedAccountRow): boolean {
    const record = row as unknown as Record<string, unknown>;
    return this.filters.every((f) => {
      const current = record[f.column];
      if (f.type === "is") {
        return f.value === null ? current === null : current === f.value;
      }
      return f.value === null ? false : current === f.value; // `= NULL` never matches
    });
  }

  private execute(): QueryResult {
    if (this.op === "update") {
      const matched = this.client.rows.filter((r) => this.matches(r));
      if (matched.some((r) => this.client.updateErrors.has(r.id))) {
        return { data: null, error: { message: "db error" } };
      }
      for (const r of matched) Object.assign(r, this.updateValues);
      if (this.single) {
        // `maybeSingle` returns one row or null — never an array.
        return {
          data: matched.length > 0 ? { id: matched[0].id } : null,
          error: null,
        };
      }
      return { data: matched.map((r) => ({ id: r.id })), error: null };
    }

    let rows = [...this.client.rows];
    if (this.orderBy) {
      const { column, ascending } = this.orderBy;
      rows.sort((a, b) => {
        const av = (a as unknown as Record<string, string>)[column];
        const bv = (b as unknown as Record<string, string>)[column];
        const cmp = av < bv ? -1 : av > bv ? 1 : 0;
        return ascending ? cmp : -cmp;
      });
    }
    if (this.bounds) rows = rows.slice(this.bounds.from, this.bounds.to + 1);

    const result = rows.map((r) => ({ ...r }));
    const hook = this.client.onAfterSelect;
    this.client.onAfterSelect = null;
    hook?.();
    return { data: result, error: null };
  }
}

class MemoryClient implements SupabaseLikeClient {
  rows: ConnectedAccountRow[];
  updateErrors = new Set<string>();
  // Fires once after the first page read, to simulate a concurrent writer that
  // mutates a row between the read and the optimistic update.
  onAfterSelect: (() => void) | null = null;

  constructor(rows: ConnectedAccountRow[]) {
    this.rows = rows.map((r) => ({ ...r }));
  }
  from(): SupabaseLikeQuery {
    return new MemoryQuery(this);
  }
}

// Records every builder call so the generated query can be asserted literally.
class RecordingQuery implements SupabaseLikeQuery {
  calls: Array<[method: string, ...args: unknown[]]> = [];
  result: QueryResult = { data: { id: "acct-1" }, error: null };

  select(columns?: string): SupabaseLikeQuery {
    this.calls.push(["select", columns]);
    return this;
  }
  order(column: string, options: { ascending: boolean }): SupabaseLikeQuery {
    this.calls.push(["order", column, options.ascending]);
    return this;
  }
  range(from: number, to: number): SupabaseLikeQuery {
    this.calls.push(["range", from, to]);
    return this;
  }
  update(values: Record<string, unknown>): SupabaseLikeQuery {
    this.calls.push(["update", values]);
    return this;
  }
  eq(column: string, value: unknown): SupabaseLikeQuery {
    this.calls.push(["eq", column, value]);
    return this;
  }
  is(column: string, value: unknown): SupabaseLikeQuery {
    this.calls.push(["is", column, value]);
    return this;
  }
  maybeSingle(): SupabaseLikeQuery {
    this.calls.push(["maybeSingle"]);
    return this;
  }

  then<TResult1 = QueryResult, TResult2 = never>(
    onfulfilled?:
      | ((value: QueryResult) => TResult1 | PromiseLike<TResult1>)
      | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve(this.result).then(onfulfilled, onrejected);
  }
}

// ── Classifier ─────────────────────────────────────────────────
Deno.test("classify: empty / plaintext / encrypted / invalid", async () => {
  assertEquals(classifyStoredToken(null).kind, "empty");
  assertEquals(classifyStoredToken("").kind, "empty");
  assertEquals(classifyStoredToken("ya29.raw-token").kind, "plaintext");

  const ct = await encrypt("token");
  assertEquals(classifyStoredToken(ct).kind, "encrypted");

  assertEquals(classifyStoredToken("v2.AAAA.BBBB").kind, "invalid");
  assertEquals(classifyStoredToken("v1.onlytwo").kind, "invalid");
  assertEquals(classifyStoredToken("v1.not-base64!!.BBBB").kind, "invalid");
  assertEquals(classifyStoredToken("v1.AAAA.short").kind, "invalid");
});

// ── Pagination ─────────────────────────────────────────────────
Deno.test("pagination: reads successive batches until exhausted", async () => {
  const store = new FakeStore([
    row("a", "AT-a", "RT-a"),
    row("b", "AT-b", "RT-b"),
    row("c", "AT-c", "RT-c"),
    row("d", "AT-d", "RT-d"),
    row("e", "AT-e", "RT-e"),
  ]);
  const report = await runBackfill({
    apply: false,
    batchSize: 2,
    encrypt,
    store,
    log: noopLog,
  });

  assertEquals(store.fetchCalls.map((c) => c.offset), [0, 2, 4]);
  assertEquals(report.scanned, 5);
  assertEquals(report.needsEncryption, 5);
});

Deno.test("pagination: every page is processed, never silently truncated", async () => {
  const rows = Array.from({ length: 7 }, (_, i) => row(`r${i}`, `AT-${i}`, null));
  const store = new FakeStore(rows);
  const report = await runBackfill({
    apply: true,
    batchSize: 3,
    encrypt,
    store,
    log: noopLog,
  });

  assertEquals(store.fetchCalls.map((c) => c.offset), [0, 3, 6]);
  assertEquals(report.scanned, 7);
  assertEquals(report.encrypted, 7);
  assert(store.rows.every((r) => isEnvelope(r.encrypted_access_token)));
});

// ── Idempotency / classification buckets ───────────────────────
Deno.test("idempotency: already-encrypted rows are skipped without writes", async () => {
  const store = new FakeStore([
    row("a", await encrypt("AT-a"), await encrypt("RT-a")),
    row("b", await encrypt("AT-b"), null),
  ]);
  const report = await runBackfill({
    apply: true,
    batchSize: 100,
    encrypt,
    store,
    log: noopLog,
  });

  assertEquals(report.alreadyEncrypted, 2);
  assertEquals(report.needsEncryption, 0);
  assertEquals(report.encrypted, 0);
  assertEquals(store.updates.length, 0);
  assert(!hasUnresolvedFailures(report));
});

Deno.test("empty accounts are counted separately", async () => {
  const store = new FakeStore([row("a", null, null), row("b", null, "")]);
  const report = await runBackfill({
    apply: true,
    batchSize: 100,
    encrypt,
    store,
    log: noopLog,
  });

  assertEquals(report.empty, 2);
  assertEquals(report.needsEncryption, 0);
  assert(!hasUnresolvedFailures(report));
});

// ── Dry-run vs apply ───────────────────────────────────────────
Deno.test("dry-run (default): plans writes but never touches the store", async () => {
  const store = new FakeStore([row("a", "AT-a", "RT-a")]);
  const { lines, log } = collectingLog();
  const report = await runBackfill({
    apply: false,
    batchSize: 100,
    encrypt,
    store,
    log,
  });

  assertEquals(report.needsEncryption, 1);
  assertEquals(report.encrypted, 1);
  assertEquals(store.updates.length, 0);
  assertEquals(store.rows[0].encrypted_access_token, "AT-a");
  assert(lines.some((l) => l.includes("dry-run")));
});

Deno.test("apply: encrypts plaintext through optimistic update", async () => {
  const store = new FakeStore([row("a", "AT-a", "RT-a")]);
  const report = await runBackfill({
    apply: true,
    batchSize: 100,
    encrypt,
    store,
    log: noopLog,
  });

  assertEquals(report.encrypted, 1);
  assertEquals(store.updates.length, 1);
  assertEquals(store.updates[0].original.encrypted_access_token, "AT-a");
  assert(isEnvelope(store.rows[0].encrypted_access_token));
  assert(isEnvelope(store.rows[0].encrypted_refresh_token));
});

Deno.test("dry-run and apply share the same classification logic", async () => {
  const seed = [
    row("a", "AT-a", "RT-a"),
    row("b", await encrypt("AT-b"), await encrypt("RT-b")),
    row("c", null, null),
    row("d", "AT-d", null),
  ];
  const dry = await runBackfill({
    apply: false,
    batchSize: 2,
    encrypt,
    store: new FakeStore(seed),
    log: noopLog,
  });
  const applied = await runBackfill({
    apply: true,
    batchSize: 2,
    encrypt,
    store: new FakeStore(seed),
    log: noopLog,
  });

  assertEquals(dry.scanned, applied.scanned);
  assertEquals(dry.needsEncryption, applied.needsEncryption);
  assertEquals(dry.alreadyEncrypted, applied.alreadyEncrypted);
  assertEquals(dry.empty, applied.empty);
  assertEquals(dry.needsEncryption, 2);
  assertEquals(dry.alreadyEncrypted, 1);
  assertEquals(dry.empty, 1);
});

// ── Malformed / unsupported ciphertext ─────────────────────────
Deno.test("malformed ciphertext aborts safely without writing and reports the id", async () => {
  const store = new FakeStore([
    row("a", "AT-a", "RT-a"),
    row("b", await encrypt("AT-b"), "v1.!!!.invalid"),
    row("c", "AT-c", null),
  ]);
  const { lines, log } = collectingLog();
  const report = await runBackfill({
    apply: true,
    batchSize: 100,
    encrypt,
    store,
    log,
  });

  assertEquals(report.aborted, true);
  assertEquals(report.invalid.length, 1);
  assertEquals(report.invalid[0].id, "b");
  assert(report.invalid[0].reason.includes("encrypted_refresh_token"));
  // No write may occur once an unclassifiable record is present in the batch.
  assertEquals(store.updates.length, 0);
  assertEquals(store.rows[0].encrypted_access_token, "AT-a");
  assert(lines.some((l) => l.includes("Aborting")));
  assert(hasUnresolvedFailures(report));
});

Deno.test("unsupported version is treated as unclassifiable, not skipped", async () => {
  const store = new FakeStore([row("a", "v2.AAAA.BBBB", null)]);
  const report = await runBackfill({
    apply: false,
    batchSize: 100,
    encrypt,
    store,
    log: noopLog,
  });

  assertEquals(report.aborted, true);
  assertEquals(report.invalid.length, 1);
  assertEquals(report.invalid[0].id, "a");
  assert(report.invalid[0].reason.includes("unsupported ciphertext version"));
  assert(hasUnresolvedFailures(report));
});

// ── Concurrency ────────────────────────────────────────────────
Deno.test("concurrency: a row changed after the read is a conflict, not an overwrite", async () => {
  const store = new FakeStore([row("a", "AT-a", "RT-a")]);
  // Simulate another writer changing the row after this run's read.
  store.afterFetch = () => {
    store.rows[0].encrypted_access_token = "CHANGED-EXTERNALLY";
  };

  const report = await runBackfill({
    apply: true,
    batchSize: 100,
    encrypt,
    store,
    log: noopLog,
  });

  assertEquals(report.conflicts, ["a"]);
  assertEquals(report.encrypted, 0);
  // The concurrent value must remain untouched for a later retry.
  assertEquals(store.rows[0].encrypted_access_token, "CHANGED-EXTERNALLY");
  assertEquals(store.updates[0].original.encrypted_access_token, "AT-a");
  assert(hasUnresolvedFailures(report));
});

// ── Partial failure ────────────────────────────────────────────
Deno.test("partial failure: one update error does not stop independent rows", async () => {
  const store = new FakeStore([
    row("a", "AT-a", null),
    row("b", "AT-b", null),
  ]);
  store.updateErrors.add("a");

  const report = await runBackfill({
    apply: true,
    batchSize: 100,
    encrypt,
    store,
    log: noopLog,
  });

  assertEquals(report.failures, ["a"]);
  assertEquals(report.encrypted, 1);
  assert(isEnvelope(store.rows[1].encrypted_access_token));
  assert(!isEnvelope(store.rows[0].encrypted_access_token));
  assert(hasUnresolvedFailures(report));
});

// ── Interrupted migration ──────────────────────────────────────
Deno.test("interruption: a page fetch error stops safely and is counted", async () => {
  const store = new FakeStore([
    row("a", "AT-a", null),
    row("b", "AT-b", null),
    row("c", "AT-c", null),
    row("d", "AT-d", null),
  ]);
  store.failOnFetchCall = 2; // first page succeeds, second fails

  const report = await runBackfill({
    apply: true,
    batchSize: 2,
    encrypt,
    store,
    log: noopLog,
  });

  assertEquals(report.fetchFailures, 1);
  assertEquals(report.scanned, 2);
  assertEquals(report.encrypted, 2);
  assert(hasUnresolvedFailures(report));
  // A re-run resumes idempotently: page 1 is now already-encrypted.
  const resume = await runBackfill({
    apply: true,
    batchSize: 2,
    encrypt,
    store,
    log: noopLog,
  });
  assertEquals(resume.scanned, 4);
  assertEquals(resume.encrypted, 2);
  assertEquals(resume.alreadyEncrypted, 2);
});

// ── Logging hygiene ────────────────────────────────────────────
Deno.test("no token values are ever logged", async () => {
  const store = new FakeStore([
    row("a", "SECRET-ACCESS", "SECRET-REFRESH"),
    row("b", "v2.AAAA.BBBB", null), // triggers the abort log line
  ]);
  const { lines, log } = collectingLog();
  await runBackfill({ apply: true, batchSize: 100, encrypt, store, log });

  const joined = lines.join("\n");
  assert(!joined.includes("SECRET-ACCESS"));
  assert(!joined.includes("SECRET-REFRESH"));
  assert(!joined.includes("v1."));
  assert(!joined.includes(Deno.env.get("OAUTH_TOKEN_ENC_KEY")!));
});

// ── Exit-status helper & CLI parsing ───────────────────────────
Deno.test("hasUnresolvedFailures: clean run exits zero, issues exit nonzero", () => {
  const clean: BackfillReport = {
    aborted: false,
    scanned: 1,
    needsEncryption: 0,
    encrypted: 0,
    alreadyEncrypted: 1,
    empty: 0,
    conflicts: [],
    failures: [],
    invalid: [],
    fetchFailures: 0,
  };
  assert(!hasUnresolvedFailures(clean));
  assert(hasUnresolvedFailures({ ...clean, conflicts: ["a"] }));
  assert(hasUnresolvedFailures({ ...clean, failures: ["a"] }));
  assert(hasUnresolvedFailures({ ...clean, aborted: true, invalid: [{ id: "a", reason: "x" }] }));
  assert(hasUnresolvedFailures({ ...clean, fetchFailures: 1 }));
});

Deno.test("parseBatchSize: flag, inline flag and default", () => {
  Deno.env.delete("BACKFILL_BATCH_SIZE");
  assertEquals(parseBatchSize([]), 500);
  assertEquals(parseBatchSize(["--apply"]), 500);
  assertEquals(parseBatchSize(["--batch-size=100"]), 100);
  assertEquals(parseBatchSize(["--batch-size", "250"]), 250);
  assertEquals(parseBatchSize(["--batch-size=0"]), 500);
});

// ── Supabase adapter: generated OCC query ──────────────────────
Deno.test("adapter query: guards id plus BOTH original token values", async () => {
  const q = new RecordingQuery();
  const store = createSupabaseTokenStore({ from: () => q });

  const res = await store.updateIfUnchanged(
    "acct-1",
    { encrypted_access_token: "AT-a", encrypted_refresh_token: "RT-a" },
    { encrypted_access_token: "v1.enc.at" },
  );

  assertEquals(res, { affected: 1, error: null });
  const has = (method: string, column?: string, value?: unknown) =>
    q.calls.some((c) =>
      c[0] === method && (column === undefined || c[1] === column) &&
      (value === undefined || c[2] === value)
    );

  assert(has("update"));
  assert(has("eq", "id", "acct-1"));
  // Both token columns are compared to the values read from the DB.
  assert(has("eq", "encrypted_access_token", "AT-a"));
  assert(has("eq", "encrypted_refresh_token", "RT-a"));
  assert(has("select", "id")); // updated-row verification
  assert(has("maybeSingle")); // exactly one row, or none
});

Deno.test("adapter query: a null original is guarded with is(), never eq()", async () => {
  const q = new RecordingQuery();
  const store = createSupabaseTokenStore({ from: () => q });

  await store.updateIfUnchanged(
    "acct-1",
    { encrypted_access_token: null, encrypted_refresh_token: "RT-a" },
    { encrypted_refresh_token: "v1.enc.rt" },
  );

  assert(
    q.calls.some((c) =>
      c[0] === "is" && c[1] === "encrypted_access_token" && c[2] === null
    ),
  );
  // `= NULL` is never valid SQL, so no eq() may be emitted for a null original.
  assert(
    !q.calls.some((c) => c[0] === "eq" && c[1] === "encrypted_access_token"),
  );
  assert(
    q.calls.some((c) =>
      c[0] === "eq" && c[1] === "encrypted_refresh_token" && c[2] === "RT-a"
    ),
  );
});

Deno.test("adapter: a returned row id means the guarded update affected one row", async () => {
  const q = new RecordingQuery();
  const store = createSupabaseTokenStore({ from: () => q });
  q.result = { data: { id: "a" }, error: null };

  const res = await store.updateIfUnchanged(
    "a",
    { encrypted_access_token: "x", encrypted_refresh_token: null },
    {},
  );
  assertEquals(res, { affected: 1, error: null });
});

Deno.test("adapter: no matching row (maybeSingle null) is zero affected, not a success", async () => {
  const q = new RecordingQuery();
  const store = createSupabaseTokenStore({ from: () => q });
  q.result = { data: null, error: null };

  const res = await store.updateIfUnchanged(
    "a",
    { encrypted_access_token: "x", encrypted_refresh_token: "y" },
    {},
  );
  assertEquals(res, { affected: 0, error: null });
});

Deno.test("adapter: a database error is reported separately from a conflict", async () => {
  const q = new RecordingQuery();
  const store = createSupabaseTokenStore({ from: () => q });
  q.result = { data: null, error: { message: "boom" } };

  const res = await store.updateIfUnchanged(
    "a",
    { encrypted_access_token: "x", encrypted_refresh_token: null },
    {},
  );
  assertEquals(res.affected, 0);
  assertEquals(res.error?.message, "boom");
});

// ── Supabase adapter: OCC behaviour through runBackfill ────────
Deno.test("adapter OCC: concurrent token change after read is a conflict, not an overwrite", async () => {
  const client = new MemoryClient([row("a", "AT-a", "RT-a")]);
  // Another writer changes the row between this run's read and its update.
  client.onAfterSelect = () => {
    client.rows[0].encrypted_access_token = "CHANGED-EXTERNALLY";
  };
  const store = createSupabaseTokenStore(client);

  const report = await runBackfill({
    apply: true,
    batchSize: 100,
    encrypt,
    store,
    log: noopLog,
  });

  assertEquals(report.conflicts, ["a"]);
  assertEquals(report.encrypted, 0);
  assertEquals(client.rows[0].encrypted_access_token, "CHANGED-EXTERNALLY");
  assert(hasUnresolvedFailures(report));
});

Deno.test("adapter OCC: null original is guarded correctly when the column changes", async () => {
  const client = new MemoryClient([row("a", "AT-a", null)]);
  client.onAfterSelect = () => {
    // The previously-null refresh token gains a value; the `IS NULL` guard must
    // stop the write so the concurrent value is preserved.
    client.rows[0].encrypted_refresh_token = "RACE-REFRESH";
  };
  const store = createSupabaseTokenStore(client);

  const report = await runBackfill({
    apply: true,
    batchSize: 100,
    encrypt,
    store,
    log: noopLog,
  });

  assertEquals(report.conflicts, ["a"]);
  assertEquals(report.encrypted, 0);
  assertEquals(client.rows[0].encrypted_refresh_token, "RACE-REFRESH");
  assertEquals(client.rows[0].encrypted_access_token, "AT-a");
  assert(hasUnresolvedFailures(report));
});

Deno.test("adapter OCC: partial update failure increments the failure counter", async () => {
  const client = new MemoryClient([row("a", "AT-a", null), row("b", "AT-b", null)]);
  client.updateErrors.add("a");
  const store = createSupabaseTokenStore(client);

  const report = await runBackfill({
    apply: true,
    batchSize: 100,
    encrypt,
    store,
    log: noopLog,
  });

  assertEquals(report.failures, ["a"]);
  assertEquals(report.conflicts, []);
  assertEquals(report.encrypted, 1);
  assert(isEnvelope(client.rows[1].encrypted_access_token));
  assert(!isEnvelope(client.rows[0].encrypted_access_token));
  assert(hasUnresolvedFailures(report));
});

