// Behavioural tests for the youtube-sync ingestion pipeline.
//
// Run with:
//   deno test --allow-env --allow-read --allow-net tests/youtube-sync.test.ts
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";

import {
  CommentsDisabledError,
  type PlatformAdapter,
  QuotaExhaustedError,
} from "../supabase/functions/_shared/platform.ts";
import {
  orderAccountsForScheduling,
  type AccountRow,
  type CommentUpsert,
  type Resource,
  type RunPatch,
  type Store,
  type UsageDelta,
  type VideoUpsert,
} from "../supabase/functions/_shared/db.ts";
import {
  type IngestDeps,
  syncAccount,
  syncAll,
} from "../supabase/functions/_shared/ingest.ts";
import { NoUsableTokenError } from "../supabase/functions/_shared/google.ts";
import {
  parseIsoDuration,
  toIngestedComment,
  extractReplies,
  youtubeAdapter,
  YouTubeApiError,
} from "../supabase/functions/_shared/youtube.ts";

// ── In-memory Store ────────────────────────────────────────────
class FakeStore implements Store {
  accounts: AccountRow[] = [];
  overlap = false;
  dailyUnitsValue = 0;
  cursors = new Map<string, string | null>();
  setCursorCalls: Array<{ accountId: string; resource: Resource; cursor: string | null }> = [];
  videoUpserts: VideoUpsert[] = [];
  commentUpserts: CommentUpsert[] = [];
  usage: UsageDelta[] = [];
  logs: Array<{ level: string; message: string }> = [];
  finished: Array<{ id: string; patch: RunPatch }> = [];
  tokenUpdates: Array<Record<string, unknown>> = [];
  private seq = 0;

  async listSyncableAccounts(limit: number) {
    return this.accounts.slice(0, limit);
  }
  async getAccount(accountId: string) {
    return this.accounts.find((a) => a.id === accountId) ?? null;
  }
  async updateAccountToken(accountId: string, patch: Record<string, unknown>) {
    this.tokenUpdates.push({ accountId, ...patch });
  }
  async getCursor(accountId: string, resource: Resource) {
    return this.cursors.get(`${accountId}:${resource}`) ?? null;
  }
  async setCursor(
    accountId: string,
    _workspaceId: string,
    resource: Resource,
    cursor: string | null,
  ) {
    this.cursors.set(`${accountId}:${resource}`, cursor);
    this.setCursorCalls.push({ accountId, resource, cursor });
  }
  async startRun() {
    if (this.overlap) return { id: null, acquired: false };
    return { id: `run-${++this.seq}`, acquired: true };
  }
  async finishRun(id: string, patch: RunPatch) {
    this.finished.push({ id, patch });
  }
  async log(_runId: string | null, level: string, message: string) {
    this.logs.push({ level, message });
  }
  async upsertVideos(rows: VideoUpsert[]) {
    this.videoUpserts.push(...rows);
    const map = new Map<string, string>();
    rows.forEach((r, i) => map.set(r.platformVideoId, `uuid-video-${i}`));
    return map;
  }
  async upsertComments(rows: CommentUpsert[]) {
    this.commentUpserts.push(...rows);
    return rows.length;
  }
  async dailyUnits() {
    return this.dailyUnitsValue;
  }
  async addUsage(delta: UsageDelta) {
    this.usage.push(delta);
  }
  // Stale-run simulation: when set, the blocking run is old enough to reclaim.
  staleRunId: string | null = null;
  reclaimCalls: Array<{ accountId: string; startedBefore: string }> = [];
  async reclaimStaleRun(accountId: string, startedBefore: string) {
    this.reclaimCalls.push({ accountId, startedBefore });
    if (!this.staleRunId) return null;
    const id = this.staleRunId;
    this.staleRunId = null;
    this.overlap = false;
    return id;
  }
  markSyncedCalls: Array<{ accountId: string; syncedAt: string }> = [];
  markSyncedError: Error | null = null;
  async markAccountSynced(accountId: string, syncedAt: string) {
    if (this.markSyncedError) throw this.markSyncedError;
    this.markSyncedCalls.push({ accountId, syncedAt });
  }
}

function usageUnits(store: FakeStore): number {
  return store.usage.reduce((sum, u) => sum + u.units, 0);
}

function account(overrides: Partial<AccountRow> = {}): AccountRow {
  return {
    id: "acc-1",
    workspace_id: "ws-1",
    user_id: "user-1",
    platform: "YouTube",
    status: "connected",
    channel_id: "UC123",
    encrypted_access_token: "v1.a.b",
    encrypted_refresh_token: "v1.c.d",
    token_expires_at: null,
    ...overrides,
  };
}

// Adapter that spends `videoUnits` + `commentUnits` and returns fixed pages.
function makeAdapter(
  opts: {
    videoUnits?: string[];
    commentUnits?: string[];
    videos?: number;
    commentsPerVideo?: number;
    videoNextCursor?: string | null;
  } = {},
): PlatformAdapter {
  const videoUnits = opts.videoUnits ?? ["playlistItems.list", "videos.list"];
  const commentUnits = opts.commentUnits ?? ["commentThreads.list"];
  return {
    platform: "YouTube",
    async fetchVideos(ctx, { cursor }) {
      for (const u of videoUnits) ctx.charge(u);
      const count = opts.videos ?? 1;
      const items = Array.from({ length: count }, (_, i) => ({
        platformVideoId: `pv-${cursor ?? "first"}-${i}`,
        title: `Video ${i}`,
        description: null,
        thumbnailUrl: null,
        publishedAt: "2026-11-01T00:00:00Z",
        durationSeconds: 60,
        viewCount: 10,
        likeCount: 2,
        commentCount: 1,
        raw: {},
      }));
      return { items, nextCursor: opts.videoNextCursor ?? null };
    },
    async fetchComments(ctx, video) {
      for (const u of commentUnits) ctx.charge(u);
      const count = opts.commentsPerVideo ?? 1;
      const items = Array.from({ length: count }, (_, i) => ({
        platformCommentId: `${video.platformVideoId}-c${i}`,
        parentPlatformCommentId: null,
        authorName: "A",
        authorChannelId: null,
        text: "hi",
        likeCount: 0,
        replyCount: 0,
        publishedAt: "2026-11-01T00:00:00Z",
        updatedAt: null,
        raw: {},
      }));
      return { items, nextCursor: null };
    },
  };
}

function deps(store: FakeStore, adapter: PlatformAdapter, overrides: Partial<IngestDeps> = {}): IngestDeps {
  return {
    store,
    quota: { dailyUnits: 10_000, reserveUnits: 2_000, maxUnitsPerRun: 1_000 },
    batch: {
      maxAccountsPerRun: 3,
      maxVideosPerAccount: 10,
      maxCommentsPerVideo: 50,
      maxCommentsPerAccount: 200,
      pageSize: 25,
    },
    adapters: { YouTube: adapter },
    resolveAccessToken: async () => ({ accessToken: "tok", patch: null }),
    log: () => {},
    ...overrides,
  };
}

// ── Pipeline tests ─────────────────────────────────────────────

Deno.test("syncAccount: upserts videos + comments and records usage", async () => {
  const store = new FakeStore();
  const result = await syncAccount(deps(store, makeAdapter()), account(), "manual");

  assertEquals(result.status, "succeeded");
  assertEquals(store.videoUpserts.length, 1);
  assertEquals(store.commentUpserts.length, 1);
  assertEquals(result.videosUpserted, 1);
  assertEquals(result.commentsUpserted, 1);
  assertEquals(result.unitsUsed, 3); // 2 video units + 1 comment unit
  // Usage is attributed per endpoint (quota accounting).
  assertEquals(
    store.usage.map((u) => u.endpoint).sort(),
    ["commentThreads.list", "playlistItems.list", "videos.list"],
  );
  assertEquals(store.finished.at(-1)?.patch.status, "succeeded");
});

Deno.test("syncAccount: overlap guard makes a duplicate run skipped, never double-processing", async () => {
  const store = new FakeStore();
  store.overlap = true;
  const result = await syncAccount(deps(store, makeAdapter()), account(), "scheduled");

  assertEquals(result.status, "skipped");
  assertEquals(result.reason, "overlap");
  assertEquals(store.videoUpserts.length, 0);
  assert(store.logs.some((l) => l.message.includes("another run is already active")));
});

Deno.test("syncAccount: quota reserve reached skips before spending anything", async () => {
  const store = new FakeStore();
  store.dailyUnitsValue = 9_000; // 10000 - 2000 reserve already consumed
  const result = await syncAccount(deps(store, makeAdapter()), account(), "scheduled");

  assertEquals(result.status, "skipped");
  assertEquals(result.reason, "quota_reserve");
  assertEquals(store.usage.length, 0);
  assertEquals(store.finished.at(-1)?.patch.status, "skipped");
});

Deno.test("syncAccount: per-run unit budget exhaustion stops as timeout, not failure", async () => {
  const store = new FakeStore();
  const d = deps(store, makeAdapter());
  d.quota.maxUnitsPerRun = 1; // playlistItems(1) ok, videos.list(1) exceeds
  const result = await syncAccount(d, account(), "manual");

  assertEquals(result.status, "timeout");
  assert(store.logs.some((l) => l.level === "warn" && l.message.includes("quota budget exhausted")));
  assertEquals(store.finished.at(-1)?.patch.status, "timeout");
});

Deno.test("syncAccount: unusable token is a failure with an error log", async () => {
  const store = new FakeStore();
  const d = deps(store, makeAdapter(), {
    resolveAccessToken: async () => {
      throw new NoUsableTokenError("stored access token could not be decrypted");
    },
  });
  const result = await syncAccount(d, account(), "manual");

  assertEquals(result.status, "failed");
  assertEquals(store.videoUpserts.length, 0);
  assert(store.logs.some((l) => l.level === "error" && l.message.includes("token unusable")));
});

Deno.test("syncAccount: refreshed token is re-encrypted and persisted, never stored plaintext", async () => {
  const store = new FakeStore();
  const d = deps(store, makeAdapter(), {
    resolveAccessToken: async () => ({
      accessToken: "fresh",
      patch: { encrypted_access_token: "v1.enc.enc", token_expires_at: "2026-11-16T10:00:00Z" },
    }),
  });
  await syncAccount(d, account(), "scheduled");

  assertEquals(store.tokenUpdates.length, 1);
  assertEquals(store.tokenUpdates[0].encrypted_access_token, "v1.enc.enc");
  assert(!String(store.tokenUpdates[0].encrypted_access_token).includes("fresh"));
});

Deno.test("syncAccount: video cursor is persisted for incremental resumption", async () => {
  const store = new FakeStore();
  const adapter = makeAdapter({ videoNextCursor: "NEXT" });
  await syncAccount(deps(store, adapter), account(), "manual");

  const cursorWrite = store.setCursorCalls.find((c) => c.resource === "videos");
  assertEquals(cursorWrite?.cursor, "NEXT");
});

Deno.test("syncAccount: comments are capped per run (bounded batches)", async () => {
  const store = new FakeStore();
  const d = deps(store, makeAdapter({ videos: 5, commentsPerVideo: 10 }));
  d.batch.maxCommentsPerAccount = 12;
  d.batch.maxVideosPerAccount = 5;
  await syncAccount(d, account(), "manual");

  assert(store.commentUpserts.length <= 12);
});

Deno.test("syncAll: only syncs up to maxAccountsPerRun accounts", async () => {
  const store = new FakeStore();
  store.accounts = [
    account({ id: "a1" }),
    account({ id: "a2" }),
    account({ id: "a3" }),
    account({ id: "a4" }),
  ];
  const d = deps(store, makeAdapter());
  d.batch.maxAccountsPerRun = 2;
  const results = await syncAll(d, { trigger: "scheduled" });

  assertEquals(results.length, 2);
});

// ── Adapter (youtube.ts) unit tests ────────────────────────────

Deno.test("parseIsoDuration converts ISO-8601 durations to seconds", () => {
  assertEquals(parseIsoDuration("PT1H2M3S"), 3723);
  assertEquals(parseIsoDuration("PT45S"), 45);
  assertEquals(parseIsoDuration("P1DT1H"), 90000);
  assertEquals(parseIsoDuration("not-a-duration"), null);
  assertEquals(parseIsoDuration(123), null);
});

Deno.test("toIngestedComment maps a commentThreads resource", () => {
  const mapped = toIngestedComment({
    id: "thread-1",
    snippet: {
      totalReplyCount: 3,
      topLevelComment: {
        id: "top-1",
        snippet: {
          authorDisplayName: "Dana",
          authorChannelId: { value: "chan-9" },
          textDisplay: "great video",
          likeCount: 7,
          publishedAt: "2026-11-01T00:00:00Z",
          updatedAt: "2026-11-02T00:00:00Z",
        },
      },
    },
  });
  assertEquals(mapped?.platformCommentId, "top-1");
  assertEquals(mapped?.replyCount, 3);
  assertEquals(mapped?.authorChannelId, "chan-9");
  assertEquals(mapped?.text, "great video");
});

Deno.test("extractReplies links replies to their parent comment", () => {
  const replies = extractReplies({
    snippet: { topLevelComment: { id: "top-1" } },
    replies: {
      comments: [
        { id: "r1", snippet: { authorDisplayName: "X", textDisplay: "reply" } },
      ],
    },
  });
  assertEquals(replies.length, 1);
  assertEquals(replies[0].parentPlatformCommentId, "top-1");
  assertEquals(replies[0].platformCommentId, "r1");
});

Deno.test("youtubeAdapter ingests embedded replies without a comments.list call", async () => {
  const original = globalThis.fetch;
  const called: string[] = [];
  globalThis.fetch = ((input: string | URL) => {
    const url = String(input);
    called.push(url);
    if (url.includes("/commentThreads")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                snippet: {
                  totalReplyCount: 1,
                  topLevelComment: {
                    id: "top-1",
                    snippet: { authorDisplayName: "Dana", textDisplay: "great video", likeCount: 3 },
                  },
                },
                // Replies arrive inline in the SAME response (no comments.list).
                replies: {
                  comments: [
                    { id: "reply-1", snippet: { authorDisplayName: "Sam", textDisplay: "agreed" } },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      );
    }
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as typeof fetch;

  try {
    const charged: string[] = [];
    const ctx = {
      account: { connectedAccountId: "acc-1", workspaceId: "ws-1", platformAccountId: "UC123" },
      accessToken: "tok",
      limit: 10,
      pageSize: 5,
      charge: (endpoint: string) => {
        charged.push(endpoint);
      },
    };
    const page = await youtubeAdapter.fetchComments(ctx, { platformVideoId: "v1" }, { cursor: null });

    // Both the top-level comment and its embedded reply are returned.
    assertEquals(page.items.map((c) => c.platformCommentId).sort(), ["reply-1", "top-1"]);
    const reply = page.items.find((c) => c.platformCommentId === "reply-1");
    assertEquals(reply?.parentPlatformCommentId, "top-1");
    // Exactly one API call (commentThreads.list) — no comments.list, no extra units.
    assertEquals(charged, ["commentThreads.list"]);
    assertEquals(called.length, 1);
    assert(called.every((u) => !u.includes("/comments")));
  } finally {
    globalThis.fetch = original;
  }
});

Deno.test("youtubeAdapter dedupes reply ids repeated within one commentThreads page", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string | URL) => {
    if (String(input).includes("/commentThreads")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                snippet: {
                  totalReplyCount: 2,
                  topLevelComment: { id: "top-1", snippet: { textDisplay: "hi" } },
                },
                replies: {
                  comments: [
                    { id: "reply-1", snippet: { textDisplay: "once" } },
                    { id: "reply-1", snippet: { textDisplay: "again" } },
                    // A reply whose id collides with the top-level comment.
                    { id: "top-1", snippet: { textDisplay: "dup" } },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        ),
      );
    }
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as typeof fetch;

  try {
    const ctx = {
      account: { connectedAccountId: "acc-1", workspaceId: "ws-1", platformAccountId: "UC123" },
      accessToken: "tok",
      limit: 10,
      pageSize: 5,
      charge: () => {},
    };
    const page = await youtubeAdapter.fetchComments(ctx, { platformVideoId: "v1" }, { cursor: null });

    // Unique by platform comment id: top-1 + reply-1 only.
    assertEquals(page.items.map((c) => c.platformCommentId).sort(), ["reply-1", "top-1"]);
  } finally {
    globalThis.fetch = original;
  }
});

Deno.test("youtubeAdapter never uses the expensive search.list endpoint", async () => {
  const { youtubeAdapter } = await import("../supabase/functions/_shared/youtube.ts");
  const called: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string | URL) => {
    const url = String(input);
    called.push(url);
    if (url.includes("/channels")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [{ contentDetails: { relatedPlaylists: { uploads: "UU123" } } }],
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes("/playlistItems")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                snippet: { title: "t", publishedAt: "2026-11-01T00:00:00Z" },
                contentDetails: { videoId: "v1", videoPublishedAt: "2026-11-01T00:00:00Z" },
              },
            ],
          }),
          { status: 200 },
        ),
      );
    }
    if (url.includes("/videos")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({ items: [{ id: "v1", statistics: { viewCount: "5" } }] }),
          { status: 200 },
        ),
      );
    }
    if (url.includes("/commentThreads")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                snippet: { totalReplyCount: 0, topLevelComment: { id: "c1", snippet: { textDisplay: "hi" } } },
              },
            ],
          }),
          { status: 200 },
        ),
      );
    }
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as typeof fetch;

  try {
    const charged: string[] = [];
    const ctx = {
      account: { connectedAccountId: "acc-1", workspaceId: "ws-1", platformAccountId: "UC123" },
      accessToken: "tok",
      limit: 10,
      pageSize: 5,
      charge: (endpoint: string) => {
        charged.push(endpoint);
      },
    };
    const pages = await youtubeAdapter.fetchVideos(ctx, { cursor: null });
    assertEquals(pages.items[0].platformVideoId, "v1");
    await youtubeAdapter.fetchComments(ctx, { platformVideoId: "v1" }, { cursor: null });

    assert(called.every((u) => !u.includes("/search")));
    assertEquals(charged, [
      "channels.list",
      "playlistItems.list",
      "videos.list",
      "commentThreads.list",
    ]);
  } finally {
    globalThis.fetch = original;
  }
});

// ── Stale run recovery ─────────────────────────────────────────

const FIXED_NOW = new Date("2026-11-19T12:00:00Z");

Deno.test("syncAccount: a stale running run is reclaimed and the sync proceeds", async () => {
  const store = new FakeStore();
  store.overlap = true;
  store.staleRunId = "run-crashed";
  const result = await syncAccount(
    deps(store, makeAdapter(), { now: () => FIXED_NOW }),
    account(),
    "scheduled",
  );

  assertEquals(result.status, "succeeded");
  assertEquals(store.reclaimCalls.length, 1);
  // Only runs started more than 30 minutes ago are eligible.
  assertEquals(store.reclaimCalls[0].startedBefore, "2026-11-19T11:30:00.000Z");
  assert(store.logs.some((l) => l.level === "warn" && l.message.includes("stale running ingestion run reclaimed")));
});

Deno.test("syncAccount: an active (non-stale) run is never reclaimed — duplicate is skipped", async () => {
  const store = new FakeStore();
  store.overlap = true; // staleRunId null → the blocking run is recent
  const result = await syncAccount(deps(store, makeAdapter()), account(), "scheduled");

  assertEquals(result.status, "skipped");
  assertEquals(result.reason, "overlap");
  assertEquals(store.reclaimCalls.length, 1);
  assertEquals(store.videoUpserts.length, 0);
  assertEquals(store.usage.length, 0);
});

Deno.test("syncAccount: a failing stale-run check is treated as overlap (fail safe)", async () => {
  const store = new FakeStore();
  store.overlap = true;
  store.reclaimStaleRun = async () => {
    throw new Error("db down");
  };
  const result = await syncAccount(deps(store, makeAdapter()), account(), "scheduled");
  assertEquals(result.status, "skipped");
  assertEquals(result.reason, "overlap");
});

// ── Comments disabled ──────────────────────────────────────────

Deno.test("syncAccount: comments disabled on one video skips only that video", async () => {
  const store = new FakeStore();
  const base = makeAdapter({ videos: 2, commentsPerVideo: 2 });
  const adapter: PlatformAdapter = {
    ...base,
    async fetchComments(ctx, video, page) {
      if (video.platformVideoId === "pv-first-0") {
        ctx.charge("commentThreads.list");
        throw new CommentsDisabledError(video.platformVideoId);
      }
      return await base.fetchComments(ctx, video, page);
    },
  };
  const result = await syncAccount(deps(store, adapter), account(), "manual");

  assertEquals(result.status, "succeeded");
  assertEquals(result.commentsDisabledVideos, 1);
  assertEquals(store.videoUpserts.length, 2);
  assert(store.commentUpserts.every((c) => c.platformCommentId.startsWith("pv-first-1")));
  assertEquals(store.commentUpserts.length, 2);
  assert(store.logs.some((l) => l.level === "info" && l.message.includes("comments disabled")));
});

Deno.test("syncAccount: other comment API errors still fail the run", async () => {
  const store = new FakeStore();
  const adapter: PlatformAdapter = {
    ...makeAdapter(),
    async fetchComments(ctx) {
      ctx.charge("commentThreads.list");
      throw new YouTubeApiError("commentThreads", 403, ["forbidden"]);
    },
  };
  const result = await syncAccount(deps(store, adapter), account(), "manual");
  assertEquals(result.status, "failed");
  assertEquals(store.finished.at(-1)?.patch.status, "failed");
});

// ── Platform quota exhaustion ──────────────────────────────────

Deno.test("syncAccount: platform quota mid-comments pauses as timeout and keeps progress", async () => {
  const store = new FakeStore();
  const base = makeAdapter({ videos: 2 });
  const adapter: PlatformAdapter = {
    ...base,
    async fetchComments(ctx, video, page) {
      if (video.platformVideoId === "pv-first-1") {
        ctx.charge("commentThreads.list");
        throw new QuotaExhaustedError("YouTube API quota exceeded", "platform");
      }
      return await base.fetchComments(ctx, video, page);
    },
  };
  const result = await syncAccount(deps(store, adapter), account(), "scheduled");

  assertEquals(result.status, "timeout");
  assertEquals(result.reason, "platform_quota");
  assertEquals(store.videoUpserts.length, 2);
  assertEquals(store.commentUpserts.length, 1); // first video's comment persisted
  assertEquals(result.commentsUpserted, 1);
  const patch = store.finished.at(-1)?.patch;
  assertEquals(patch?.status, "timeout");
  assertEquals(patch?.units_used, result.unitsUsed);
  assertEquals(usageUnits(store), result.unitsUsed);
  assert(store.logs.some((l) => l.level === "warn" && l.message.includes("YouTube API quota exceeded")));
  assertEquals(store.markSyncedCalls.length, 0);
});

Deno.test("syncAccount: platform quota during video listing keeps the resume cursor", async () => {
  const store = new FakeStore();
  store.cursors.set("acc-1:videos", "PREV");
  const adapter: PlatformAdapter = {
    ...makeAdapter(),
    async fetchVideos(ctx) {
      ctx.charge("playlistItems.list");
      throw new QuotaExhaustedError("YouTube API quota exceeded", "platform");
    },
  };
  const result = await syncAccount(deps(store, adapter), account(), "scheduled");

  assertEquals(result.status, "timeout");
  assertEquals(result.reason, "platform_quota");
  assertEquals(store.setCursorCalls.find((c) => c.resource === "videos")?.cursor, "PREV");
  assertEquals(usageUnits(store), 1);
});

Deno.test("syncAll: stops the sweep once the platform reports quota exceeded", async () => {
  const store = new FakeStore();
  store.accounts = [account({ id: "a1" }), account({ id: "a2" }), account({ id: "a3" })];
  const adapter: PlatformAdapter = {
    ...makeAdapter(),
    async fetchVideos() {
      throw new QuotaExhaustedError("YouTube API quota exceeded", "platform");
    },
  };
  const results = await syncAll(deps(store, adapter), { trigger: "scheduled" });
  assertEquals(results.length, 1);
  assertEquals(results[0].reason, "platform_quota");
});

Deno.test("syncAccount: per-run budget exhaustion still records the units spent", async () => {
  const store = new FakeStore();
  const d = deps(store, makeAdapter());
  d.quota.maxUnitsPerRun = 1;
  const result = await syncAccount(d, account(), "manual");
  assertEquals(result.status, "timeout");
  assertEquals(result.reason, "quota_budget");
  assertEquals(usageUnits(store), 1);
});

// ── Usage accounting on failure ────────────────────────────────

Deno.test("syncAccount: units spent before a failure are recorded exactly once", async () => {
  const store = new FakeStore();
  const adapter: PlatformAdapter = {
    ...makeAdapter(),
    async fetchComments(ctx) {
      ctx.charge("commentThreads.list");
      throw new Error("network reset");
    },
  };
  const result = await syncAccount(deps(store, adapter), account(), "manual");

  assertEquals(result.status, "failed");
  assertEquals(result.unitsUsed, 3);
  assertEquals(usageUnits(store), 3);
  assertEquals(store.usage.length, 3); // one row per endpoint, no duplicates
  assertEquals(store.finished.at(-1)?.patch.units_used, 3);
});

Deno.test("syncAccount: a failure after usage was flushed does not double count", async () => {
  const store = new FakeStore();
  store.markSyncedError = new Error("write failed");
  const result = await syncAccount(deps(store, makeAdapter()), account(), "manual");

  assertEquals(result.status, "failed");
  assertEquals(usageUnits(store), 3);
  assertEquals(store.usage.length, 3);
});

Deno.test("syncAccount: success records the account's last sync time", async () => {
  const store = new FakeStore();
  await syncAccount(deps(store, makeAdapter(), { now: () => FIXED_NOW }), account(), "scheduled");
  assertEquals(store.markSyncedCalls, [{ accountId: "acc-1", syncedAt: FIXED_NOW.toISOString() }]);
});

// ── Scheduler fairness ─────────────────────────────────────────

Deno.test("orderAccountsForScheduling: never-attempted first, then oldest attempt", () => {
  const accounts = ["a1", "a2", "a3", "a4"].map((id) => account({ id }));
  const attempts = new Map([
    ["a1", "2026-11-19T03:00:00Z"],
    ["a2", "2026-11-19T01:00:00Z"],
    ["a4", "2026-11-19T02:00:00Z"],
  ]);
  const picked = orderAccountsForScheduling(accounts, attempts, 3).map((a) => a.id);
  assertEquals(picked, ["a3", "a2", "a4"]);
});

Deno.test("orderAccountsForScheduling: repeated sweeps rotate through every account", () => {
  const accounts = ["a1", "a2", "a3", "a4", "a5"].map((id) => account({ id }));
  const attempts = new Map<string, string>();
  const seen = new Set<string>();
  let clock = Date.parse("2026-11-19T00:00:00Z");
  for (let sweep = 0; sweep < 2; sweep++) {
    for (const a of orderAccountsForScheduling(accounts, attempts, 3)) {
      seen.add(a.id);
      // Any outcome (even failure) writes an ingestion_runs row → new attempt.
      attempts.set(a.id, new Date((clock += 60_000)).toISOString());
    }
  }
  assertEquals(seen.size, 5);
});

// ── YouTube error classification ───────────────────────────────

function mockFetchStatus(status: number, reasons: string[]) {
  const original = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve(
      new Response(
        JSON.stringify({ error: { code: status, errors: reasons.map((reason) => ({ reason })) } }),
        { status },
      ),
    )) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

const ytCtx = {
  account: { connectedAccountId: "acc-1", workspaceId: "ws-1", platformAccountId: "UC123" },
  accessToken: "secret-access-token",
  limit: 10,
  pageSize: 5,
  charge: () => {},
};

Deno.test("youtubeAdapter: 403 commentsDisabled maps to CommentsDisabledError", async () => {
  const restore = mockFetchStatus(403, ["commentsDisabled"]);
  try {
    await assertRejects(
      () => youtubeAdapter.fetchComments(ytCtx, { platformVideoId: "v1" }, { cursor: null }),
      CommentsDisabledError,
    );
  } finally {
    restore();
  }
});

Deno.test("youtubeAdapter: 403 quotaExceeded maps to a platform QuotaExhaustedError", async () => {
  const restore = mockFetchStatus(403, ["quotaExceeded"]);
  try {
    const err = await assertRejects(
      () => youtubeAdapter.fetchComments(ytCtx, { platformVideoId: "v1" }, { cursor: null }),
      QuotaExhaustedError,
    );
    assertEquals(err.source, "platform");
  } finally {
    restore();
  }
});

Deno.test("youtubeAdapter: other 403s and 401s stay generic errors without the token", async () => {
  for (const [status, reasons] of [[403, ["forbidden"]], [401, ["authError"]]] as const) {
    const restore = mockFetchStatus(status, [...reasons]);
    try {
      const err = await assertRejects(
        () => youtubeAdapter.fetchComments(ytCtx, { platformVideoId: "v1" }, { cursor: null }),
        YouTubeApiError,
      );
      assert(!(err instanceof CommentsDisabledError));
      assertEquals(err.status, status);
      assert(!err.message.includes("secret-access-token"));
    } finally {
      restore();
    }
  }
});
