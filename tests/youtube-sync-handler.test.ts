// Behavioural tests for the youtube-sync HTTP/auth layer.
//
// Run with:
//   deno test --allow-env --allow-read --allow-net tests/youtube-sync-handler.test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";

import type { AdminClient } from "../supabase/functions/_shared/db.ts";
import type { Store } from "../supabase/functions/_shared/db.ts";

const HANDLER_URL = new URL(
  "../supabase/functions/_shared/handler.ts",
  import.meta.url,
).href;

// Two independent credentials, as sent by the pg_cron → pg_net scheduler:
//   - apikey          → the project's Supabase *secret* API key
//   - x-ingest-secret → the internal INGEST_INTERNAL_SECRET (separate value)
const INTERNAL_SECRET = "internal-secret-value";
const API_KEY = "sb_secret_test_key_value";

// Loads a fresh handler module (cache-busted) with the given environment so the
// module-level APP_ORIGINS / SUPABASE_URL reads are re-evaluated.
async function loadHandler(
  tag: string,
  env: Record<string, string | undefined>,
) {
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) Deno.env.delete(key);
    else Deno.env.set(key, value);
  }
  return await import(
    `${HANDLER_URL}?scenario=${tag}`
  ) as typeof import("../supabase/functions/_shared/handler.ts");
}

// Minimal fake admin client supporting the exact chains the handler uses.
type Row = Record<string, unknown>;
function fakeAdmin(tables: Record<string, Row[]>): AdminClient {
  const from = (table: string) => {
    const filters: Array<[string, unknown]> = [];
    const rows = () =>
      (tables[table] ?? []).filter((r) => filters.every(([c, v]) => r[c] === v));
    const builder = {
      select: () => builder,
      eq: (c: string, v: unknown) => {
        filters.push([c, v]);
        return builder;
      },
      limit: () => builder,
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      then: (resolve: (v: unknown) => unknown) =>
        Promise.resolve({ data: rows(), error: null }).then(resolve),
    };
    return builder;
  };
  return { from } as unknown as AdminClient;
}

// Store stub — the handler tests exercise routing/auth, not ingestion logic.
const storeStub = {
  listSyncableAccounts: async () => [],
} as unknown as Store;

function handlerDeps(
  opts: {
    userId?: string | null;
    tables?: Record<string, Row[]>;
    internalSecret?: string;
    apiKeys?: string[];
  } = {},
): import("../supabase/functions/_shared/handler.ts").HandlerDependencies {
  const deps = {
    getUser: async () => ({ userId: opts.userId ?? null }),
    getAdminClient: () => fakeAdmin(opts.tables ?? {}),
    createIngestDeps: () => ({
      store: storeStub,
      quota: { dailyUnits: 10_000, reserveUnits: 2_000, maxUnitsPerRun: 1_000 },
      batch: {
        maxAccountsPerRun: 3,
        maxVideosPerAccount: 10,
        maxCommentsPerVideo: 50,
        maxCommentsPerAccount: 200,
        pageSize: 25,
      },
      adapters: {},
      resolveAccessToken: async () => ({ accessToken: "t", patch: null }),
      log: () => {},
    }),
    // `??` (not `||`) so an explicit "" models "secret not configured".
    internalSecret: () => opts.internalSecret ?? INTERNAL_SECRET,
    expectedApiKeys: () => opts.apiKeys ?? [API_KEY],
  };
  return deps as unknown as import("../supabase/functions/_shared/handler.ts").HandlerDependencies;
}

function req(
  action: string,
  opts: {
    method?: string;
    auth?: string;
    origin?: string;
    apikey?: string;
    ingestSecret?: string;
  } = {},
): Request {
  const headers: Record<string, string> = {};
  if (opts.auth) headers["Authorization"] = opts.auth;
  if (opts.origin) headers["Origin"] = opts.origin;
  if (opts.apikey !== undefined) headers["apikey"] = opts.apikey;
  if (opts.ingestSecret !== undefined) headers["x-ingest-secret"] = opts.ingestSecret;
  return new Request(`https://example.com/functions/v1/youtube-sync?action=${action}`, {
    method: opts.method ?? "POST",
    headers,
  });
}

// A correctly authenticated scheduled request (both credentials present/correct).
function scheduledReq(action = "sync_all"): Request {
  return req(action, { apikey: API_KEY, ingestSecret: INTERNAL_SECRET });
}

// The pg_cron → pg_net scheduler form: no query string, JSON body action.
function bodyReq(
  body: string,
  opts: { query?: string; apikey?: string; ingestSecret?: string } = {},
): Request {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.apikey !== undefined) headers["apikey"] = opts.apikey;
  if (opts.ingestSecret !== undefined) headers["x-ingest-secret"] = opts.ingestSecret;
  const qs = opts.query ? `?action=${opts.query}` : "";
  return new Request(`https://example.com/functions/v1/youtube-sync${qs}`, {
    method: "POST",
    headers,
    body,
  });
}

// ── action from JSON body (scheduler form) ─────────────────────

Deno.test("sync_all: accepts the action from a JSON body when authenticated", async () => {
  const mod = await loadHandler("body-ok", { SUPABASE_URL: "https://x.supabase.co" });
  const res = await mod.handleRequest(
    bodyReq(JSON.stringify({ action: "sync_all" }), { apikey: API_KEY, ingestSecret: INTERNAL_SECRET }),
    handlerDeps(),
  );
  assertEquals(res.status, 200);
  assertEquals((await res.json()).ok, true);
});

Deno.test("sync_all: body action still requires internal authentication", async () => {
  const mod = await loadHandler("body-anon", { SUPABASE_URL: "https://x.supabase.co" });
  const res = await mod.handleRequest(bodyReq(JSON.stringify({ action: "sync_all" })), handlerDeps());
  assertEquals(res.status, 401);
});

Deno.test("action: conflicting query and body actions are rejected", async () => {
  const mod = await loadHandler("body-conflict", { SUPABASE_URL: "https://x.supabase.co" });
  const res = await mod.handleRequest(
    bodyReq(JSON.stringify({ action: "sync_all" }), {
      query: "status",
      apikey: API_KEY,
      ingestSecret: INTERNAL_SECRET,
    }),
    handlerDeps(),
  );
  assertEquals(res.status, 400);
  assertEquals((await res.json()).error, "Conflicting action.");
});

Deno.test("action: malformed JSON body falls back to unknown action", async () => {
  const mod = await loadHandler("body-bad-json", { SUPABASE_URL: "https://x.supabase.co" });
  const res = await mod.handleRequest(
    bodyReq("{not json", { apikey: API_KEY, ingestSecret: INTERNAL_SECRET }),
    handlerDeps(),
  );
  assertEquals(res.status, 400);
  assertEquals((await res.json()).error, "Unknown action.");
});

Deno.test("action: non-string body action is ignored", async () => {
  const mod = await loadHandler("body-non-string", { SUPABASE_URL: "https://x.supabase.co" });
  const res = await mod.handleRequest(
    bodyReq(JSON.stringify({ action: ["sync_all"] }), { apikey: API_KEY, ingestSecret: INTERNAL_SECRET }),
    handlerDeps(),
  );
  assertEquals(res.status, 400);
});

// ── sync_all: scheduled/internal authentication ────────────────

Deno.test("sync_all: rejects unauthenticated public callers", async () => {
  const mod = await loadHandler("anon", { SUPABASE_URL: "https://x.supabase.co" });
  const res = await mod.handleRequest(req("sync_all"), handlerDeps());
  assertEquals(res.status, 401);
  const body = await res.json();
  assertEquals(body.error, "Unauthorized.");
});

Deno.test("sync_all: rejects a request with the correct apikey but a missing internal secret", async () => {
  const mod = await loadHandler("no-secret", { SUPABASE_URL: "https://x.supabase.co" });
  const res = await mod.handleRequest(
    req("sync_all", { apikey: API_KEY }),
    handlerDeps(),
  );
  assertEquals(res.status, 401);
});

Deno.test("sync_all: rejects a request with the correct internal secret but a missing apikey", async () => {
  const mod = await loadHandler("no-apikey", { SUPABASE_URL: "https://x.supabase.co" });
  const res = await mod.handleRequest(
    req("sync_all", { ingestSecret: INTERNAL_SECRET }),
    handlerDeps(),
  );
  assertEquals(res.status, 401);
});

Deno.test("sync_all: rejects an incorrect apikey", async () => {
  const mod = await loadHandler("bad-apikey", { SUPABASE_URL: "https://x.supabase.co" });
  const res = await mod.handleRequest(
    req("sync_all", { apikey: "sb_secret_not_the_key", ingestSecret: INTERNAL_SECRET }),
    handlerDeps(),
  );
  assertEquals(res.status, 401);
});

Deno.test("sync_all: rejects an incorrect internal secret", async () => {
  const mod = await loadHandler("bad-secret", { SUPABASE_URL: "https://x.supabase.co" });
  const res = await mod.handleRequest(
    req("sync_all", { apikey: API_KEY, ingestSecret: "wrong-internal-secret" }),
    handlerDeps(),
  );
  assertEquals(res.status, 401);
});

Deno.test("sync_all: never accepts the internal secret presented as the apikey", async () => {
  const mod = await loadHandler("reused-secret", { SUPABASE_URL: "https://x.supabase.co" });
  // Both headers carry the internal secret; the apikey must still be rejected
  // because expectedApiKeys() never contains the internal secret.
  const res = await mod.handleRequest(
    req("sync_all", { apikey: INTERNAL_SECRET, ingestSecret: INTERNAL_SECRET }),
    handlerDeps(),
  );
  assertEquals(res.status, 401);
});

Deno.test("sync_all: accepts a correctly authenticated scheduled request", async () => {
  const mod = await loadHandler("internal", { SUPABASE_URL: "https://x.supabase.co" });
  const res = await mod.handleRequest(scheduledReq(), handlerDeps());
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.ok, true);
  assert(Array.isArray(body.results));
});

Deno.test("sync_all: fail-closed when the internal secret is not configured", async () => {
  const mod = await loadHandler("unset-secret", { SUPABASE_URL: "https://x.supabase.co" });
  const res = await mod.handleRequest(
    scheduledReq(),
    handlerDeps({ internalSecret: "" }),
  );
  assertEquals(res.status, 401);
});

Deno.test("sync_all: fail-closed when no Supabase secret api key is configured", async () => {
  const mod = await loadHandler("no-keys", { SUPABASE_URL: "https://x.supabase.co" });
  const res = await mod.handleRequest(
    scheduledReq(),
    handlerDeps({ apiKeys: [] }),
  );
  assertEquals(res.status, 401);
});

Deno.test("sync_all: rejects GET (only the scheduler POSTs)", async () => {
  const mod = await loadHandler("get", { SUPABASE_URL: "https://x.supabase.co" });
  const res = await mod.handleRequest(
    req("sync_all", { method: "GET", apikey: API_KEY, ingestSecret: INTERNAL_SECRET }),
    handlerDeps(),
  );
  assertEquals(res.status, 405);
});

// ── sync / status: user-JWT paths remain functional ────────────

Deno.test("sync: a signed-in user without a connected account gets 404", async () => {
  const mod = await loadHandler("sync-noaccount", { SUPABASE_URL: "https://x.supabase.co" });
  const res = await mod.handleRequest(
    req("sync", { auth: "Bearer user-jwt" }),
    handlerDeps({
      userId: "user-1",
      tables: { workspace_members: [{ workspace_id: "ws-1", user_id: "user-1" }] },
    }),
  );
  assertEquals(res.status, 404);
});

Deno.test("sync: anonymous callers are rejected even with the scheduled headers absent", async () => {
  const mod = await loadHandler("sync-anon", { SUPABASE_URL: "https://x.supabase.co" });
  const res = await mod.handleRequest(req("sync"), handlerDeps());
  assertEquals(res.status, 401);
});

Deno.test("status: anonymous is rejected", async () => {
  const mod = await loadHandler("status-anon", { SUPABASE_URL: "https://x.supabase.co" });
  const res = await mod.handleRequest(
    req("status", { method: "GET" }),
    handlerDeps(),
  );
  assertEquals(res.status, 401);
});

Deno.test("status: returns quota accounting for the caller's workspace", async () => {
  const mod = await loadHandler("status-ok", { SUPABASE_URL: "https://x.supabase.co" });
  const res = await mod.handleRequest(
    req("status", { method: "GET", auth: "Bearer user-jwt" }),
    handlerDeps({
      userId: "user-1",
      tables: {
        workspace_members: [{ workspace_id: "ws-1", user_id: "user-1" }],
        ingestion_status: [
          { workspace_id: "ws-1", connected_account_id: "acc-1", status: "succeeded" },
        ],
        api_usage: [
          { workspace_id: "ws-1", usage_date: new Date().toISOString().slice(0, 10), endpoint: "videos.list", units: 30 },
        ],
      },
    }),
  );
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.quota.unitsUsedToday, 30);
  assertEquals(body.quota.dailyLimit, 10_000);
  assertEquals(body.quota.remaining, 10_000 - 2_000 - 30);
  assertEquals(body.runs.length, 1);
  // Honest, non-unlimited advertised limits (decision 4).
  assertEquals(body.limits.connectedAccounts, 1);
});

// ── CORS / origin handling ─────────────────────────────────────

Deno.test("browser requests from a disallowed origin are rejected with 403", async () => {
  const mod = await loadHandler("origin", {
    SUPABASE_URL: "https://x.supabase.co",
    APP_ORIGINS: "https://app.commentguard.ai",
  });
  const res = await mod.handleRequest(
    req("status", { method: "GET", origin: "https://evil.example.com" }),
    handlerDeps(),
  );
  assertEquals(res.status, 403);
});

Deno.test("resolveAllowedOrigin echoes only allowlisted origins", async () => {
  const mod = await loadHandler("origin2", {
    SUPABASE_URL: "https://x.supabase.co",
    APP_ORIGINS: "https://app.commentguard.ai, https://staging.commentguard.ai",
  });
  assertEquals(mod.resolveAllowedOrigin("https://app.commentguard.ai"), "https://app.commentguard.ai");
  assertEquals(mod.resolveAllowedOrigin("https://evil.example.com"), null);
  assertEquals(mod.resolveAllowedOrigin("null"), null);
  assertEquals(mod.resolveAllowedOrigin(null), null);
});

// ── authenticate(): dual-credential, constant-time, fail-closed ─

Deno.test("authenticate: requires BOTH credentials and compares in constant time", async () => {
  const mod = await loadHandler("dual", { SUPABASE_URL: "https://x.supabase.co" });
  const deps = handlerDeps();

  // Both correct → internal.
  assertEquals(
    (await mod.authenticate(req("sync_all", { apikey: API_KEY, ingestSecret: INTERNAL_SECRET }), deps)).kind,
    "internal",
  );
  // Correct apikey, wrong (shorter) internal secret.
  assertEquals(
    (await mod.authenticate(req("sync_all", { apikey: API_KEY, ingestSecret: "short" }), deps)).kind,
    "anonymous",
  );
  // Wrong apikey, correct internal secret.
  assertEquals(
    (await mod.authenticate(req("sync_all", { apikey: "short", ingestSecret: INTERNAL_SECRET }), deps)).kind,
    "anonymous",
  );
  // Missing both.
  assertEquals((await mod.authenticate(req("sync_all"), deps)).kind, "anonymous");
});
