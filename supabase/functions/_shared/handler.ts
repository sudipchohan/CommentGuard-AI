// HTTP layer for the `youtube-sync` Edge Function.
//
// Two callers are supported:
//   1. The pg_cron/pg_net scheduler  → `apikey: <Supabase secret API key>` plus
//      `x-ingest-secret: <INGEST_INTERNAL_SECRET>` (both read from Vault by the
//      DB, never exposed to clients). Allowed to run the full sweep (`sync_all`).
//   2. A signed-in user              → Supabase JWT. Allowed to sync ONLY their
//      own workspace's account, and to read their own status/quota.
//
// The gateway JWT check is disabled (see supabase/config.toml) so both caller
// types can reach the function; authentication is enforced here.
import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import { createServiceClient, createSupabaseStore, type AdminClient } from "./db.ts";
import { resolveAccessToken } from "./google.ts";
import { syncAccount, syncAll, type IngestDeps } from "./ingest.ts";
import { youtubeAdapter } from "./youtube.ts";
import { encryptToken } from "./token-crypto.ts";
import {
  ADVERTISED_BETA_LIMITS,
  loadBatchConfig,
  loadExpectedApiKeys,
  loadInternalSecret,
  loadQuotaConfig,
} from "./config.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const ALLOWED_METHODS = "GET, POST, OPTIONS";
const ALLOWED_HEADERS = "Content-Type, Authorization, X-Client-Info, Apikey, X-Ingest-Secret";

const ALLOWED_ORIGINS: string[] = (Deno.env.get("APP_ORIGINS") ?? "")
  .split(",")
  .map((value) => value.trim())
  .filter((value) => value.length > 0);

const LOCAL_DEV_ORIGINS_ENABLED =
  (Deno.env.get("ALLOW_LOCAL_DEV_ORIGINS") ?? "").trim().toLowerCase() === "true";

function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}

function isProductionRuntime(): boolean {
  try {
    return !isLoopbackHost(new URL(SUPABASE_URL).hostname);
  } catch {
    return true;
  }
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const { protocol, hostname } = new URL(origin);
    return protocol === "http:" && isLoopbackHost(hostname);
  } catch {
    return false;
  }
}

export function resolveAllowedOrigin(raw: string | null): string | null {
  if (!raw) return null;
  let origin: string;
  try {
    origin = new URL(raw).origin;
  } catch {
    return null;
  }
  if (origin === "null") return null;
  if (ALLOWED_ORIGINS.includes(origin)) return origin;
  if (LOCAL_DEV_ORIGINS_ENABLED && !isProductionRuntime() && isLoopbackOrigin(origin)) {
    return origin;
  }
  return null;
}

function corsHeadersFor(allowedOrigin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": ALLOWED_METHODS,
    "Access-Control-Allow-Headers": ALLOWED_HEADERS,
    Vary: "Origin",
  };
  if (allowedOrigin) headers["Access-Control-Allow-Origin"] = allowedOrigin;
  return headers;
}

function json(body: unknown, status = 200, cors: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

// Constant-time string comparison so the internal secret cannot be guessed byte
// by byte via response timing.
function safeEqual(a: string, b: string): boolean {
  if (a.length === 0 || b.length === 0) return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function bearerToken(req: Request): string | null {
  const header = req.headers.get("Authorization");
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export type AuthResult =
  | { kind: "internal" }
  | { kind: "user"; userId: string }
  | { kind: "anonymous" };

export interface HandlerDependencies {
  getUser: (req: Request) => Promise<{ userId: string | null }>;
  getAdminClient: () => AdminClient;
  createIngestDeps: (admin: AdminClient) => IngestDeps;
  internalSecret: () => string;
  // Server-side Supabase secret API keys the scheduled request's `apikey`
  // header is validated against (never the internal secret).
  expectedApiKeys: () => string[];
}

function defaultIngestDeps(admin: AdminClient): IngestDeps {
  return {
    store: createSupabaseStore(admin),
    quota: loadQuotaConfig(),
    batch: loadBatchConfig(),
    adapters: { [youtubeAdapter.platform]: youtubeAdapter },
    resolveAccessToken: (row) =>
      resolveAccessToken(row, {
        clientId: Deno.env.get("GOOGLE_CLIENT_ID") ?? "",
        clientSecret: Deno.env.get("GOOGLE_CLIENT_SECRET") ?? "",
        encrypt: encryptToken,
      }),
    log: () => {},
  };
}

const defaultDependencies: HandlerDependencies = {
  getUser: async (req) => {
    const token = bearerToken(req);
    if (!token) return { userId: null };
    const client = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY") ?? "", {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data, error } = await client.auth.getUser();
    if (error || !data.user) return { userId: null };
    return { userId: data.user.id };
  },
  getAdminClient: () => createServiceClient(),
  createIngestDeps: defaultIngestDeps,
  internalSecret: loadInternalSecret,
  expectedApiKeys: loadExpectedApiKeys,
};

// Scheduled/internal authentication. The pg_cron→pg_net request must present:
//   1. `apikey: <Supabase secret API key>`   — validated against the project's
//      server-side secret keys (mirrors @supabase/server `auth: 'secret'`).
//   2. `x-ingest-secret: <INGEST_INTERNAL_SECRET>` — a SEPARATE, internal-only
//      credential, compared in constant time.
// Both are required and each is validated independently; a missing/incorrect
// value of either rejects the request. The internal secret is never accepted in
// the `apikey` header (and vice versa). Fail-closed: with no configured secret,
// `internal` can never be granted.
export async function authenticate(
  req: Request,
  deps: HandlerDependencies,
): Promise<AuthResult> {
  const ingestSecret = req.headers.get("x-ingest-secret");
  const apiKey = req.headers.get("apikey");
  const secret = deps.internalSecret();
  const apiKeys = deps.expectedApiKeys();

  if (
    ingestSecret &&
    secret &&
    safeEqual(ingestSecret, secret) &&
    apiKey &&
    apiKeys.some((expected) => safeEqual(apiKey, expected))
  ) {
    return { kind: "internal" };
  }

  const token = bearerToken(req);
  if (!token) return { kind: "anonymous" };
  const { userId } = await deps.getUser(req);
  if (userId) return { kind: "user", userId };
  return { kind: "anonymous" };
}

async function workspaceIdForUser(
  admin: AdminClient,
  userId: string,
): Promise<string | null> {
  const { data, error } = await admin
    .from("workspace_members")
    .select("workspace_id")
    .eq("user_id", userId)
    .limit(1)
    .maybeSingle();
  if (error || !data) return null;
  return data.workspace_id as string;
}

// Small cap: the only body field read is `action`.
const MAX_ACTION_BODY_BYTES = 4096;

// The action may come from `?action=` or, for POSTs, a JSON body
// `{ "action": "..." }` (the pg_cron → pg_net scheduler sends the body form).
// This only selects the route; every route still enforces its own
// authentication, so accepting the body form grants no extra access.
export async function resolveAction(
  req: Request,
): Promise<{ action: string } | { error: string }> {
  const queryAction = new URL(req.url).searchParams.get("action");

  let bodyAction: string | null = null;
  const contentType = req.headers.get("Content-Type") ?? "";
  const declaredLength = Number(req.headers.get("Content-Length") ?? "0");
  if (
    req.method === "POST" &&
    req.body &&
    contentType.toLowerCase().includes("application/json") &&
    !(declaredLength > MAX_ACTION_BODY_BYTES)
  ) {
    try {
      const text = await req.clone().text();
      if (text.length > 0 && text.length <= MAX_ACTION_BODY_BYTES) {
        const parsed = JSON.parse(text) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const value = (parsed as Record<string, unknown>).action;
          if (typeof value === "string" && value.length > 0) bodyAction = value;
        }
      }
    } catch {
      // Malformed JSON: ignore the body and fall back to the query string.
    }
  }

  if (queryAction && bodyAction && queryAction !== bodyAction) {
    return { error: "Conflicting action." };
  }
  return { action: queryAction ?? bodyAction ?? "" };
}

export async function handleRequest(
  req: Request,
  deps: HandlerDependencies = defaultDependencies,
): Promise<Response> {
  const rawOrigin = req.headers.get("Origin");
  const requestOrigin = resolveAllowedOrigin(rawOrigin);
  const cors = corsHeadersFor(requestOrigin);

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: cors });
  }
  if (rawOrigin && !requestOrigin) {
    return json({ error: "Origin not allowed." }, 403, corsHeadersFor(null));
  }

  const resolved = await resolveAction(req);
  if ("error" in resolved) return json({ error: resolved.error }, 400, cors);
  const action = resolved.action;

  try {
    const auth = await authenticate(req, deps);

    // ── sync_all: scheduled/internal sweep ────────────────────
    if (action === "sync_all") {
      if (req.method !== "POST") return json({ error: "Method not allowed." }, 405, cors);
      if (auth.kind !== "internal") {
        return json({ error: "Unauthorized." }, 401, cors);
      }
      const admin = deps.getAdminClient();
      const ingestDeps = deps.createIngestDeps(admin);
      const results = await syncAll(ingestDeps, { trigger: "scheduled" });
      return json({ ok: true, results }, 200, cors);
    }

    // ── sync: manual sync of the caller's own account ─────────
    if (action === "sync") {
      if (req.method !== "POST") return json({ error: "Method not allowed." }, 405, cors);
      if (auth.kind !== "user") return json({ error: "Unauthorized." }, 401, cors);

      const admin = deps.getAdminClient();
      const workspaceId = await workspaceIdForUser(admin, auth.userId);
      if (!workspaceId) return json({ error: "Workspace not found." }, 404, cors);

      const { data: account } = await admin
        .from("connected_accounts")
        .select(
          "id, workspace_id, user_id, platform, status, channel_id, encrypted_access_token, encrypted_refresh_token, token_expires_at",
        )
        .eq("workspace_id", workspaceId)
        .eq("platform", "YouTube")
        .eq("status", "connected")
        .maybeSingle();
      if (!account) {
        return json({ error: "No connected YouTube account." }, 404, cors);
      }

      const ingestDeps = deps.createIngestDeps(admin);
      const result = await syncAccount(ingestDeps, account, "manual");
      return json({ ok: result.status !== "failed", result }, 200, cors);
    }

    // ── status: caller's ingestion status + quota ─────────────
    if (action === "status") {
      if (req.method !== "GET") return json({ error: "Method not allowed." }, 405, cors);
      if (auth.kind !== "user") return json({ error: "Unauthorized." }, 401, cors);

      const admin = deps.getAdminClient();
      const workspaceId = await workspaceIdForUser(admin, auth.userId);
      if (!workspaceId) return json({ error: "Workspace not found." }, 404, cors);

      const { data: runs } = await admin
        .from("ingestion_status")
        .select("*")
        .eq("workspace_id", workspaceId);

      const usageDate = new Date().toISOString().slice(0, 10);
      const { data: usage } = await admin
        .from("api_usage")
        .select("endpoint, calls, units")
        .eq("workspace_id", workspaceId)
        .eq("usage_date", usageDate);

      const quota = loadQuotaConfig();
      const unitsUsedToday = (usage ?? []).reduce(
        (sum, row) => sum + (Number(row.units) || 0),
        0,
      );

      return json(
        {
          runs: runs ?? [],
          quota: {
            unitsUsedToday,
            dailyLimit: quota.dailyUnits,
            reserve: quota.reserveUnits,
            remaining: Math.max(0, quota.dailyUnits - quota.reserveUnits - unitsUsedToday),
          },
          limits: ADVERTISED_BETA_LIMITS,
        },
        200,
        cors,
      );
    }

    return json({ error: "Unknown action." }, 400, cors);
  } catch (err) {
    console.error("youtube-sync error:", err);
    return json({ error: "An unexpected error occurred." }, 500, cors);
  }
}
