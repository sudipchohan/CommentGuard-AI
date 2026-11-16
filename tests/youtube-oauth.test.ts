// Behavioural tests for the youtube-oauth Edge Function security corrections.
//
// Run with (narrowly scoped permissions — no --allow-all):
//   deno test --allow-env --allow-read --allow-net tests/youtube-oauth.test.ts
//     --allow-env  module-level Deno.env reads
//     --allow-read reading supabase/config.toml
//     --allow-net  resolving the npm:/jsr: specifiers (network calls are
//                  intercepted in-process via a stubbed globalThis.fetch)
import { assertEquals, assert, assertRejects } from "jsr:@std/assert@1";

const MODULE_URL = new URL(
  "../supabase/functions/youtube-oauth/index.ts",
  import.meta.url,
).href;
const CRYPTO_URL = new URL(
  "../supabase/functions/youtube-oauth/crypto.ts",
  import.meta.url,
).href;

// Set the environment and load a fresh module instance (cache-busted) so the
// module-level env reads are re-evaluated for each scenario.
async function loadModule(
  tag: string,
  env: Record<string, string | undefined>,
) {
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) Deno.env.delete(key);
    else Deno.env.set(key, value);
  }
  return await import(`${MODULE_URL}?scenario=${tag}`);
}

async function loadCrypto(
  tag: string,
  env: Record<string, string | undefined>,
) {
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) Deno.env.delete(key);
    else Deno.env.set(key, value);
  }
  return await import(`${CRYPTO_URL}?scenario=${tag}`);
}

// Test-only keys (never real secrets). 32 bytes each.
const keyB64 = (fill: number) =>
  btoa(String.fromCharCode(...new Uint8Array(32).fill(fill)));
const TEST_KEY = keyB64(7);
const WRONG_KEY = keyB64(9);

// ── Stateful fake Supabase admin client ────────────────────────
// Evaluates query filters against in-memory rows, so a `.eq` / `.is` / `.gt`
// genuinely decides whether a row matches, and records every operation's
// method + filter arguments for assertions.
type Row = Record<string, unknown>;
type Filter = { kind: "eq" | "is" | "gt"; column: string; value: unknown };
type RecordedOp = {
  table: string;
  method: string;
  filters: Filter[];
  values: unknown;
  rowCount: number;
};

interface Builder {
  select: (...args: unknown[]) => Builder;
  update: (v: Row) => Builder;
  insert: (v: Row | Row[]) => Builder;
  upsert: (v: Row | Row[], opts?: unknown) => Builder;
  delete: () => Builder;
  eq: (column: string, value: unknown) => Builder;
  is: (column: string, value: unknown) => Builder;
  gt: (column: string, value: unknown) => Builder;
  maybeSingle: () => Promise<{ data: Row | null; error: unknown }>;
  single: () => Promise<{ data: Row | null; error: unknown }>;
  then: (
    onF: (value: { data: Row[]; error: unknown }) => unknown,
    onR?: (reason: unknown) => unknown,
  ) => Promise<unknown>;
}

function createFakeAdmin(seed: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = {};
  for (const [name, rows] of Object.entries(seed)) {
    tables[name] = rows.map((row) => ({ ...row }));
  }
  const recorded: RecordedOp[] = [];
  let idSeq = 0;

  const matches = (row: Row, filters: Filter[]): boolean =>
    filters.every((f) => {
      if (f.kind === "eq") return row[f.column] === f.value;
      if (f.kind === "is") {
        return f.value === null
          ? (row[f.column] ?? null) === null
          : row[f.column] === f.value;
      }
      return String(row[f.column]) > String(f.value);
    });

  const from = (table: string): Builder => {
    const filters: Filter[] = [];
    let method: string | null = null;
    let values: Row | Row[] | null = null;
    let executed = false;
    let cached: Row[] = [];

    const execute = (): Promise<Row[]> => {
      if (executed) return Promise.resolve(cached);
      executed = true;
      const rows = (tables[table] ??= []);
      const active = method ?? "select";
      let result: Row[] = [];

      if (active === "insert" || active === "upsert") {
        const incoming = Array.isArray(values) ? values : [values as Row];
        for (const item of incoming) {
          const row: Row = { id: item.id ?? `${table}-${++idSeq}`, ...item };
          rows.push(row);
          result.push(row);
        }
      } else if (active === "update") {
        for (const row of rows) {
          if (matches(row, filters)) {
            Object.assign(row, values as Row);
            result.push(row);
          }
        }
      } else if (active === "delete") {
        const kept: Row[] = [];
        for (const row of rows) {
          if (matches(row, filters)) result.push(row);
          else kept.push(row);
        }
        tables[table] = kept;
      } else {
        result = rows.filter((row) => matches(row, filters));
      }

      recorded.push({
        table,
        method: active,
        filters: filters.map((f) => ({ ...f })),
        values: Array.isArray(values)
          ? [...values]
          : values
          ? { ...values }
          : null,
        rowCount: result.length,
      });
      cached = result;
      return Promise.resolve(cached);
    };

    const builder: Builder = {
      select: () => {
        if (!method) method = "select";
        return builder;
      },
      update: (v) => {
        method = "update";
        values = v;
        return builder;
      },
      insert: (v) => {
        method = "insert";
        values = v;
        return builder;
      },
      upsert: (v) => {
        method = "upsert";
        values = v;
        return builder;
      },
      delete: () => {
        method = "delete";
        return builder;
      },
      eq: (column, value) => {
        filters.push({ kind: "eq", column, value });
        return builder;
      },
      is: (column, value) => {
        filters.push({ kind: "is", column, value });
        return builder;
      },
      gt: (column, value) => {
        filters.push({ kind: "gt", column, value });
        return builder;
      },
      maybeSingle: async () => ({ data: (await execute())[0] ?? null, error: null }),
      single: async () => ({ data: (await execute())[0] ?? null, error: null }),
      then: (onF, onR) =>
        execute().then((rows) => ({ data: rows, error: null })).then(onF, onR),
    };
    return builder;
  };

  return { recorded, from };
}

const lastOp = (admin: { recorded: RecordedOp[] }, table: string, method: string) =>
  [...admin.recorded].reverse().find(
    (op) => op.table === table && op.method === method,
  );
const hasOp = (admin: { recorded: RecordedOp[] }, table: string, method: string) =>
  admin.recorded.some((op) => op.table === table && op.method === method);
const filterOf = (op: RecordedOp, column: string) =>
  op.filters.find((f) => f.column === column);

function stubFetch(routes: Array<[string, () => Response]>) {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.href
      : input.url;
    for (const [match, responder] of routes) {
      if (url.includes(match)) return Promise.resolve(responder());
    }
    return Promise.reject(new Error(`Unexpected fetch: ${url}`));
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

function stubFetchRecording(routes: Array<[string, () => Response]>) {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = ((input: string | URL | Request) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.href
      : input.url;
    calls.push(url);
    for (const [match, responder] of routes) {
      if (url.includes(match)) return Promise.resolve(responder());
    }
    return Promise.reject(new Error(`Unexpected fetch: ${url}`));
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

function captureConsoleErrors() {
  const original = console.error;
  const calls: unknown[][] = [];
  console.error = ((...args: unknown[]) => {
    calls.push(args);
  }) as typeof console.error;
  return {
    calls,
    restore: () => {
      console.error = original;
    },
  };
}

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const recentIso = (offsetMs = 0) =>
  new Date(Date.now() + offsetMs).toISOString();

const GOOGLE_ROUTES: Array<[string, () => Response]> = [
  ["oauth2.googleapis.com/token", () =>
    jsonRes({ access_token: "AT", refresh_token: "RT", expires_in: 3600 })],
  ["googleapis.com/youtube/v3/channels", () =>
    jsonRes({
      items: [{
        id: "ch1",
        snippet: {
          title: "My Channel",
          description: "desc",
          thumbnails: { default: { url: "http://img" } },
        },
        statistics: { subscriberCount: "10", videoCount: "2", viewCount: "5" },
      }],
    })],
];

const PROD_ENV = {
  APP_ORIGINS: "https://app.example.com",
  SUPABASE_URL: "https://proj.supabase.co",
  SUPABASE_ANON_KEY: "anon-key",
  ALLOW_LOCAL_DEV_ORIGINS: undefined,
  OAUTH_TOKEN_ENC_KEY: TEST_KEY,
  OAUTH_TOKEN_ENC_KEY_PREV: undefined,
};

// Handler tests need Google credentials configured so `action=auth` succeeds.
const HANDLER_ENV = {
  ...PROD_ENV,
  GOOGLE_CLIENT_ID: "client-id.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "client-secret",
};

const DENIED = "access_denied";
const CANNED_USER = { id: "u1", aud: "authenticated", role: "authenticated" };

const validState = (m: { buildState: (o: string) => string }) =>
  m.buildState("https://app.example.com");

// A populated admin with a live (unconsumed, unexpired) state row and an
// already-connected YouTube account, exercising the update branch.
const connectedSeed = (state: string): Record<string, Row[]> => ({
  oauth_states: [{
    state,
    user_id: "u1",
    platform: "YouTube",
    consumed_at: null,
    created_at: recentIso(),
  }],
  workspaces: [{ id: "w1", owner_id: "u1" }],
  connected_accounts: [{
    id: "a1",
    workspace_id: "w1",
    platform: "YouTube",
    status: "connected",
  }],
  youtube_channels: [],
});

// Wires the production JWT verifier (exercised through stubbed fetch) to a fake
// admin client, so the real application-level auth path is under test.
const handlerDeps = (m: { getUser: (r: Request) => Promise<unknown> }, admin: unknown) => ({
  getUser: async (req: Request) => {
    const { user } = (await m.getUser(req)) as { user: { id: string } | null };
    return { user: user ? { id: user.id } : null };
  },
  getAdminClient: () => admin,
});

// ── 0. Gateway config: JWT disabled only for authorized functions ─────
// Two functions are allowed to disable the gateway JWT check and enforce
// authentication themselves: youtube-oauth (OAuth redirect flow) and
// youtube-sync (sync_all uses an internal secret from pg_cron/pg_net;
// sync/status verify a user JWT inside the function). No other function may
// disable JWT verification.
const JWT_OPT_OUT_FUNCTIONS = ["youtube-oauth", "youtube-sync"];
Deno.test("config: verify_jwt is disabled only for authorized functions", async () => {
  const cfg = await Deno.readTextFile(
    new URL("../supabase/config.toml", import.meta.url),
  );
  let outsideSections = cfg;
  for (const fn of JWT_OPT_OUT_FUNCTIONS) {
    const re = new RegExp(`\\[functions\\.${fn}\\]([\\s\\S]*?)(?=\\n\\[|$)`);
    const section = cfg.match(re);
    assert(section, `${fn} function config section must exist`);
    assert(
      /verify_jwt\s*=\s*false/.test(section![1]),
      `${fn} must set verify_jwt = false`,
    );
    outsideSections = outsideSections.replace(re, "");
  }
  assert(
    !/verify_jwt\s*=\s*false/.test(outsideSections),
    "JWT verification must not be disabled globally",
  );
});

// ── 1. Origin allowlist (production) ───────────────────────────
Deno.test("origin: production requires explicit APP_ORIGINS listing", async () => {
  const m = await loadModule("prod-allowlist", PROD_ENV);

  assertEquals(
    m.resolveAllowedOrigin("https://app.example.com"),
    "https://app.example.com",
  );
  assertEquals(m.resolveAllowedOrigin("https://evil.example.com"), null);
  assertEquals(m.resolveAllowedOrigin(null), null);
  assertEquals(m.resolveAllowedOrigin("not-a-url"), null);
  assertEquals(m.resolveAllowedOrigin("null"), null);
  assertEquals(
    m.resolveAllowedOrigin("https://app.example.com/some/path?x=1#frag"),
    "https://app.example.com",
  );
});

Deno.test("origin: loopback/localhost rejected by default in production", async () => {
  const m = await loadModule("prod-loopback", PROD_ENV);

  assertEquals(m.resolveAllowedOrigin("http://localhost:3000"), null);
  assertEquals(m.resolveAllowedOrigin("http://127.0.0.1:5173"), null);
  assertEquals(m.resolveAllowedOrigin("http://[::1]:8080"), null);
});

// ── 2. Explicit local-development opt-in ───────────────────────
Deno.test("origin: localhost allowed only with explicit local-dev opt-in", async () => {
  const m = await loadModule("dev-on", {
    APP_ORIGINS: undefined,
    SUPABASE_URL: "http://127.0.0.1:54321",
    ALLOW_LOCAL_DEV_ORIGINS: "true",
  });

  assertEquals(
    m.resolveAllowedOrigin("http://localhost:3000"),
    "http://localhost:3000",
  );
  assertEquals(
    m.resolveAllowedOrigin("http://127.0.0.1:5173"),
    "http://127.0.0.1:5173",
  );
  assertEquals(m.resolveAllowedOrigin("https://evil.example.com"), null);
});

Deno.test("origin: local-dev opt-in is ignored in production runtime", async () => {
  const m = await loadModule("dev-in-prod", {
    APP_ORIGINS: undefined,
    SUPABASE_URL: "https://proj.supabase.co",
    ALLOW_LOCAL_DEV_ORIGINS: "true",
  });

  assertEquals(m.resolveAllowedOrigin("http://localhost:3000"), null);
  assertEquals(m.resolveAllowedOrigin("http://127.0.0.1:5173"), null);
});

// ── 3. State token encoding / tampering ────────────────────────
Deno.test("state: origin round-trips and tampering is rejected", async () => {
  const m = await loadModule("state", PROD_ENV);

  const state = m.buildState("https://app.example.com");
  assertEquals(m.originFromState(state), "https://app.example.com");

  assertEquals(m.originFromState(null), null);
  assertEquals(m.originFromState("garbage-without-separator"), null);
  assertEquals(m.originFromState("!!!.nonce"), null);

  const forged = m.buildState("https://evil.example.com");
  assertEquals(m.resolveAllowedOrigin(m.originFromState(forged)), null);
});

// ── 4. Fake-DB filter validation ───────────────────────────────
Deno.test("fake-db: state guard issues exact state/user/consumed_at/expiry filters", async () => {
  const m = await loadModule("filters", PROD_ENV);
  const state = validState(m);
  const admin = createFakeAdmin(connectedSeed(state));
  const restore = stubFetch(GOOGLE_ROUTES);
  try {
    await m.handleOAuthCallback(admin as never, {
      code: "auth-code",
      state,
      error: null,
    });
  } finally {
    restore();
  }

  const select = lastOp(admin, "oauth_states", "select")!;
  assertEquals(select.values, null);
  assertEquals(select.filters.length, 1);
  assertEquals(select.filters[0], { kind: "eq", column: "state", value: state });

  const update = lastOp(admin, "oauth_states", "update")!;
  assertEquals(filterOf(update, "state"), {
    kind: "eq",
    column: "state",
    value: state,
  });
  assertEquals(filterOf(update, "user_id"), {
    kind: "eq",
    column: "user_id",
    value: "u1",
  });
  assertEquals(filterOf(update, "consumed_at"), {
    kind: "is",
    column: "consumed_at",
    value: null,
  });
  const expiry = filterOf(update, "created_at")!;
  assertEquals(expiry.kind, "gt");
  const tenMinutesAgo = Date.now() - 10 * 60 * 1000;
  assert(
    Math.abs(Date.parse(expiry.value as string) - tenMinutesAgo) < 5_000,
    "created_at filter must cut off ~10 minutes in the past",
  );
  assertEquals(update.rowCount, 1);
});

Deno.test("fake-db: distinct seed data drives distinct matched-row counts", async () => {
  const m = await loadModule("filters-distinct", PROD_ENV);
  const state = validState(m);

  // Expired: correct user, unconsumed, but created > 10 min ago.
  const expiredAdmin = createFakeAdmin({
    ...connectedSeed(state),
    oauth_states: [{
      state,
      user_id: "u1",
      consumed_at: null,
      created_at: recentIso(-11 * 60 * 1000),
    }],
  });
  const restore = stubFetch(GOOGLE_ROUTES);
  try {
    await m.handleOAuthCallback(expiredAdmin as never, {
      code: "auth-code",
      state,
      error: null,
    });
  } finally {
    restore();
  }
  assertEquals(lastOp(expiredAdmin, "oauth_states", "update")!.rowCount, 0);

  // Replayed: within the window but already consumed.
  const replayedAdmin = createFakeAdmin({
    ...connectedSeed(state),
    oauth_states: [{
      state,
      user_id: "u1",
      consumed_at: recentIso(-1000),
      created_at: recentIso(),
    }],
  });
  await m.handleOAuthCallback(replayedAdmin as never, {
    code: "auth-code",
    state,
    error: null,
  });
  assertEquals(lastOp(replayedAdmin, "oauth_states", "update")!.rowCount, 0);
});

// ── 5. Callback behaviour ──────────────────────────────────────
Deno.test("callback: valid code completes and redirects to success", async () => {
  const m = await loadModule("cb-valid", PROD_ENV);
  const state = validState(m);
  const admin = createFakeAdmin(connectedSeed(state));
  const restore = stubFetch(GOOGLE_ROUTES);
  try {
    const res = await m.handleOAuthCallback(admin as never, {
      code: "auth-code",
      state,
      error: null,
    });
    assertEquals(res.status, 302);
    const location = res.headers.get("location") ?? "";
    assert(location.endsWith("/accounts?oauth_success=youtube"), location);
    assert(hasOp(admin, "oauth_states", "update"), "state must be consumed");
    assert(hasOp(admin, "connected_accounts", "update"), "tokens persisted");
  } finally {
    restore();
  }
});

Deno.test("state: single-use — a successful callback consumes the state", async () => {
  const m = await loadModule("single-use", PROD_ENV);
  const state = validState(m);
  const admin = createFakeAdmin(connectedSeed(state));
  const restore = stubFetch(GOOGLE_ROUTES);
  try {
    const first = await m.handleOAuthCallback(admin as never, {
      code: "auth-code",
      state,
      error: null,
    });
    assertEquals(first.status, 302);
    assert(
      (first.headers.get("location") ?? "").endsWith(
        "/accounts?oauth_success=youtube",
      ),
    );

    const second = await m.handleOAuthCallback(admin as never, {
      code: "auth-code",
      state,
      error: null,
    });
    assertEquals(second.status, 302);
    assert(
      (second.headers.get("location") ?? "").endsWith(
        "/accounts?oauth_error=expired_state",
      ),
      "replayed state must be rejected",
    );
  } finally {
    restore();
  }
});

Deno.test("callback: access-denied validates + consumes state before redirect", async () => {
  const m = await loadModule("cb-denied-valid", PROD_ENV);
  const state = validState(m);
  const admin = createFakeAdmin(connectedSeed(state));
  const res = await m.handleOAuthCallback(admin as never, {
    code: null,
    state,
    error: DENIED,
  });
  assertEquals(res.status, 302);
  assert(
    (res.headers.get("location") ?? "").endsWith("/accounts?oauth_error=denied"),
  );
  assert(
    hasOp(admin, "oauth_states", "update"),
    "access-denied must consume the single-use state",
  );
});

Deno.test("callback: access-denied with missing state does NOT redirect", async () => {
  const m = await loadModule("cb-denied-nostate", PROD_ENV);
  const admin = createFakeAdmin({});
  const res = await m.handleOAuthCallback(admin as never, {
    code: null,
    state: null,
    error: DENIED,
  });
  assertEquals(res.status, 400);
  assertEquals(res.headers.get("location"), null);
  assertEquals(admin.recorded.length, 0);
});

Deno.test("callback: access-denied with untrusted origin does NOT redirect", async () => {
  const m = await loadModule("cb-denied-evil", PROD_ENV);
  const admin = createFakeAdmin({});
  const forged = m.buildState("https://evil.example.com");
  const res = await m.handleOAuthCallback(admin as never, {
    code: null,
    state: forged,
    error: DENIED,
  });
  assertEquals(res.status, 400);
  assertEquals(res.headers.get("location"), null);
});

Deno.test("callback: missing state and code does NOT redirect", async () => {
  const m = await loadModule("cb-missing", PROD_ENV);
  const admin = createFakeAdmin({});
  const res = await m.handleOAuthCallback(admin as never, {
    code: null,
    state: null,
    error: null,
  });
  assertEquals(res.status, 400);
  assertEquals(res.headers.get("location"), null);
});

Deno.test("callback: unknown/invalid state redirects with invalid_state", async () => {
  const m = await loadModule("cb-invalid", PROD_ENV);
  const admin = createFakeAdmin({ oauth_states: [] });
  const res = await m.handleOAuthCallback(admin as never, {
    code: "auth-code",
    state: validState(m),
    error: null,
  });
  assertEquals(res.status, 302);
  assert(
    (res.headers.get("location") ?? "").endsWith(
      "/accounts?oauth_error=invalid_state",
    ),
  );
  assert(
    !hasOp(admin, "oauth_states", "update"),
    "unknown state must not be consumed",
  );
});

Deno.test("callback: expired state redirects with expired_state", async () => {
  const m = await loadModule("cb-expired", PROD_ENV);
  const state = validState(m);
  const admin = createFakeAdmin({
    oauth_states: [{
      state,
      user_id: "u1",
      consumed_at: null,
      created_at: recentIso(-11 * 60 * 1000),
    }],
  });
  const res = await m.handleOAuthCallback(admin as never, {
    code: "auth-code",
    state,
    error: null,
  });
  assertEquals(res.status, 302);
  assert(
    (res.headers.get("location") ?? "").endsWith(
      "/accounts?oauth_error=expired_state",
    ),
  );
  assertEquals(lastOp(admin, "oauth_states", "update")!.rowCount, 0);
  assertEquals(admin.recorded.length > 0, true);
});

Deno.test("callback: replayed state redirects with expired_state", async () => {
  const m = await loadModule("cb-replayed", PROD_ENV);
  const state = validState(m);
  const admin = createFakeAdmin({
    oauth_states: [{
      state,
      user_id: "u1",
      consumed_at: recentIso(-1000),
      created_at: recentIso(),
    }],
  });
  const res = await m.handleOAuthCallback(admin as never, {
    code: "auth-code",
    state,
    error: null,
  });
  assertEquals(res.status, 302);
  assert(
    (res.headers.get("location") ?? "").endsWith(
      "/accounts?oauth_error=expired_state",
    ),
  );
  assertEquals(lastOp(admin, "oauth_states", "update")!.rowCount, 0);
});

Deno.test("callback: valid state with no code or error -> invalid_callback", async () => {
  const m = await loadModule("cb-nocode", PROD_ENV);
  const state = validState(m);
  const admin = createFakeAdmin(connectedSeed(state));
  const res = await m.handleOAuthCallback(admin as never, {
    code: null,
    state,
    error: null,
  });
  assertEquals(res.status, 302);
  assert(
    (res.headers.get("location") ?? "").endsWith(
      "/accounts?oauth_error=invalid_callback",
    ),
  );
});

// ── 6. HTTP authentication (request handler) ───────────────────
Deno.test("http auth: valid JWT can initiate OAuth", async () => {
  const m = await loadModule("http-auth-ok", HANDLER_ENV);
  const admin = createFakeAdmin();
  const restore = stubFetch([["/auth/v1/user", () => jsonRes(CANNED_USER)]]);
  try {
    const req = new Request(
      "https://proj.supabase.co/functions/v1/youtube-oauth?action=auth&origin=https://app.example.com",
      { headers: { Authorization: "Bearer valid-token" } },
    );
    const res = await m.handleRequest(req, handlerDeps(m, admin));
    assertEquals(res.status, 200);
    const body = await res.json();
    assert(
      String(body.authUrl).startsWith(
        "https://accounts.google.com/o/oauth2/v2/auth?",
      ),
      "must return a Google authorization URL",
    );
    assert(hasOp(admin, "oauth_states", "insert"), "state must be persisted");
  } finally {
    restore();
  }
});

Deno.test("http auth: missing JWT cannot initiate OAuth", async () => {
  const m = await loadModule("http-auth-missing", HANDLER_ENV);
  const admin = createFakeAdmin();
  const restore = stubFetch([]);
  try {
    const req = new Request(
      "https://proj.supabase.co/functions/v1/youtube-oauth?action=auth&origin=https://app.example.com",
    );
    const res = await m.handleRequest(req, handlerDeps(m, admin));
    assertEquals(res.status, 401);
    assertEquals(admin.recorded.length, 0);
  } finally {
    restore();
  }
});

Deno.test("http auth: invalid JWT cannot initiate OAuth", async () => {
  const m = await loadModule("http-auth-invalid", HANDLER_ENV);
  const admin = createFakeAdmin();
  const restore = stubFetch([
    ["/auth/v1/user", () => jsonRes({ message: "invalid token" }, 401)],
  ]);
  try {
    const req = new Request(
      "https://proj.supabase.co/functions/v1/youtube-oauth?action=auth&origin=https://app.example.com",
      { headers: { Authorization: "Bearer bad-token" } },
    );
    const res = await m.handleRequest(req, handlerDeps(m, admin));
    assertEquals(res.status, 401);
    assertEquals(admin.recorded.length, 0);
  } finally {
    restore();
  }
});

Deno.test("http auth: valid JWT can disconnect an account", async () => {
  const m = await loadModule("http-disconnect-ok", HANDLER_ENV);
  const admin = createFakeAdmin({
    workspaces: [{ id: "w1", owner_id: "u1" }],
    connected_accounts: [{
      id: "a1",
      workspace_id: "w1",
      platform: "YouTube",
      status: "connected",
      encrypted_access_token: "AT",
      encrypted_refresh_token: "RT",
    }],
    youtube_channels: [{ id: "ch1", connected_account_id: "a1" }],
  });
  const restore = stubFetch([
    ["/auth/v1/user", () => jsonRes(CANNED_USER)],
    ["oauth2.googleapis.com/revoke", () => new Response(null, { status: 200 })],
  ]);
  try {
    const req = new Request(
      "https://proj.supabase.co/functions/v1/youtube-oauth?action=disconnect",
      {
        method: "POST",
        headers: { Authorization: "Bearer valid-token" },
      },
    );
    const res = await m.handleRequest(req, handlerDeps(m, admin));
    assertEquals(res.status, 200);
    assertEquals((await res.json()).success, true);

    const update = lastOp(admin, "connected_accounts", "update")!;
    assertEquals((update.values as Row).status, "not_connected");
    assertEquals((update.values as Row).encrypted_access_token, null);
    assert(hasOp(admin, "youtube_channels", "delete"), "cached data removed");
  } finally {
    restore();
  }
});

Deno.test("http auth: missing JWT cannot disconnect an account", async () => {
  const m = await loadModule("http-disconnect-none", HANDLER_ENV);
  const admin = createFakeAdmin({
    workspaces: [{ id: "w1", owner_id: "u1" }],
    connected_accounts: [{
      id: "a1",
      workspace_id: "w1",
      platform: "YouTube",
      status: "connected",
    }],
  });
  const restore = stubFetch([]);
  try {
    const req = new Request(
      "https://proj.supabase.co/functions/v1/youtube-oauth?action=disconnect",
      { method: "POST" },
    );
    const res = await m.handleRequest(req, handlerDeps(m, admin));
    assertEquals(res.status, 401);
    assertEquals(admin.recorded.length, 0);
  } finally {
    restore();
  }
});

Deno.test("http auth: invalid JWT cannot disconnect an account", async () => {
  const m = await loadModule("http-disconnect-bad", HANDLER_ENV);
  const admin = createFakeAdmin({
    workspaces: [{ id: "w1", owner_id: "u1" }],
    connected_accounts: [{
      id: "a1",
      workspace_id: "w1",
      platform: "YouTube",
      status: "connected",
    }],
  });
  const restore = stubFetch([
    ["/auth/v1/user", () => jsonRes({ message: "invalid token" }, 401)],
  ]);
  try {
    const req = new Request(
      "https://proj.supabase.co/functions/v1/youtube-oauth?action=disconnect",
      {
        method: "POST",
        headers: { Authorization: "Bearer bad-token" },
      },
    );
    const res = await m.handleRequest(req, handlerDeps(m, admin));
    assertEquals(res.status, 401);
    assertEquals(admin.recorded.length, 0);
  } finally {
    restore();
  }
});

Deno.test("http auth: callback works without Authorization header WITH valid state", async () => {
  const m = await loadModule("http-callback-ok", HANDLER_ENV);
  const state = validState(m);
  const admin = createFakeAdmin(connectedSeed(state));
  const restore = stubFetch(GOOGLE_ROUTES);
  const deps = {
    getUser: () => {
      throw new Error("callback must not require an Authorization header");
    },
    getAdminClient: () => admin,
  };
  try {
    const req = new Request(
      `https://proj.supabase.co/functions/v1/youtube-oauth?action=callback&code=auth-code&state=${
        encodeURIComponent(state)
      }`,
    );
    const res = await m.handleRequest(req, deps);
    assertEquals(res.status, 302);
    assert(
      (res.headers.get("location") ?? "").endsWith(
        "/accounts?oauth_success=youtube",
      ),
    );
  } finally {
    restore();
  }
});

Deno.test("http auth: callback without Authorization header AND invalid state is rejected", async () => {
  const m = await loadModule("http-callback-nostate", HANDLER_ENV);
  const admin = createFakeAdmin({});
  const restore = stubFetch(GOOGLE_ROUTES);
  const deps = {
    getUser: () => {
      throw new Error("callback must not require an Authorization header");
    },
    getAdminClient: () => admin,
  };
  try {
    const req = new Request(
      "https://proj.supabase.co/functions/v1/youtube-oauth?action=callback&code=auth-code",
    );
    const res = await m.handleRequest(req, deps);
    assertEquals(res.status, 400);
    assertEquals(res.headers.get("location"), null);
    assertEquals(admin.recorded.length, 0);
  } finally {
    restore();
  }
});

Deno.test("http: unknown actions are rejected with 400", async () => {
  const m = await loadModule("http-unknown", HANDLER_ENV);
  const admin = createFakeAdmin();
  const restore = stubFetch([]);
  try {
    const req = new Request(
      "https://proj.supabase.co/functions/v1/youtube-oauth?action=drop_tables",
      { headers: { Authorization: "Bearer valid-token" } },
    );
    const res = await m.handleRequest(req, handlerDeps(m, admin));
    assertEquals(res.status, 400);
    assertEquals((await res.json()).error, "Unknown action.");
    assertEquals(admin.recorded.length, 0);
  } finally {
    restore();
  }
});

// ── 7. Token encryption (unit) ─────────────────────────────────
const CRYPTO_ONLY = { OAUTH_TOKEN_ENC_KEY: TEST_KEY, OAUTH_TOKEN_ENC_KEY_PREV: undefined };

Deno.test("crypto: AES-256-GCM round trip with versioned envelope", async () => {
  const c = await loadCrypto("rt", CRYPTO_ONLY);
  const token = "ya29.a0AfH6-test-token-value";
  const ct = await c.encryptToken(token);
  assert(ct.startsWith("v1."), "ciphertext must be versioned");
  assert(ct !== token, "ciphertext must differ from plaintext");
  assertEquals(await c.decryptToken(ct), token);
});

Deno.test("crypto: tampered ciphertext is rejected (tag verification)", async () => {
  const c = await loadCrypto("tamper", CRYPTO_ONLY);
  const ct = await c.encryptToken("secret-token");
  const parts = ct.split(".");
  parts[2] = "A".repeat(parts[2].length); // corrupt the ciphertext/tag bytes
  await assertRejects(() => c.decryptToken(parts.join(".")));
});

Deno.test("crypto: wrong key is rejected", async () => {
  const c = await loadCrypto("wrongkey", CRYPTO_ONLY);
  const ct = await c.encryptToken("secret-token");
  Deno.env.set("OAUTH_TOKEN_ENC_KEY", WRONG_KEY);
  Deno.env.delete("OAUTH_TOKEN_ENC_KEY_PREV");
  await assertRejects(() => c.decryptToken(ct));
});

Deno.test("crypto: nonces are unique across encryptions", async () => {
  const c = await loadCrypto("nonce", CRYPTO_ONLY);
  const a = await c.encryptToken("same-value");
  const b = await c.encryptToken("same-value");
  assert(a !== b, "identical plaintext must produce different ciphertext");
  assert(a.split(".")[1] !== b.split(".")[1], "96-bit IVs must differ");
});

Deno.test("crypto: version handling and legacy plaintext passthrough", async () => {
  const c = await loadCrypto("version", CRYPTO_ONLY);
  // Unknown future version must not be treated as plaintext.
  await assertRejects(() => c.decryptToken("v2.AAAA.BBBB"));
  // Legacy plaintext (no envelope) is returned unchanged.
  assertEquals(await c.decryptToken("legacy-plaintext"), "legacy-plaintext");
  assert(!c.isEncryptedToken("legacy-plaintext"));
  // Strict validation: a real envelope is recognised, a malformed one is not.
  assert(c.isEncryptedToken(await c.encryptToken("token")));
  assert(!c.isEncryptedToken("v1.x.y"));
  assert(!c.isEncryptedToken("v2.AAAA.BBBB"));
});

Deno.test("crypto: missing/invalid key fails closed (no plaintext fallback)", async () => {
  const c = await loadCrypto("nokey", {
    OAUTH_TOKEN_ENC_KEY: undefined,
    OAUTH_TOKEN_ENC_KEY_PREV: undefined,
  });
  await assertRejects(() => c.encryptToken("secret-token"));

  const bad = await loadCrypto("badkey", {
    OAUTH_TOKEN_ENC_KEY: btoa("too-short"),
    OAUTH_TOKEN_ENC_KEY_PREV: undefined,
  });
  await assertRejects(() => bad.encryptToken("secret-token"));
});

// ── 8. Token encryption (integration) ──────────────────────────
Deno.test("callback: Google tokens are encrypted before persistence", async () => {
  const m = await loadModule("cb-encrypt", PROD_ENV);
  const c = await loadCrypto("cb-encrypt", CRYPTO_ONLY);
  const state = validState(m);
  const admin = createFakeAdmin(connectedSeed(state));
  const restore = stubFetch(GOOGLE_ROUTES);
  try {
    await m.handleOAuthCallback(admin as never, {
      code: "auth-code",
      state,
      error: null,
    });
  } finally {
    restore();
  }

  const values = lastOp(admin, "connected_accounts", "update")!.values as Row;
  const storedAccess = values.encrypted_access_token as string;
  const storedRefresh = values.encrypted_refresh_token as string;
  assert(storedAccess.startsWith("v1."), "access token must be ciphertext");
  assert(storedRefresh.startsWith("v1."), "refresh token must be ciphertext");
  assert(storedAccess !== "AT", "raw access token must not be stored");
  // Round-trips back to the original Google values.
  assertEquals(await c.decryptToken(storedAccess), "AT");
  assertEquals(await c.decryptToken(storedRefresh), "RT");
});

Deno.test("disconnect: tokens are decrypted before Google revocation", async () => {
  const m = await loadModule("disc-decrypt", HANDLER_ENV);
  const c = await loadCrypto("disc-decrypt", CRYPTO_ONLY);
  const encAccess = await c.encryptToken("ACCESS-SECRET");
  const encRefresh = await c.encryptToken("REFRESH-SECRET");
  const admin = createFakeAdmin({
    workspaces: [{ id: "w1", owner_id: "u1" }],
    connected_accounts: [{
      id: "a1",
      workspace_id: "w1",
      platform: "YouTube",
      status: "connected",
      encrypted_access_token: encAccess,
      encrypted_refresh_token: encRefresh,
    }],
    youtube_channels: [],
  });
  const spy = stubFetchRecording([
    ["/auth/v1/user", () => jsonRes(CANNED_USER)],
    ["oauth2.googleapis.com/revoke", () => new Response(null, { status: 200 })],
  ]);
  try {
    const req = new Request(
      "https://proj.supabase.co/functions/v1/youtube-oauth?action=disconnect",
      { method: "POST", headers: { Authorization: "Bearer valid-token" } },
    );
    const res = await m.handleRequest(req, handlerDeps(m, admin));
    assertEquals(res.status, 200);
  } finally {
    spy.restore();
  }
  const revokeCalls = spy.calls.filter((u) => u.includes("/revoke"));
  assertEquals(revokeCalls.length, 2, "access + refresh tokens revoked");
  assert(revokeCalls.some((u) => u.includes("ACCESS-SECRET")));
  assert(revokeCalls.some((u) => u.includes("REFRESH-SECRET")));
  assert(
    !revokeCalls.some((u) => u.includes("v1.")),
    "ciphertext must never be sent to Google",
  );
});

Deno.test("fail-closed: callback does not persist when the encryption key is missing", async () => {
  const m = await loadModule("fail-closed", {
    ...PROD_ENV,
    OAUTH_TOKEN_ENC_KEY: undefined,
  });
  const state = validState(m);
  const admin = createFakeAdmin(connectedSeed(state));
  const restore = stubFetch(GOOGLE_ROUTES);
  try {
    await assertRejects(() =>
      m.handleOAuthCallback(admin as never, {
        code: "auth-code",
        state,
        error: null,
      })
    );
  } finally {
    restore();
  }
  assert(
    !hasOp(admin, "connected_accounts", "update"),
    "no token write may occur without a valid key",
  );
});

Deno.test("leak: tokens never appear in responses or logs", async () => {
  const m = await loadModule("leak", HANDLER_ENV);
  const admin = createFakeAdmin({
    workspaces: [{ id: "w1", owner_id: "u1" }],
    connected_accounts: [{
      id: "a1",
      workspace_id: "w1",
      platform: "YouTube",
      status: "connected",
      encrypted_access_token: "AT-CANARY",
      encrypted_refresh_token: "RT-CANARY",
    }],
    youtube_channels: [],
  });
  const errors = captureConsoleErrors();
  const restore = stubFetch([
    ["/auth/v1/user", () => jsonRes(CANNED_USER)],
    ["oauth2.googleapis.com/revoke", () => new Response(null, { status: 200 })],
  ]);
  let body = "";
  try {
    const req = new Request(
      "https://proj.supabase.co/functions/v1/youtube-oauth?action=disconnect",
      { method: "POST", headers: { Authorization: "Bearer valid-token" } },
    );
    const res = await m.handleRequest(req, handlerDeps(m, admin));
    body = await res.text();
  } finally {
    restore();
    errors.restore();
  }
  assert(!body.includes("CANARY"), "response must not contain tokens");
  assert(
    !JSON.stringify(errors.calls).includes("CANARY"),
    "logs must not contain tokens",
  );
});

// ── 9. CORS / OPTIONS handling ─────────────────────────────────
Deno.test("cors: OPTIONS reflects an allowed origin and drops the wildcard", async () => {
  const m = await loadModule("cors-opt", HANDLER_ENV);
  const admin = createFakeAdmin();
  const res = await m.handleRequest(
    new Request("https://proj.supabase.co/functions/v1/youtube-oauth", {
      method: "OPTIONS",
      headers: { Origin: "https://app.example.com" },
    }),
    handlerDeps(m, admin),
  );
  assertEquals(res.status, 200);
  assertEquals(
    res.headers.get("access-control-allow-origin"),
    "https://app.example.com",
  );
  assert((res.headers.get("vary") ?? "").includes("Origin"));
  assert(
    (res.headers.get("access-control-allow-headers") ?? "").includes(
      "Authorization",
    ),
  );
});

Deno.test("cors: unapproved browser origin is rejected", async () => {
  const m = await loadModule("cors-block", HANDLER_ENV);
  const admin = createFakeAdmin();
  const res = await m.handleRequest(
    new Request(
      "https://proj.supabase.co/functions/v1/youtube-oauth?action=auth&origin=https://app.example.com",
      {
        headers: {
          Origin: "https://evil.example.com",
          Authorization: "Bearer valid-token",
        },
      },
    ),
    handlerDeps(m, admin),
  );
  assertEquals(res.status, 403);
  assertEquals(res.headers.get("access-control-allow-origin"), null);
  assertEquals(admin.recorded.length, 0);
});

Deno.test("cors: JSON responses omit the wildcard and reflect allowed origins", async () => {
  const m = await loadModule("cors-json", HANDLER_ENV);
  const admin = createFakeAdmin();
  const res = await m.handleRequest(
    new Request(
      "https://proj.supabase.co/functions/v1/youtube-oauth?action=nope",
      { headers: { Origin: "https://app.example.com" } },
    ),
    handlerDeps(m, admin),
  );
  assertEquals(
    res.headers.get("access-control-allow-origin"),
    "https://app.example.com",
  );
  assert((res.headers.get("content-type") ?? "").includes("application/json"));
});
