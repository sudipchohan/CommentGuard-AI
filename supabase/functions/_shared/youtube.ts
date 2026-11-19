// YouTube Data API v3 ingestion adapter.
//
// Implements the platform-agnostic `PlatformAdapter` interface using only
// documented, quota-cheap YouTube Data API endpoints:
//
//   channels.list        (1 unit)  — resolve the channel's uploads playlist
//   playlistItems.list   (1 unit)  — list the videos in that playlist
//   videos.list          (1 unit)  — attach view/like/comment statistics
//   commentThreads.list  (1 unit)  — list comments (+ replies) for a video
//
// We deliberately avoid search.list (100 units) for routine ingestion; it is
// the single most expensive call and would burn ~1% of the daily quota per use.
import {
  type AdapterContext,
  CommentsDisabledError,
  type FetchPage,
  type IngestedComment,
  type IngestedVideo,
  type PlatformAdapter,
  QuotaExhaustedError,
} from "./platform.ts";

const API_BASE = "https://www.googleapis.com/youtube/v3";

// Google API error reasons (error.errors[].reason) that mean the project's
// YouTube Data API quota is spent. Rate-limit reasons are intentionally not
// included: they are transient and are not a daily quota exhaustion.
const QUOTA_REASONS = new Set(["quotaExceeded", "dailyLimitExceeded"]);
const COMMENTS_DISABLED_REASON = "commentsDisabled";

// Non-2xx YouTube response. Carries only the HTTP status and Google's
// machine-readable reason codes — never the access token or the raw body.
export class YouTubeApiError extends Error {
  readonly status: number;
  readonly reasons: string[];
  constructor(path: string, status: number, reasons: string[]) {
    const suffix = reasons.length > 0 ? ` (${reasons.join(",")})` : "";
    super(`YouTube ${path} failed with status ${status}${suffix}`);
    this.name = "YouTubeApiError";
    this.status = status;
    this.reasons = reasons;
  }
}

async function errorReasons(res: Response): Promise<string[]> {
  try {
    const body = (await res.json()) as {
      error?: { errors?: Array<{ reason?: unknown }> };
    };
    const errors = Array.isArray(body?.error?.errors) ? body.error.errors : [];
    return errors
      .map((entry) => entry?.reason)
      .filter((reason): reason is string => typeof reason === "string" && /^[A-Za-z]{1,64}$/.test(reason));
  } catch {
    return [];
  }
}

// Maps a failed response to the most specific error. Order matters: a quota
// error always wins, and comments-disabled requires BOTH a 403 and the exact
// documented reason, so auth errors and unrelated 403s stay generic failures.
export function classifyYouTubeError(
  path: string,
  status: number,
  reasons: string[],
  context: { platformVideoId?: string } = {},
): Error {
  if (status === 403 && reasons.some((reason) => QUOTA_REASONS.has(reason))) {
    return new QuotaExhaustedError("YouTube API quota exceeded", "platform");
  }
  if (
    status === 403 &&
    path === "commentThreads" &&
    context.platformVideoId &&
    reasons.includes(COMMENTS_DISABLED_REASON)
  ) {
    return new CommentsDisabledError(context.platformVideoId);
  }
  return new YouTubeApiError(path, status, reasons);
}

async function youtubeGet(
  path: string,
  params: Record<string, string | null | undefined>,
  accessToken: string,
  context: { platformVideoId?: string } = {},
): Promise<Record<string, unknown>> {
  const url = new URL(`${API_BASE}/${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value != null && value !== "") url.searchParams.set(key, value);
  }
  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw classifyYouTubeError(path, res.status, await errorReasons(res), context);
  }
  return await res.json();
}

// Parses an ISO-8601 duration (PT1H2M3S) into whole seconds, or null.
export function parseIsoDuration(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = value.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!match) return null;
  const [, d, h, m, s] = match;
  const seconds =
    Number(d ?? 0) * 86400 +
    Number(h ?? 0) * 3600 +
    Number(m ?? 0) * 60 +
    Number(s ?? 0);
  return Number.isFinite(seconds) ? seconds : null;
}

function toInt(value: unknown): number | null {
  if (value == null) return null;
  const n = Number.parseInt(String(value), 10);
  return Number.isFinite(n) ? n : null;
}

function encodeCursor(cursor: { p: string; t: string | null } | null): string | null {
  return cursor ? JSON.stringify(cursor) : null;
}

function decodeCursor(raw: string | null): { p: string | null; t: string | null } {
  if (!raw) return { p: null, t: null };
  try {
    const parsed = JSON.parse(raw);
    return {
      p: typeof parsed?.p === "string" ? parsed.p : null,
      t: typeof parsed?.t === "string" ? parsed.t : null,
    };
  } catch {
    return { p: null, t: null };
  }
}

// Resolves the channel's "uploads" playlist id. Cheap (1 unit) and required to
// enumerate videos without search.list.
async function resolveUploadsPlaylist(
  ctx: AdapterContext,
): Promise<string | null> {
  ctx.charge("channels.list");
  const data = await youtubeGet(
    "channels",
    { part: "contentDetails", mine: "true" },
    ctx.accessToken,
  );
  const items = Array.isArray(data.items) ? data.items : [];
  const first = items[0] as Record<string, unknown> | undefined;
  const related = (first?.contentDetails as Record<string, unknown> | undefined)
    ?.relatedPlaylists as Record<string, unknown> | undefined;
  const uploads = related?.uploads;
  return typeof uploads === "string" ? uploads : null;
}

export const youtubeAdapter: PlatformAdapter = {
  platform: "YouTube",

  async fetchVideos(
    ctx: AdapterContext,
    opts: { cursor: string | null },
  ): Promise<FetchPage<IngestedVideo>> {
    const decoded = decodeCursor(opts.cursor);

    let playlistId = decoded.p;
    if (!playlistId) {
      playlistId = await resolveUploadsPlaylist(ctx);
      if (!playlistId) return { items: [], nextCursor: null };
    }

    ctx.charge("playlistItems.list");
    const page = await youtubeGet(
      "playlistItems",
      {
        part: "snippet,contentDetails",
        playlistId,
        maxResults: String(ctx.pageSize),
        pageToken: decoded.t,
      },
      ctx.accessToken,
    );

    const rawItems = Array.isArray(page.items) ? page.items : [];
    const videoIds: string[] = [];
    const byId: Record<string, IngestedVideo> = {};

    for (const item of rawItems) {
      const row = item as Record<string, unknown>;
      const contentDetails = row.contentDetails as Record<string, unknown> | undefined;
      const snippet = row.snippet as Record<string, unknown> | undefined;
      const videoId =
        (contentDetails?.videoId as string | undefined) ??
        (snippet?.resourceId as Record<string, unknown> | undefined)?.videoId as
          | string
          | undefined;
      if (!videoId) continue;
      videoIds.push(videoId);
      const thumbnails = snippet?.thumbnails as Record<string, unknown> | undefined;
      const thumb = thumbnails?.medium as Record<string, unknown> | undefined;
      byId[videoId] = {
        platformVideoId: videoId,
        title: (snippet?.title as string | undefined) ?? null,
        description: (snippet?.description as string | undefined) ?? null,
        thumbnailUrl: (thumb?.url as string | undefined) ?? null,
        publishedAt: (contentDetails?.videoPublishedAt as string | undefined) ??
          (snippet?.publishedAt as string | undefined) ?? null,
        durationSeconds: parseIsoDuration(contentDetails?.duration),
        viewCount: null,
        likeCount: null,
        commentCount: null,
        raw: item,
      };
    }

    // Attach statistics in a single batched videos.list call (1 unit).
    if (videoIds.length > 0) {
      ctx.charge("videos.list");
      const stats = await youtubeGet(
        "videos",
        { part: "statistics,contentDetails", id: videoIds.join(",") },
        ctx.accessToken,
      );
      const statItems = Array.isArray(stats.items) ? stats.items : [];
      for (const item of statItems) {
        const row = item as Record<string, unknown>;
        const id = row.id as string | undefined;
        if (!id || !byId[id]) continue;
        const statistics = row.statistics as Record<string, unknown> | undefined;
        byId[id].viewCount = toInt(statistics?.viewCount);
        byId[id].likeCount = toInt(statistics?.likeCount);
        byId[id].commentCount = toInt(statistics?.commentCount);
      }
    }

    const nextPageToken = (page.nextPageToken as string | undefined) ?? null;
    return {
      items: videoIds.map((id) => byId[id]),
      nextCursor: nextPageToken ? encodeCursor({ p: playlistId, t: nextPageToken }) : null,
    };
  },

  async fetchComments(
    ctx: AdapterContext,
    video: { platformVideoId: string },
    opts: { cursor: string | null },
  ): Promise<FetchPage<IngestedComment>> {
    const decoded = decodeCursor(opts.cursor);

    ctx.charge("commentThreads.list");
    const page = await youtubeGet(
      "commentThreads",
      {
        part: "snippet,replies",
        videoId: video.platformVideoId,
        maxResults: String(ctx.pageSize),
        pageToken: decoded.t,
        textFormat: "plainText",
      },
      ctx.accessToken,
      { platformVideoId: video.platformVideoId },
    );

    const items = Array.isArray(page.items) ? page.items : [];

    // Each thread carries its top-level comment plus any replies that YouTube
    // returns inline (same response, same 1-unit charge) — no comments.list
    // call is made. Dedupe by platform comment id so a repeated id within one
    // page can never be sent twice in a single upsert payload.
    const byId = new Map<string, IngestedComment>();
    for (const item of items) {
      const top = toIngestedComment(item);
      if (top) byId.set(top.platformCommentId, top);
      for (const reply of extractReplies(item)) {
        if (!byId.has(reply.platformCommentId)) byId.set(reply.platformCommentId, reply);
      }
    }
    const comments = [...byId.values()];

    const nextPageToken = (page.nextPageToken as string | undefined) ?? null;
    return {
      items: comments,
      nextCursor: nextPageToken ? JSON.stringify({ p: null, t: nextPageToken }) : null,
    };
  },
};

// Maps a commentThreads resource (top-level comment + its replies) to our
// normalized shape. Replies become their own comments with a parent link.
export function toIngestedComment(item: unknown): IngestedComment | null {
  const row = item as Record<string, unknown>;
  const topSnippet = (row.snippet as Record<string, unknown> | undefined)
    ?.topLevelComment as Record<string, unknown> | undefined;
  const top = topSnippet?.snippet as Record<string, unknown> | undefined;
  const topId = topSnippet?.id as string | undefined;
  if (!topId || !top) return null;

  const snippet = row.snippet as Record<string, unknown> | undefined;
  const mapper: IngestedComment = {
    platformCommentId: topId,
    parentPlatformCommentId: null,
    authorName: (top.authorDisplayName as string | undefined) ?? null,
    authorChannelId:
      ((top.authorChannelId as Record<string, unknown> | undefined)?.value as
        | string
        | undefined) ?? null,
    text: (top.textDisplay as string | undefined) ?? null,
    likeCount: toInt(top.likeCount),
    replyCount: toInt(snippet?.totalReplyCount),
    publishedAt: (top.publishedAt as string | undefined) ?? null,
    updatedAt: (top.updatedAt as string | undefined) ?? null,
    raw: item,
  };
  return mapper;
}

// Extracts replies from a commentThreads resource (used when we want replies).
export function extractReplies(item: unknown): IngestedComment[] {
  const row = item as Record<string, unknown>;
  const replies = (row.replies as Record<string, unknown> | undefined)?.comments;
  if (!Array.isArray(replies)) return [];
  const topId = (row.snippet as Record<string, unknown> | undefined)
    ?.topLevelComment as Record<string, unknown> | undefined;
  const parentId = (topId?.id as string | undefined) ?? null;
  const out: IngestedComment[] = [];
  for (const reply of replies) {
    const r = reply as Record<string, unknown>;
    const snippet = r.snippet as Record<string, unknown> | undefined;
    const id = r.id as string | undefined;
    if (!id || !snippet) continue;
    out.push({
      platformCommentId: id,
      parentPlatformCommentId: parentId,
      authorName: (snippet.authorDisplayName as string | undefined) ?? null,
      authorChannelId:
        ((snippet.authorChannelId as Record<string, unknown> | undefined)?.value as
          | string
          | undefined) ?? null,
      text: (snippet.textDisplay as string | undefined) ?? null,
      likeCount: toInt(snippet.likeCount),
      replyCount: null,
      publishedAt: (snippet.publishedAt as string | undefined) ?? null,
      updatedAt: (snippet.updatedAt as string | undefined) ?? null,
      raw: reply,
    });
  }
  return out;
}
