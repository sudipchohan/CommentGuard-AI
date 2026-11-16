// Ingestion pipeline.
//
// Platform-agnostic orchestration: overlap guard, incremental cursors, quota
// budgeting/accounting, idempotent upserts and failure logging. All side
// effects go through the injected `Store` and the platform adapter, so the
// whole flow is unit-testable without a database or network.
import type {
  AdapterContext,
  PlatformAdapter,
} from "./platform.ts";
import { QuotaExhaustedError } from "./platform.ts";
import type {
  AccountRow,
  CommentUpsert,
  Store,
  VideoUpsert,
} from "./db.ts";
import type { ResolvedToken, TokenRow } from "./google.ts";
import { NoUsableTokenError } from "./google.ts";
import type { BatchConfig, QuotaConfig } from "./config.ts";
import { platformUnitCost } from "./config.ts";

export interface IngestDeps {
  store: Store;
  quota: QuotaConfig;
  batch: BatchConfig;
  adapters: Record<string, PlatformAdapter>;
  resolveAccessToken: (row: TokenRow) => Promise<ResolvedToken>;
  now?: () => Date;
  log?: (line: string) => void;
}

export interface AccountSyncResult {
  accountId: string;
  status: "succeeded" | "failed" | "skipped" | "timeout";
  videosUpserted: number;
  commentsUpserted: number;
  unitsUsed: number;
  reason?: string;
}

function utcDate(now: Date): string {
  return now.toISOString().slice(0, 10);
}

// Accumulates API spend for one run: per-endpoint call/unit counters plus the
// live budget check that adapters trigger through `charge`.
class UsageMeter {
  readonly byEndpoint = new Map<string, { calls: number; units: number }>();
  used = 0;

  constructor(private readonly budget: number) {}

  charge = (endpoint: string, count = 1): void => {
    const cost = platformUnitCost(endpoint) * count;
    if (this.used + cost > this.budget) {
      throw new QuotaExhaustedError();
    }
    const entry = this.byEndpoint.get(endpoint) ?? { calls: 0, units: 0 };
    entry.calls += count;
    entry.units += cost;
    this.byEndpoint.set(endpoint, entry);
    this.used += cost;
  };

  flush(
    store: Store,
    account: AccountRow,
    platform: string,
    usageDate: string,
  ): Promise<void[]> {
    const writes: Promise<void>[] = [];
    for (const [endpoint, counters] of this.byEndpoint) {
      writes.push(
        store.addUsage({
          workspaceId: account.workspace_id,
          connectedAccountId: account.id,
          userId: account.user_id,
          platform,
          endpoint,
          calls: counters.calls,
          units: counters.units,
          usageDate,
        }),
      );
    }
    return Promise.all(writes);
  }
}

// Syncs a single connected account. Never throws: every outcome is recorded on
// the ingestion run and in the logs.
export async function syncAccount(
  deps: IngestDeps,
  account: AccountRow,
  trigger: string,
): Promise<AccountSyncResult> {
  const now = (deps.now ?? (() => new Date()))();
  const usageDate = utcDate(now);
  const platform = account.platform || "YouTube";
  const log = deps.log ?? (() => {});

  const started = await deps.store.startRun({
    workspaceId: account.workspace_id,
    connectedAccountId: account.id,
    platform,
    trigger,
  });

  if (!started.acquired || !started.id) {
    await deps.store.log(
      null,
      "info",
      "ingestion skipped: another run is already active for this account",
      { trigger },
      { workspaceId: account.workspace_id, connectedAccountId: account.id },
    );
    return {
      accountId: account.id,
      status: "skipped",
      videosUpserted: 0,
      commentsUpserted: 0,
      unitsUsed: 0,
      reason: "overlap",
    };
  }

  const runId = started.id;

  try {
    // Quota headroom check before spending anything.
    const usedToday = await deps.store.dailyUnits(account.workspace_id, usageDate);
    const remaining = deps.quota.dailyUnits - deps.quota.reserveUnits - usedToday;
    if (remaining <= 0) {
      await deps.store.log(runId, "warn", "ingestion skipped: daily quota reserve reached", {
        usedToday,
        dailyUnits: deps.quota.dailyUnits,
        reserveUnits: deps.quota.reserveUnits,
      }, { workspaceId: account.workspace_id, connectedAccountId: account.id });
      await deps.store.finishRun(runId, { status: "skipped", error_message: "quota reserve reached" });
      return {
        accountId: account.id,
        status: "skipped",
        videosUpserted: 0,
        commentsUpserted: 0,
        unitsUsed: 0,
        reason: "quota_reserve",
      };
    }

    const budget = Math.min(remaining, deps.quota.maxUnitsPerRun);
    const meter = new UsageMeter(budget);

    // Resolve a usable access token (decrypt or refresh + re-encrypt).
    const token = await deps.resolveAccessToken({
      encrypted_access_token: account.encrypted_access_token,
      encrypted_refresh_token: account.encrypted_refresh_token,
      token_expires_at: account.token_expires_at,
    });
    if (token.patch) {
      await deps.store.updateAccountToken(account.id, token.patch);
      await deps.store.log(runId, "info", "access token refreshed", undefined, {
        workspaceId: account.workspace_id,
        connectedAccountId: account.id,
      });
    }

    const adapter = deps.adapters[platform];
    if (!adapter) {
      throw new Error(`no ingestion adapter registered for platform ${platform}`);
    }

    const ctx: AdapterContext = {
      account: {
        connectedAccountId: account.id,
        workspaceId: account.workspace_id,
        platformAccountId: account.channel_id ?? "",
      },
      accessToken: token.accessToken,
      limit: deps.batch.maxVideosPerAccount,
      pageSize: deps.batch.pageSize,
      charge: meter.charge,
    };

    let videosSeen = 0;
    let videosUpserted = 0;
    let commentsSeen = 0;
    let commentsUpserted = 0;

    // ── Videos ────────────────────────────────────────────────
    let videoCursor: string | null = await deps.store.getCursor(account.id, "videos");
    const videoRows: VideoUpsert[] = [];
    while (videoRows.length < deps.batch.maxVideosPerAccount) {
      const page = await adapter.fetchVideos(ctx, { cursor: videoCursor });
      videosSeen += page.items.length;
      for (const v of page.items) {
        if (videoRows.length >= deps.batch.maxVideosPerAccount) break;
        videoRows.push({
          workspaceId: account.workspace_id,
          connectedAccountId: account.id,
          platform: adapter.platform,
          platformVideoId: v.platformVideoId,
          title: v.title,
          description: v.description,
          thumbnailUrl: v.thumbnailUrl,
          publishedAt: v.publishedAt,
          durationSeconds: v.durationSeconds,
          viewCount: v.viewCount,
          likeCount: v.likeCount,
          commentCount: v.commentCount,
          raw: v.raw,
        });
      }
      videoCursor = page.nextCursor;
      if (!page.nextCursor) break;
    }

    const videoIdByPlatform = await deps.store.upsertVideos(videoRows);
    videosUpserted = videoIdByPlatform.size;
    await deps.store.setCursor(account.id, account.workspace_id, "videos", videoCursor);

    // ── Comments (newest per video, bounded, idempotent) ──────
    const commentRows: CommentUpsert[] = [];
    for (const video of videoRows) {
      if (commentRows.length >= deps.batch.maxCommentsPerAccount) break;
      const videoId = videoIdByPlatform.get(video.platformVideoId) ?? null;
      const perVideoCap = Math.min(
        deps.batch.maxCommentsPerVideo,
        deps.batch.maxCommentsPerAccount - commentRows.length,
      );
      let commentCursor: string | null = null;
      let fetchedForVideo = 0;
      while (fetchedForVideo < perVideoCap) {
        const page = await adapter.fetchComments(
          ctx,
          { platformVideoId: video.platformVideoId },
          { cursor: commentCursor },
        );
        commentsSeen += page.items.length;
        for (const c of page.items) {
          if (fetchedForVideo >= perVideoCap) break;
          commentRows.push({
            workspaceId: account.workspace_id,
            connectedAccountId: account.id,
            videoId,
            platform: adapter.platform,
            platformCommentId: c.platformCommentId,
            parentPlatformCommentId: c.parentPlatformCommentId,
            authorName: c.authorName,
            authorChannelId: c.authorChannelId,
            text: c.text,
            likeCount: c.likeCount,
            replyCount: c.replyCount,
            publishedAt: c.publishedAt,
            updatedAt: c.updatedAt,
            raw: c.raw,
          });
          fetchedForVideo += 1;
        }
        commentCursor = page.nextCursor;
        if (!page.nextCursor || page.items.length === 0) break;
      }
    }

    commentsUpserted = await deps.store.upsertComments(commentRows);

    await meter.flush(deps.store, account, platform, usageDate);
    await deps.store.finishRun(runId, {
      status: "succeeded",
      videos_seen: videosSeen,
      videos_upserted: videosUpserted,
      comments_seen: commentsSeen,
      comments_upserted: commentsUpserted,
      units_used: meter.used,
    });
    log(
      `ingestion succeeded for account ${account.id}: ` +
        `${videosUpserted} videos, ${commentsUpserted} comments, ${meter.used} units`,
    );
    return {
      accountId: account.id,
      status: "succeeded",
      videosUpserted,
      commentsUpserted,
      unitsUsed: meter.used,
    };
  } catch (err) {
    const isQuota = err instanceof QuotaExhaustedError;
    const isToken = err instanceof NoUsableTokenError;
    const message = err instanceof Error ? err.message : String(err);
    const status = isQuota ? "timeout" : "failed";

    // Persist whatever budget was consumed before the failure, best effort.
    await deps.store.finishRun(runId, {
      status,
      error_message: message.slice(0, 500),
    });
    await deps.store.log(
      runId,
      isQuota ? "warn" : "error",
      isQuota
        ? "ingestion stopped: quota budget exhausted"
        : isToken
        ? "ingestion failed: token unusable"
        : "ingestion failed",
      { error: message.slice(0, 300) },
      { workspaceId: account.workspace_id, connectedAccountId: account.id },
    );
    log(`ingestion ${status} for account ${account.id}: ${message}`);
    return {
      accountId: account.id,
      status,
      videosUpserted: 0,
      commentsUpserted: 0,
      unitsUsed: 0,
      reason: message,
    };
  }
}

// Scheduled/user-triggered sweep: syncs up to `maxAccountsPerRun` due accounts.
export async function syncAll(
  deps: IngestDeps,
  opts: { trigger: string; accountIds?: string[] },
): Promise<AccountSyncResult[]> {
  let accounts: AccountRow[];
  if (opts.accountIds && opts.accountIds.length > 0) {
    accounts = [];
    for (const id of opts.accountIds) {
      const account = await deps.store.getAccount(id);
      if (account) accounts.push(account);
    }
  } else {
    accounts = await deps.store.listSyncableAccounts(deps.batch.maxAccountsPerRun);
  }

  const results: AccountSyncResult[] = [];
  for (const account of accounts) {
    results.push(await syncAccount(deps, account, opts.trigger));
  }
  return results;
}
