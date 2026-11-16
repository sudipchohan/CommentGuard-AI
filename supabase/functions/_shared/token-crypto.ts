// Application-level encryption for Google OAuth tokens at rest.
//
// Shared module (supabase/functions/_shared). Imported by both the
// `youtube-oauth` function (which encrypts on connect) and the `youtube-sync`
// function (which decrypts to call the platform APIs). Keeping it in `_shared`
// gives a single source of truth without duplicating crypto across functions.
//
// Algorithm : AES-256-GCM (authenticated encryption) via the native Web Crypto
//             API available in the Deno Edge Function runtime.
// Format    : v1.<base64url(12-byte IV)>.<base64url(ciphertext || 16-byte tag)>
// Key       : 32 raw bytes, base64-encoded, read from a Supabase server-side
//             secret. Primary  : OAUTH_TOKEN_ENC_KEY
//             Rotation : OAUTH_TOKEN_ENC_KEY_PREV (optional decrypt-only fallback)
//
// The key is read lazily on every call so secret changes take effect without a
// redeploy, and so tests can vary the environment. Writes FAIL CLOSED when the
// key is missing or invalid — plaintext is never stored as a fallback.

const VERSION = "v1";
const VERSION_NUMBER = 1;
const IV_BYTES = 12; // 96-bit nonce (GCM-recommended size)
const TAG_BITS = 128; // 16-byte authentication tag
const KEY_BYTES = 32; // AES-256
const ENVELOPE_PATTERN = /^v(\d+)\./;

const PRIMARY_KEY_ENV = "OAUTH_TOKEN_ENC_KEY";
const PREVIOUS_KEY_ENV = "OAUTH_TOKEN_ENC_KEY_PREV";

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> | null {
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

// Decodes a base64(-url) secret into exactly KEY_BYTES bytes, or null if the
// value is absent or the wrong length.
function decodeKey(secret: string | undefined): Uint8Array<ArrayBuffer> | null {
  if (!secret) return null;
  try {
    const normalized = secret.trim().replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return bytes.length === KEY_BYTES ? bytes : null;
  } catch {
    return null;
  }
}

async function importKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

// Classification of a stored token value. Shared by decryption and the
// migration script, which must never silently skip malformed ciphertext.
export type StoredTokenKind = "empty" | "plaintext" | "encrypted" | "invalid";

export interface StoredTokenClassification {
  kind: StoredTokenKind;
  reason?: string;
}

// Classifies a stored token:
//   empty      — null/undefined/"" (nothing stored)
//   plaintext  — no versioned envelope (legacy pre-encryption value)
//   encrypted  — a well-formed, supported versioned envelope
//   invalid    — looks versioned but is malformed or an unsupported version
export function classifyStoredToken(
  value: string | null | undefined,
): StoredTokenClassification {
  if (value == null || value === "") return { kind: "empty" };

  const match = value.match(ENVELOPE_PATTERN);
  if (!match) return { kind: "plaintext" };

  if (Number(match[1]) !== VERSION_NUMBER) {
    return {
      kind: "invalid",
      reason: `unsupported ciphertext version v${match[1]}`,
    };
  }

  const parts = value.split(".");
  if (parts.length !== 3) {
    return { kind: "invalid", reason: "malformed ciphertext envelope" };
  }

  const iv = base64UrlToBytes(parts[1]);
  if (!iv || iv.length !== IV_BYTES) {
    return { kind: "invalid", reason: "invalid nonce" };
  }

  const ciphertext = base64UrlToBytes(parts[2]);
  if (!ciphertext || ciphertext.length < TAG_BITS / 8) {
    return { kind: "invalid", reason: "invalid ciphertext body" };
  }

  return { kind: "encrypted" };
}

// True only for a well-formed, supported versioned envelope. A value that only
// looks versioned (malformed structure or unsupported version) is NOT encrypted.
export function isEncryptedToken(value: string | null | undefined): boolean {
  return classifyStoredToken(value).kind === "encrypted";
}

// Encrypts a token with a fresh random nonce. Throws when the key is missing or
// invalid so a caller can never silently persist plaintext.
export async function encryptToken(plaintext: string): Promise<string> {
  const keyBytes = decodeKey(Deno.env.get(PRIMARY_KEY_ENV));
  if (!keyBytes) throw new Error(`Missing or invalid ${PRIMARY_KEY_ENV}`);

  const key = await importKey(keyBytes);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, tagLength: TAG_BITS },
      key,
      new TextEncoder().encode(plaintext),
    ),
  );
  return `${VERSION}.${bytesToBase64Url(iv)}.${bytesToBase64Url(ciphertext)}`;
}

// Encrypts unless the input is null/empty (which is stored as null).
export async function encryptTokenOrNull(
  plaintext: string | null | undefined,
): Promise<string | null> {
  if (plaintext == null || plaintext === "") return null;
  return await encryptToken(plaintext);
}

// Decrypts a stored token, verifying the authentication tag. Legacy
// (pre-encryption) plaintext is returned unchanged so existing connections keep
// working during a controlled migration. A value that carries a versioned
// envelope but fails authentication throws — we never fall back to plaintext.
export async function decryptToken(stored: string): Promise<string> {
  const match = stored.match(ENVELOPE_PATTERN);
  if (!match) return stored; // legacy plaintext passthrough

  if (Number(match[1]) !== VERSION_NUMBER) {
    throw new Error(`Unsupported token ciphertext version: v${match[1]}`);
  }

  const parts = stored.split(".");
  if (parts.length !== 3) throw new Error("Malformed token ciphertext");
  const iv = base64UrlToBytes(parts[1]);
  const ciphertext = base64UrlToBytes(parts[2]);
  if (!iv || !ciphertext) throw new Error("Malformed token ciphertext");

  const candidates = [
    decodeKey(Deno.env.get(PRIMARY_KEY_ENV)),
    decodeKey(Deno.env.get(PREVIOUS_KEY_ENV)),
  ];
  for (const keyBytes of candidates) {
    if (!keyBytes) continue;
    try {
      const key = await importKey(keyBytes);
      const plaintext = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv, tagLength: TAG_BITS },
        key,
        ciphertext,
      );
      return new TextDecoder().decode(plaintext);
    } catch {
      // Wrong key or failed tag verification — try the next candidate.
    }
  }
  throw new Error("Token decryption failed");
}

// Best-effort decrypt for paths that must not be blocked by a single unreadable
// token (e.g. Google revocation during disconnect). Returns null on failure.
export async function tryDecryptToken(
  stored: string | null | undefined,
): Promise<string | null> {
  if (!stored) return null;
  try {
    return await decryptToken(stored);
  } catch {
    return null;
  }
}
