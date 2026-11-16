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

// ── Auth ───────────────────────────────────────────────────────
// Shared secret used by the pg_cron/pg_net scheduler (read from Vault) to call
// this function server-to-server. It is never exposed to clients. When unset,
// internal (scheduled) invocation is disabled entirely — fail closed.
export function loadInternalSecret(): string {
  return Deno.env.get("INGEST_INTERNAL_SECRET") ?? "";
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
