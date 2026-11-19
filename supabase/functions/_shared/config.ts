// Central configuration for background ingestion.
//
// Everything here is CONSERVATIVE BY DEFAULT and overridable with server-side
// secrets/env so the beta limits can be tightened or relaxed without a code
// change. No value here is a hard product promise: the advertised user-facing
// quotas live in the UI copy and are intentionally a subset of these caps so we
// never advertise more than the backend will actually serve.

function envInt(name: string, fallback: number): number {
  const raw = Deno.env.get(name);
  if (raw == null || raw.trim() === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

// ── YouTube Data API v3 quota ──────────────────────────────────
// Google grants a default project quota of 10,000 units/day (Pacific midnight
// reset). Each API method has a fixed unit cost (search is by far the most
// expensive). We keep a safety reserve so ingestion can never drain the whole
// project quota — other consumers (OAuth channel lookup, future features)
// always retain headroom.
export const YOUTUBE_UNIT_COSTS: Record<string, number> = {
  "channels.list": 1,
  "playlistItems.list": 1,
  "videos.list": 1,
  "commentThreads.list": 1,
  "comments.list": 1,
  "search.list": 100,
};

export interface QuotaConfig {
  // Total units the YouTube project may spend per UTC day.
  dailyUnits: number;
  // Units reserved for non-ingestion callers; ingestion stops before crossing.
  reserveUnits: number;
  // Hard cap on units a single ingestion run may spend, regardless of headroom.
  maxUnitsPerRun: number;
}

export function loadQuotaConfig(): QuotaConfig {
  return {
    dailyUnits: envInt("YT_DAILY_QUOTA_UNITS", 10_000),
    reserveUnits: envInt("INGEST_QUOTA_RESERVE_UNITS", 2_000),
    maxUnitsPerRun: envInt("INGEST_MAX_UNITS_PER_RUN", 1_500),
  };
}

// ── Ingestion batch sizes ──────────────────────────────────────
// Small, bounded pages keep each run short, spread load across the day and make
// a run resumable from its cursor if it is interrupted.
export interface BatchConfig {
  // Max connected accounts processed in a single `sync_all` run.
  maxAccountsPerRun: number;
  // Max videos pulled per account per run.
  maxVideosPerAccount: number;
  // Max comment threads pulled per video per run.
  maxCommentsPerVideo: number;
  // Max comment threads pulled per account per run (across all its videos).
  maxCommentsPerAccount: number;
  // YouTube API page size (1–100).
  pageSize: number;
}

export function loadBatchConfig(): BatchConfig {
  return {
    maxAccountsPerRun: envInt("INGEST_MAX_ACCOUNTS_PER_RUN", 3),
    maxVideosPerAccount: envInt("INGEST_MAX_VIDEOS_PER_ACCOUNT", 10),
    maxCommentsPerVideo: envInt("INGEST_MAX_COMMENTS_PER_VIDEO", 50),
    maxCommentsPerAccount: envInt("INGEST_MAX_COMMENTS_PER_ACCOUNT", 200),
    pageSize: Math.min(100, envInt("INGEST_PAGE_SIZE", 25)),
  };
}

// ── Run-lock recovery ──────────────────────────────────────────
// An ingestion run still `running` after this long cannot belong to a live
// Edge Function invocation (the platform wall-clock limit is minutes, not half
// an hour), so it is treated as crashed and reclaimed as `timeout`. Runs newer
// than this are never touched.
export const STALE_RUN_AFTER_MS = 30 * 60 * 1000;

// ── Scheduler fairness ─────────────────────────────────────────
// Max connected accounts considered per sweep when ranking by last attempt.
export const SCHEDULER_CANDIDATE_LIMIT = 1000;

// ── Auth ───────────────────────────────────────────────────────
// Shared secret used by the pg_cron/pg_net scheduler (read from Vault) to call
// this function server-to-server. It is never exposed to clients. When unset,
// internal (scheduled) invocation is disabled entirely — fail closed.
export function loadInternalSecret(): string {
  return Deno.env.get("INGEST_INTERNAL_SECRET") ?? "";
}

// ── Supabase API-key validation ────────────────────────────────
// The scheduled pg_net request authenticates with the project's Supabase
// *secret* API key in the `apikey` header (stored in Vault as
// `supabase_secret_key`). We validate it against the server-side key material
// Supabase injects into the runtime — mirroring the `apikey`→secret-key check
// that `@supabase/server` performs in its `auth: 'secret'` mode:
//   - new keys : SUPABASE_SECRET_KEYS = {"default":"sb_secret_...", ...}
//   - fallback : SUPABASE_SECRET_KEY  = "sb_secret_..."
//   - legacy   : SUPABASE_SERVICE_ROLE_KEY
// Only these secrets form the expected set; the publishable/anon key and
// INGEST_INTERNAL_SECRET are deliberately NOT accepted here.
function parseSecretKeys(raw: string | undefined): string[] {
  if (!raw || raw.trim() === "") return [];
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const entries = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object"
        ? Object.values(parsed as Record<string, unknown>)
        : [];
      return entries
        .map((entry) => {
          if (typeof entry === "string") return entry;
          if (entry && typeof entry === "object") {
            const record = entry as Record<string, unknown>;
            const value = record.key ?? record.secret ?? record.value;
            return typeof value === "string" ? value : undefined;
          }
          return undefined;
        })
        .filter((value): value is string => typeof value === "string" && value.length > 0);
    } catch {
      return [];
    }
  }
  return trimmed.split(",").map((value) => value.trim()).filter((value) => value.length > 0);
}

export function parseSecretKeysForTest(raw: string | undefined): string[] {
  return parseSecretKeys(raw);
}

export function loadExpectedApiKeys(): string[] {
  return [
    ...parseSecretKeys(Deno.env.get("SUPABASE_SECRET_KEYS")),
    Deno.env.get("SUPABASE_SECRET_KEY") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  ].filter((value) => value.trim().length > 0);
}

// ── Advertised (user-facing) beta limits ───────────────────────
// These are the numbers the product is allowed to communicate. They are
// deliberately below the hard backend caps above. Decision 4 requires that we
// never advertise unlimited usage and that limits are honest.
export const ADVERTISED_BETA_LIMITS = {
  connectedAccounts: 1,
  videosPerSync: 10,
  commentsPerDay: 200,
  syncIntervalMinutes: 30,
} as const;

export function platformUnitCost(endpoint: string): number {
  return YOUTUBE_UNIT_COSTS[endpoint] ?? 1;
}
