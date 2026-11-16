// Google OAuth token resolution for ingestion.
//
// Turns the *encrypted* token columns stored on `connected_accounts` into a
// usable access token for a sync run, refreshing it via Google when it has
// expired. The refreshed token is re-encrypted before it is handed back so the
// caller can persist ciphertext — plaintext never leaves this module.
//
// Dependencies are injected so the refresh logic is testable without network or
// real secrets.
import { tryDecryptToken } from "./token-crypto.ts";

export interface TokenRow {
  encrypted_access_token: string | null;
  encrypted_refresh_token: string | null;
  token_expires_at: string | null;
}

export interface ResolvedToken {
  accessToken: string;
  // Non-null only when the access token was refreshed and must be persisted
  // (already encrypted). Null when the stored token is still valid.
  patch: { encrypted_access_token: string; token_expires_at: string | null } | null;
}

export class NoUsableTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoUsableTokenError";
  }
}

export interface GoogleTokenDeps {
  clientId: string;
  clientSecret: string;
  // Encrypts a freshly refreshed access token before it is returned.
  encrypt: (plaintext: string) => Promise<string>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  // Treat a token as expired this many ms before its stated expiry.
  skewMs?: number;
}

const DEFAULT_SKEW_MS = 60_000;

function isFresh(expiresAt: string | null, nowMs: number, skewMs: number): boolean {
  if (!expiresAt) return true; // unknown expiry — attempt to use it
  const parsed = Date.parse(expiresAt);
  if (!Number.isFinite(parsed)) return false;
  return parsed - skewMs > nowMs;
}

export async function resolveAccessToken(
  row: TokenRow,
  deps: GoogleTokenDeps,
): Promise<ResolvedToken> {
  const nowMs = (deps.now ?? Date.now)();
  const skewMs = deps.skewMs ?? DEFAULT_SKEW_MS;

  const hasAccess = row.encrypted_access_token != null && row.encrypted_access_token !== "";
  const decrypted = await tryDecryptToken(row.encrypted_access_token);
  if (hasAccess && decrypted === null) {
    throw new NoUsableTokenError("stored access token could not be decrypted");
  }

  if (decrypted && isFresh(row.token_expires_at, nowMs, skewMs)) {
    return { accessToken: decrypted, patch: null };
  }

  const refreshToken = await tryDecryptToken(row.encrypted_refresh_token);
  if (!refreshToken) {
    if (decrypted) return { accessToken: decrypted, patch: null };
    throw new NoUsableTokenError("no usable access or refresh token");
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const res = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: deps.clientId,
      client_secret: deps.clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });

  if (!res.ok) {
    // Fall back to a still-valid access token if we have one; otherwise fail.
    if (decrypted) return { accessToken: decrypted, patch: null };
    throw new NoUsableTokenError(`token refresh failed with status ${res.status}`);
  }

  const tokens = await res.json();
  const accessToken = tokens?.access_token;
  if (typeof accessToken !== "string" || accessToken === "") {
    throw new NoUsableTokenError("token refresh returned no access token");
  }

  const expiresIn = Number(tokens?.expires_in);
  const expiresAt = Number.isFinite(expiresIn)
    ? new Date(nowMs + expiresIn * 1000).toISOString()
    : null;

  return {
    accessToken,
    patch: {
      encrypted_access_token: await deps.encrypt(accessToken),
      token_expires_at: expiresAt,
    },
  };
}
