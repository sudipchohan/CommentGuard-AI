// Behavioural tests for the youtube-oauth Edge Function security corrections.
// Run with: deno test --allow-all tests/youtube-oauth.test.ts
import { assertEquals, assert } from "jsr:@std/assert@1";

const MODULE_URL = new URL(
  "../supabase/functions/youtube-oauth/index.ts",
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

// ── Fake Supabase admin client ─────────────────────────────────
type OpResult = { data: unknown; error: unknown };
type TableOps = Partial<Record<"select" | "update" | "insert" | "upsert" | "delete", OpResult>>;

function createFakeAdmin(config: Record<string, TableOps>) {
  const log: string[] = [];
  const admin = {
    log,
    from(table: string) {
      const ops = config[table] ?? {};
      let locked = false;
      let current: OpResult = { data: null, error: null };
      const q: Record<string, unknown> = {};
      const op = (name: keyof TableOps) => {
        if (!locked) {
          locked = true;
          log.push(`${table}.${name}`);
          current = ops[name] ?? { data: null, error: null };
        }
        return q;
      };
      q.select = () => op("select");
      q.update = () => op("update");
      q.insert = () => op("insert");
      q.upsert = () => op("upsert");
      q.delete = () => op("delete");
      q.eq = () => q;
      q.is = () => q;
      q.gt = () => q;
      q.maybeSingle = async () => current;
      q.single = async () => current;
      q.then = (
        onF: (value: OpResult) => unknown,
        onR?: (reason: unknown) => unknown,
      ) => Promise.resolve(current).then(onF, onR);
      return q;
    },
  };
  return admin;
}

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

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const PROD_ENV = {
  APP_ORIGINS: "https://app.example.com",
  SUPABASE_URL: "https://proj.supabase.co",
  ALLOW_LOCAL_DEV_ORIGINS: undefined,
};

const DENIED = "access_denied";

// ── 0. Gateway config: JWT disabled only for this function ─────
Deno.test("config: verify_jwt is disabled only for youtube-oauth", async () => {
  const cfg = await Deno.readTextFile(
    new URL("../supabase/config.toml", import.meta.url),
  );
  const section = cfg.match(/\[functions\.youtube-oauth\]([\s\S]*?)(?:\n\[|$)/);
  assert(section, "youtube-oauth function config section must exist");
  assert(
    /verify_jwt\s*=\s*false/.test(section![1]),
    "youtube-oauth must set verify_jwt = false",
  );
  // The rest of the file must not globally disable JWT verification.
  const outsideSection = cfg.replace(/\[functions\.youtube-oauth\]([\s\S]*?)(?:\n\[|$)/, "");
  assert(
    !/verify_jwt\s*=\s*false/.test(outsideSection),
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
  // Unapproved production origin
  assertEquals(m.resolveAllowedOrigin("https://evil.example.com"), null);
  // Missing / malformed / null sentinel
  assertEquals(m.resolveAllowedOrigin(null), null);
  assertEquals(m.resolveAllowedOrigin("not-a-url"), null);
  assertEquals(m.resolveAllowedOrigin("null"), null);
  // Normalisation to bare origin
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
  // Non-loopback unlisted origins are still rejected even in local mode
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

  // A state crafted for an unapproved origin must not resolve
  const forged = m.buildState("https://evil.example.com");
  assertEquals(m.resolveAllowedOrigin(m.originFromState(forged)), null);
});

// ── 4. Callback behaviour ──────────────────────────────────────
const validState = (m: { buildState: (o: string) => string }) =>
  m.buildState("https://app.example.com");

Deno.test("callback: valid code completes and redirects to success", async () => {
  const m = await loadModule("cb-valid", PROD_ENV);
  const admin = createFakeAdmin({
    oauth_states: {
      select: { data: { user_id: "u1" }, error: null },
      update: { data: { id: "s1" }, error: null },
    },
    workspaces: { select: { data: { id: "w1" }, error: null } },
    connected_accounts: {
      select: { data: { id: "a1" }, error: null },
      update: { data: null, error: null },
    },
    youtube_channels: { upsert: { data: null, error: null } },
  });
  const restore = stubFetch([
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
  ]);
  try {
    const res = await m.handleOAuthCallback(admin as never, {
      code: "auth-code",
      state: validState(m),
      error: null,
    });
    assertEquals(res.status, 302);
    const location = res.headers.get("location") ?? "";
    assert(location.endsWith("/accounts?oauth_success=youtube"), location);
    assert(admin.log.includes("oauth_states.update"), "state must be consumed");
    assert(
      admin.log.includes("connected_accounts.update"),
      "tokens must be persisted",
    );
  } finally {
    restore();
  }
});

Deno.test("callback: access-denied validates + consumes state before redirect", async () => {
  const m = await loadModule("cb-denied-valid", PROD_ENV);
  const admin = createFakeAdmin({
    oauth_states: {
      select: { data: { user_id: "u1" }, error: null },
      update: { data: { id: "s1" }, error: null },
    },
  });
  const res = await m.handleOAuthCallback(admin as never, {
    code: null,
    state: validState(m),
    error: DENIED,
  });
  assertEquals(res.status, 302);
  const location = res.headers.get("location") ?? "";
  assert(location.endsWith("/accounts?oauth_error=denied"), location);
  assert(
    admin.log.includes("oauth_states.update"),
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
  assertEquals(admin.log.length, 0);
});

Deno.test("callback: access-denied with untrusted origin does NOT redirect", async () => {
  const m = await loadModule("cb-denied-evil", PROD_ENV);
  const admin = createFakeAdmin({
    oauth_states: { select: { data: { user_id: "u1" }, error: null } },
  });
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
  const admin = createFakeAdmin({
    oauth_states: { select: { data: null, error: null } },
  });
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
    !admin.log.includes("oauth_states.update"),
    "unknown state must not be consumed",
  );
});

Deno.test("callback: expired state redirects with expired_state", async () => {
  const m = await loadModule("cb-expired", PROD_ENV);
  const admin = createFakeAdmin({
    oauth_states: {
      select: { data: { user_id: "u1" }, error: null },
      update: { data: null, error: null },
    },
  });
  const res = await m.handleOAuthCallback(admin as never, {
    code: "auth-code",
    state: validState(m),
    error: null,
  });
  assertEquals(res.status, 302);
  assert(
    (res.headers.get("location") ?? "").endsWith(
      "/accounts?oauth_error=expired_state",
    ),
  );
});

Deno.test("callback: replayed state redirects with expired_state", async () => {
  const m = await loadModule("cb-replayed", PROD_ENV);
  // consumeState returns no row because consumed_at is already set
  const admin = createFakeAdmin({
    oauth_states: {
      select: { data: { user_id: "u1" }, error: null },
      update: { data: null, error: null },
    },
  });
  const res = await m.handleOAuthCallback(admin as never, {
    code: "auth-code",
    state: validState(m),
    error: null,
  });
  assertEquals(res.status, 302);
  assert(
    (res.headers.get("location") ?? "").endsWith(
      "/accounts?oauth_error=expired_state",
    ),
  );
});

Deno.test("callback: valid state with no code or error -> invalid_callback", async () => {
  const m = await loadModule("cb-nocode", PROD_ENV);
  const admin = createFakeAdmin({
    oauth_states: {
      select: { data: { user_id: "u1" }, error: null },
      update: { data: { id: "s1" }, error: null },
    },
  });
  const res = await m.handleOAuthCallback(admin as never, {
    code: null,
    state: validState(m),
    error: null,
  });
  assertEquals(res.status, 302);
  assert(
    (res.headers.get("location") ?? "").endsWith(
      "/accounts?oauth_error=invalid_callback",
    ),
  );
});
