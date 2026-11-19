// Platform adapter interface for ingestion.
//
// Phase 1 implements exactly one adapter (YouTube). The interface exists so
// adding a new platform later — or swapping how a platform is fetched — is an
// addition, not a rewrite of the ingestion pipeline. The pipeline itself
// (overlap guard, cursors, quota accounting, dedup, logging) is platform
// agnostic and only talks to this interface.

export interface IngestedVideo {
  platformVideoId: string;
  title: string | null;
  description: string | null;
  thumbnailUrl: string | null;
  publishedAt: string | null;
  durationSeconds: number | null;
  viewCount: number | null;
  likeCount: number | null;
  commentCount: number | null;
  raw: unknown;
}

export interface IngestedComment {
  platformCommentId: string;
  parentPlatformCommentId: string | null;
  authorName: string | null;
  authorChannelId: string | null;
  text: string | null;
  likeCount: number | null;
  replyCount: number | null;
  publishedAt: string | null;
  updatedAt: string | null;
  raw: unknown;
}

export interface FetchPage<T> {
  items: T[];
  // Opaque cursor to pass as `cursor` on the next call, or null when exhausted.
  nextCursor: string | null;
}

export interface AdapterAccount {
  connectedAccountId: string;
  workspaceId: string;
  // The platform-native identifier (for YouTube this is channel_id).
  platformAccountId: string;
}

// Context handed to every adapter call. The adapter must account for the units
// it spends by calling `charge(endpoint)`; the pipeline enforces the ceiling.
export interface AdapterContext {
  account: AdapterAccount;
  // A usable (decrypted, possibly refreshed) access token for this run.
  accessToken: string;
  limit: number;
  pageSize: number;
  // Records one API call against the run + daily quota budget.
  charge: (endpoint: string, count?: number) => void;
}

export interface PlatformAdapter {
  platform: string;
  fetchVideos(
    ctx: AdapterContext,
    opts: { cursor: string | null },
  ): Promise<FetchPage<IngestedVideo>>;
  fetchComments(
    ctx: AdapterContext,
    video: { platformVideoId: string },
    opts: { cursor: string | null },
  ): Promise<FetchPage<IngestedComment>>;
}

// Quota exhausted sentinel: adapters throw this when the pipeline's charge()
// budget is spent, so the run stops cleanly (and resumably) instead of erroring.
//
// `source` distinguishes our own per-run/daily budget ("budget") from the
// platform itself reporting its quota is spent ("platform"); the latter affects
// every account on the same API project, so a sweep stops after it.
export type QuotaSource = "budget" | "platform";

export class QuotaExhaustedError extends Error {
  readonly source: QuotaSource;
  constructor(message = "quota budget exhausted", source: QuotaSource = "budget") {
    super(message);
    this.name = "QuotaExhaustedError";
    this.source = source;
  }
}

// Thrown by an adapter when the platform confirms comments are disabled for a
// single video. The pipeline skips that video only and continues the run.
export class CommentsDisabledError extends Error {
  readonly platformVideoId: string;
  constructor(platformVideoId: string) {
    super(`comments are disabled for video ${platformVideoId}`);
    this.name = "CommentsDisabledError";
    this.platformVideoId = platformVideoId;
  }
}
