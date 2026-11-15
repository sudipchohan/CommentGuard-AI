import { createClient } from "npm:@supabase/supabase-js@2.57.4";
import {
  encryptToken,
  encryptTokenOrNull,
  tryDecryptToken,
} from "./crypto.ts";

const ALLOWED_METHODS = "GET, POST, OPTIONS";
const ALLOWED_HEADERS = "Content-Type, Authorization, X-Client-Info, Apikey";

// Explicit, allowlist-driven CORS headers. The wildcard origin is gone: the
// request Origin is echoed back only when it resolves to a trusted application
// origin (see resolveAllowedOrigin). Requests without an Origin header (Google's
// browser redirect, server-to-server callers) are not CORS-scoped and receive no
// Access-Control-Allow-Origin.
function corsHeadersFor(allowedOrigin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": ALLOWED_METHODS,
    "Access-Control-Allow-Headers": ALLOWED_HEADERS,
    Vary: "Origin",
  };
  if (allowedOrigin) headers["Access-Control-Allow-Origin"] = allowedOrigin;
  return headers;
}

const GOOGLE_CLIENT_ID = Deno.env.get("GOOGLE_CLIENT_ID") ?? "";
const GOOGLE_CLIENT_SECRET = Deno.env.get("GOOGLE_CLIENT_SECRET") ?? "";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const EDGE_FUNCTION_URL = `${SUPABASE_URL}/functions/v1/youtube-oauth`;

const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/youtube.force-ssl",
];

// Explicit allowlist of application origins permitted as OAuth redirect targets.
// Every production origin MUST be listed in the APP_ORIGINS secret
// (comma-separated). Localhost/loopback origins are never trusted implicitly —
// they are only honoured through an explicit local-development opt-in that is
// ignored whenever the function runs against a hosted (production) project.
const ALLOWED_ORIGINS: string[] = (Deno.env.get("APP_ORIGINS") ?? "")
  .split(",")
  .map((value) => value.trim())
  .filter((value) => value.length > 0);

// Local-development opt-in. Defaults to disabled (unset/false). Must never be
// enabled in production secrets.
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

// A hosted Supabase project never uses a loopback SUPABASE_URL, so any non-loopback
// (or unparseable) value is treated as production and fails closed.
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

function localDevOriginsAllowed(): boolean {
  // The opt-in must be explicit AND we must not be running in production.
  return LOCAL_DEV_ORIGINS_ENABLED && !isProductionRuntime();
}

// Resolve a validated application origin. Returns null when the value is
// missing, malformed, `null`, unlisted or otherwise untrusted. Loopback origins
// are accepted only when local-development access is explicitly enabled outside
// production.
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
  if (localDevOriginsAllowed() && isLoopbackOrigin(origin)) return origin;
  return null;
}

function json(
  body: unknown,
  status = 200,
  cors: Record<string, string> = {},
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

// Rendered when the callback cannot resolve a trusted application origin. We
// deliberately do not redirect anywhere in that case (no open redirects).
function htmlError() {
  return new Response(
    '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Connection error</title></head>' +
      '<body style="font-family:system-ui,sans-serif;padding:2rem;color:#475569">' +
      "<p>This connection request could not be verified. Please start over from the app.</p>" +
      "</body></html>",
    { status: 400, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}

function getAuthClient(req: Request) {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return null;
  return createClient(SUPABASE_URL, Deno.env.get("SUPABASE_ANON_KEY") ?? "", {
    global: { headers: { Authorization: authHeader } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function getAdminClient() {
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

// Verifies the caller's Supabase JWT server-side. Returns a null user when the
// Authorization header is missing, invalid or expired. Exported for tests.
export async function getUser(req: Request) {
  const client = getAuthClient(req);
  if (!client) return { user: null, client: null };
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) return { user: null, client: null };
  return { user: data.user, client };
}

async function getWorkspaceId(adminClient: ReturnType<typeof getAdminClient>, userId: string) {
  const { data, error } = await adminClient
    .from("workspaces")
    .select("id")
    .eq("owner_id", userId)
    .maybeSingle();
  if (error || !data) return null;
  return data.id as string;
}

// ── State token encoding ────────────────────────────────────────
// The single-use state token carries the validated application origin so the
// callback knows where to send the browser back without trusting the Referer
// header or arbitrary query parameters. Format: <base64url(origin)>.<nonce>.
const STATE_SEPARATOR = ".";

function base64UrlEncode(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(value: string): string | null {
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

export function buildState(origin: string): string {
  return `${base64UrlEncode(origin)}${STATE_SEPARATOR}${crypto.randomUUID()}${crypto.randomUUID()}`;
}

export function originFromState(state: string | null): string | null {
  if (!state) return null;
  const separatorIndex = state.indexOf(STATE_SEPARATOR);
  if (separatorIndex <= 0) return null;
  return base64UrlDecode(state.slice(0, separatorIndex));
}

async function generateState(
  adminClient: ReturnType<typeof getAdminClient>,
  userId: string,
  origin: string,
) {
  const state = buildState(origin);
  await adminClient.from("oauth_states").insert({
    state,
    user_id: userId,
    platform: "YouTube",
  });
  return state;
}

async function consumeState(
  adminClient: ReturnType<typeof getAdminClient>,
  state: string,
  userId: string,
): Promise<boolean> {
  const { data, error } = await adminClient
    .from("oauth_states")
    .update({ consumed_at: new Date().toISOString() })
    .eq("state", state)
    .eq("user_id", userId)
    .is("consumed_at", null)
    .gt("created_at", new Date(Date.now() - 10 * 60 * 1000).toISOString())
    .select()
    .maybeSingle();
  return !error && !!data;
}

async function exchangeCodeForTokens(code: string, redirectUri: string) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });
  if (!res.ok) {
    const err = await res.text();
    console.error("Token exchange failed", res.status);
    return null;
  }
  return await res.json();
}

async function getYouTubeChannel(accessToken: string) {
  const res = await fetch(
    "https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true",
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (!res.ok) {
    console.error("YouTube API failed", res.status);
    return null;
  }
  const data = await res.json();
  const channel = data.items?.[0];
  if (!channel) return null;
  return {
    id: channel.id as string,
    title: channel.snippet?.title as string,
    description: channel.snippet?.description as string,
    thumbnailUrl: channel.snippet?.thumbnails?.default?.url as string,
    subscriberCount: channel.statistics?.subscriberCount
      ? parseInt(channel.statistics.subscriberCount, 10)
      : null,
    videoCount: channel.statistics?.videoCount
      ? parseInt(channel.statistics.videoCount, 10)
      : null,
    viewCount: channel.statistics?.viewCount
      ? parseInt(channel.statistics.viewCount, 10)
      : null,
  };
}

async function revokeToken(token: string) {
  try {
    await fetch(`https://oauth2.googleapis.com/revoke?token=${token}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
  } catch {
    // Best-effort; don't block disconnect on revoke failure
  }
}

// ── OAuth callback handling ─────────────────────────────────────
// The application origin is recovered exclusively from the single-use state
// token and re-validated against the allowlist. Referer headers and arbitrary
// query parameters are never trusted as redirect targets. Exported so the
// security behaviour can be exercised by tests without starting the server.
export async function handleOAuthCallback(
  admin: ReturnType<typeof getAdminClient>,
  { code, state, error }: { code: string | null; state: string | null; error: string | null },
): Promise<Response> {
  const appOrigin = resolveAllowedOrigin(originFromState(state));

  const redirectToAccounts = (oauthError: string) => {
    if (!appOrigin) return htmlError();
    const target = new URL("/accounts", appOrigin);
    target.searchParams.set("oauth_error", oauthError);
    return Response.redirect(target.toString(), 302);
  };

  // The single-use state gate runs BEFORE any redirect — including Google's
  // error and access-denied callbacks, which must not bypass state validation.
  if (!state) return redirectToAccounts("invalid_state");
  if (!appOrigin) return redirectToAccounts("invalid_state");

  const { data: stateRow } = await admin
    .from("oauth_states")
    .select("user_id")
    .eq("state", state)
    .maybeSingle();

  if (!stateRow) return redirectToAccounts("invalid_state");

  const consumed = await consumeState(admin, state, stateRow.user_id);
  if (!consumed) return redirectToAccounts("expired_state");

  // Only after the state has been validated and consumed do we act on Google's
  // response (its error, or the authorization code).
  if (error) {
    return redirectToAccounts(error === "access_denied" ? "denied" : "error");
  }
  if (!code) return redirectToAccounts("invalid_callback");

  const redirectUri = `${EDGE_FUNCTION_URL}?action=callback`;
  const tokens = await exchangeCodeForTokens(code, redirectUri);
  if (!tokens || !tokens.access_token) {
    return redirectToAccounts("token_exchange_failed");
  }

  const channel = await getYouTubeChannel(tokens.access_token);
  if (!channel) {
    return redirectToAccounts("no_channel");
  }

  const userId = stateRow.user_id;
  const workspaceId = await getWorkspaceId(admin, userId);
  if (!workspaceId) {
    return redirectToAccounts("no_workspace");
  }

  // Upsert connected_account (prevent duplicates via unique constraint)
  const { data: existing } = await admin
    .from("connected_accounts")
    .select("id")
    .eq("workspace_id", workspaceId)
    .eq("platform", "YouTube")
    .maybeSingle();

  const now = new Date().toISOString();
  const expiresAt = tokens.expires_in
    ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
    : null;

  // Encrypt before persistence. encryptToken throws when the key is missing or
  // invalid, so the request fails closed and plaintext is never written.
  const encryptedAccessToken = await encryptToken(tokens.access_token);
  const encryptedRefreshToken = await encryptTokenOrNull(
    tokens.refresh_token ?? null,
  );

  if (existing) {
    await admin
      .from("connected_accounts")
      .update({
        status: "connected",
        channel_handle: channel.title,
        channel_id: channel.id,
        follower_count: channel.subscriberCount,
        encrypted_access_token: encryptedAccessToken,
        encrypted_refresh_token: encryptedRefreshToken,
        token_expires_at: expiresAt,
        scopes: YOUTUBE_SCOPES,
        last_synced_at: now,
        connected_at: now,
        disconnected_at: null,
      })
      .eq("id", existing.id);

    // Update cached channel data
    await admin
      .from("youtube_channels")
      .upsert(
        {
          connected_account_id: existing.id,
          workspace_id: workspaceId,
          youtube_channel_id: channel.id,
          title: channel.title,
          description: channel.description,
          thumbnail_url: channel.thumbnailUrl,
          subscriber_count: channel.subscriberCount,
          video_count: channel.videoCount,
          view_count: channel.viewCount,
          cached_at: now,
        },
        { onConflict: "workspace_id,youtube_channel_id" },
      );
  } else {
    const { data: newAccount } = await admin
      .from("connected_accounts")
      .insert({
        workspace_id: workspaceId,
        user_id: userId,
        platform: "YouTube",
        status: "connected",
        channel_handle: channel.title,
        channel_id: channel.id,
        follower_count: channel.subscriberCount,
        encrypted_access_token: encryptedAccessToken,
        encrypted_refresh_token: encryptedRefreshToken,
        token_expires_at: expiresAt,
        scopes: YOUTUBE_SCOPES,
        last_synced_at: now,
        connected_at: now,
      })
      .select()
      .single();

    if (newAccount) {
      await admin.from("youtube_channels").insert({
        connected_account_id: newAccount.id,
        workspace_id: workspaceId,
        youtube_channel_id: channel.id,
        title: channel.title,
        description: channel.description,
        thumbnail_url: channel.thumbnailUrl,
        subscriber_count: channel.subscriberCount,
        video_count: channel.videoCount,
        view_count: channel.viewCount,
      });
    }
  }

  const target = new URL("/accounts", appOrigin);
  target.searchParams.set("oauth_success", "youtube");
  return Response.redirect(target.toString(), 302);
}

// Injected for tests; production uses the real Supabase-backed implementations.
// The gateway JWT check is disabled for this function (see supabase/config.toml)
// so application-level authentication is enforced here via `getUser`.
export type HandlerDependencies = {
  getUser: (req: Request) => Promise<{ user: { id: string } | null }>;
  getAdminClient: () => ReturnType<typeof getAdminClient>;
};

const defaultHandlerDependencies: HandlerDependencies = {
  getUser: async (req) => {
    const { user } = await getUser(req);
    return { user: user ? { id: user.id } : null };
  },
  getAdminClient,
};

export const handleRequest = async (
  req: Request,
  deps: HandlerDependencies = defaultHandlerDependencies,
): Promise<Response> => {
  const rawOrigin = req.headers.get("Origin");
  const requestOrigin = resolveAllowedOrigin(rawOrigin);
  const cors = corsHeadersFor(requestOrigin);

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: cors });
  }

  // Reject browser requests arriving from an origin outside the allowlist.
  if (rawOrigin && !requestOrigin) {
    return json({ error: "Origin not allowed." }, 403, corsHeadersFor(null));
  }

  const url = new URL(req.url);
  const action = url.searchParams.get("action") ?? "callback";
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const error = url.searchParams.get("error");

  try {
    // ── Step 1: Generate OAuth URL ──────────────────────────────
    if (action === "auth" && req.method === "GET") {
      if (!GOOGLE_CLIENT_ID) {
        return json({ error: "Google OAuth credentials are not configured." }, 500, cors);
      }
      const { user } = await deps.getUser(req);
      if (!user) return json({ error: "Unauthorized." }, 401, cors);

      // The application origin is supplied by the client and validated against
      // the allowlist. It is bound into the single-use state token so the
      // callback can recover it without trusting Referer or arbitrary params.
      const appOrigin =
        resolveAllowedOrigin(url.searchParams.get("origin")) ??
        resolveAllowedOrigin(req.headers.get("Origin"));
      if (!appOrigin) return json({ error: "Origin not allowed." }, 400, cors);

      const admin = deps.getAdminClient();
      const stateToken = await generateState(admin, user.id, appOrigin);
      const redirectUri = `${EDGE_FUNCTION_URL}?action=callback`;

      const params = new URLSearchParams({
        client_id: GOOGLE_CLIENT_ID,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: YOUTUBE_SCOPES.join(" "),
        state: stateToken,
        access_type: "offline",
        prompt: "consent",
      });

      return json({ authUrl: `https://accounts.google.com/o/oauth2/v2/auth?${params}` }, 200, cors);
    }

    // ── Step 2: OAuth Callback (redirect from Google) ──────────
    if (action === "callback") {
      return await handleOAuthCallback(deps.getAdminClient(), { code, state, error });
    }

    // ── Step 3: Disconnect YouTube ─────────────────────────────
    if (action === "disconnect" && req.method === "POST") {
      const { user } = await deps.getUser(req);
      if (!user) return json({ error: "Unauthorized." }, 401, cors);

      const admin = deps.getAdminClient();
      const workspaceId = await getWorkspaceId(admin, user.id);
      if (!workspaceId) return json({ error: "Workspace not found." }, 404, cors);

      const { data: account } = await admin
        .from("connected_accounts")
        .select("id, encrypted_access_token, encrypted_refresh_token")
        .eq("workspace_id", workspaceId)
        .eq("platform", "YouTube")
        .eq("status", "connected")
        .maybeSingle();

      if (!account) return json({ error: "No connected YouTube account." }, 404, cors);

      // Decrypt (verifying the GCM authentication tag) before sending the token
      // to Google. Legacy plaintext passes through unchanged; an unreadable
      // value is skipped rather than sent to Google as ciphertext.
      const accessToken = await tryDecryptToken(account.encrypted_access_token);
      if (accessToken) await revokeToken(accessToken);
      const refreshToken = await tryDecryptToken(account.encrypted_refresh_token);
      if (refreshToken) await revokeToken(refreshToken);

      // Clear tokens and mark as disconnected
      await admin
        .from("connected_accounts")
        .update({
          status: "not_connected",
          channel_handle: null,
          channel_id: null,
          follower_count: null,
          encrypted_access_token: null,
          encrypted_refresh_token: null,
          token_expires_at: null,
          scopes: null,
          last_synced_at: null,
          connected_at: null,
          disconnected_at: new Date().toISOString(),
        })
        .eq("id", account.id);

      // Remove cached channel data
      await admin
        .from("youtube_channels")
        .delete()
        .eq("connected_account_id", account.id);

      return json({ success: true }, 200, cors);
    }

    return json({ error: "Unknown action." }, 400, cors);
  } catch (err) {
    console.error("youtube-oauth error:", err);
    return json({ error: "An unexpected error occurred." }, 500, cors);
  }
};

if (import.meta.main) {
  Deno.serve((req) => handleRequest(req));
}
