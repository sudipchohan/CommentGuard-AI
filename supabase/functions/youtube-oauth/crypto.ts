// The AES-256-GCM token encryption implementation now lives in the shared
// module so that both `youtube-oauth` (encrypt on connect) and `youtube-sync`
// (decrypt to call the platform APIs) use one source of truth. This file is
// kept as a stable import path for existing callers (index.ts, the backfill
// script and tests).
export * from "../_shared/token-crypto.ts";
