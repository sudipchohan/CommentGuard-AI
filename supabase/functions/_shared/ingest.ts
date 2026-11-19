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
import { CommentsDisabledError, QuotaExhaustedError } from "./platform.ts";
import type {
  AccountRow,
  CommentUpsert,
  Store,
  VideoUpsert,
} from "./db.ts";
import type { ResolvedToken, TokenRow } from "./google.ts";
import { NoUsableTokenError } from "./google.ts";
import type { BatchConfig, QuotaConfig } from "./config.ts";
import { platformUnitCost, STALE_RUN_AFTER_MS } from "./config.ts";

export interface IngestDeps {
  store: Store;
  quota: QuotaConfig;
  batch: BatchConfig;
  adapters: Record<string, PlatformAdapter>;
  resolveAccessToken: (row: TokenRow) => Promise<ResolvedToken>;
  now?: () => Date;
  log?: (line: string) => void;
  // Override for the stale-run threshold (defaults to STALE_RUN_AFTER_MS).
  staleRunAfterMs?: number;
}

export interface AccountSyncResult {
  accountId: string;
  status: "succeeded" | "failed" | "skipped" | "timeout";
  videosUpserted: number;
  commentsUpserted: number;
  unitsUsed: number;
  // overlap | quota_reserve | quota_budget | platform_quota | <error message>
  reason?: string;
  // Videos skipped because the platform reported comments are disabled.
  commentsDisabledVideos?: number;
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

// Acquires the per-account run lock. When an earlier run is still `running`
// but older than the stale threshold (a crashed invocation that never reached
// finishRun), it is reclaimed as `timeout` and acquisition is retried once.
// A run newer than the threshold is treated as genuinely active.
async function acquireRun(
  deps: IngestDeps,
  account: AccountRow,
  platform: string,
  trigger: string,
  now: Date,
): Promise<{ acquired: boolean; id: string | null }> {
  const input = {
    workspaceId: account.workspace_id,
    connectedAccountId: account.id,
    platform,
    trigger,
  };
  const first = await deps.store.startRun(input);
  if (first.acquired && first.id) return first;

  const staleAfter = deps.staleRunAfterMs ?? STALE_RUN_AFTER_MS;
  const startedBefore = new Date(now.getTime() - staleAfter).toISOString();
  let reclaimedId: string | null = null;
  try {
    reclaimedId = await deps.store.reclaimStaleRun(account.id, startedBefore);
  } catch (err) {
    await deps.store.log(
      null,
      "warn",
      "stale run check failed; treating existing run as active",
      { error: (err instanceof Error ? err.message : String(err)).slice(0, 300) },
      { workspaceId: account.workspace_id, connectedAccountId: account.id },
    );
    return first;
  }
  if (!reclaimedId) return first;

  await deps.store.log(
    reclaimedId,
    "warn",
    "stale running ingestion run reclaimed as timeout",
    { startedBefore, trigger },
    { workspaceId: account.workspace_id, connectedAccountId: account.id },
  );
  // A concurrent caller may win this retry; the unique index still guarantees
  // only one active run, so losing here is a normal overlap skip.
  return await deps.store.startRun(input);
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
  const scope = { workspaceId: account.workspace_id, connectedAccountId: account.id };

  const started = await acquireRun(deps, account, platform, trigger, now);

  if (!started.acquired || !started.id) {
    await deps.store.log(
      null,
      "info",
      "ingestion skipped: another run is already active for this account",
      { trigger },
      scope,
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

  // Usage is recorded exactly once per run, on every outcome that spent units
  // (success, quota pause, or failure). The flag is set BEFORE writing so a
  // flush that fails part-way is never retried — under-counting a failed write
  // is preferable to double-counting the units that did land.
  let meter: UsageMeter | null = null;
  let usageFlushed = false;
  const flushUsage = async () => {
    if (!meter || usageFlushed) return;
    usageFlushed = true;
    await meter.flush(deps.store, account, platform, usageDate);
  };

  let videosSeen = 0;
  let videosUpserted = 0;
  let commentsSeen = 0;
  let commentsUpserted = 0;
  let commentsDisabledVideos = 0;

  try {
    // Quota headroom check before spending anything.
    const usedToday = await deps.store.dailyUnits(account.workspace_id, usageDate);
    const remaining = deps.quota.dailyUnits - deps.quota.reserveUnits - usedToday;
    if (remaining <= 0) {
      await deps.store.log(runId, "warn", "ingestion skipped: daily quota reserve reached", {
        usedToday,
        dailyUnits: deps.quota.dailyUnits,
        reserveUnits: deps.quota.reserveUnits,
      }, scope);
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
    const runMeter = new UsageMeter(budget);
    meter = runMeter;

    // Resolve a usable access token (decrypt or refresh + re-encrypt).
    const token = await deps.resolveAccessToken({
      encrypted_access_token: account.encrypted_access_token,
      encrypted_refresh_token: account.encrypted_refresh_token,
      token_expires_at: account.token_expires_at,
    });
    if (token.patch) {
      await deps.store.updateAccountToken(account.id, token.patch);
      await deps.store.log(runId, "info", "access token refreshed", undefined, scope);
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
      charge: runMeter.charge,
    };

    // Set when our budget or the platform's quota runs out. Work collected so
    // far is still persisted and the run ends as a resumable `timeout`.
    let limitedBy: QuotaExhaustedError | null = null;

    // ── Videos ────────────────────────────────────────────────
    // `videoCursor` only advances after a page is fully consumed, so a quota
    // stop mid-listing resumes from the last good page next time.
    let videoCursor: string | null = await deps.store.getCursor(account.id, "videos");
    const videoRows: VideoUpsert[] = [];
    try {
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
    } catch (err) {
      if (!(err instanceof QuotaExhaustedError)) throw err;
      limitedBy = err;
    }

    const videoIdByPlatform = await deps.store.upsertVideos(videoRows);
    videosUpserted = videoIdByPlatform.size;
    await deps.store.setCursor(account.id, account.workspace_id, "videos", videoCursor);

    // ── Comments (newest per video, bounded, idempotent) ──────
    const commentRows: CommentUpsert[] = [];
    if (!limitedBy) {
      videoLoop: for (const video of videoRows) {
        if (commentRows.length >= deps.batch.maxCommentsPerAccount) break;
        const videoId = videoIdByPlatform.get(video.platformVideoId) ?? null;
        const perVideoCap = Math.min(
          deps.batch.maxCommentsPerVideo,
          deps.batch.maxCommentsPerAccount - commentRows.length,
        );
        let commentCursor: string | null = null;
        let fetchedForVideo = 0;
        while (fetchedForVideo < perVideoCap) {
          let page;
          try {
            page = await adapter.fetchComments(
              ctx,
              { platformVideoId: video.platformVideoId },
              { cursor: commentCursor },
            );
          } catch (err) {
            if (err instanceof CommentsDisabledError) {
              commentsDisabledVideos += 1;
              await deps.store.log(
                runId,
                "info",
                "comments disabled for video; skipped",
                { platformVideoId: video.platformVideoId },
                scope,
              );
              break;
            }
            if (err instanceof QuotaExhaustedError) {
              limitedBy = err;
              break videoLoop;
            }
            throw err;
          }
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
    }

    commentsUpserted = await deps.store.upsertComments(commentRows);

    await flushUsage();

    const counters = {
      videos_seen: videosSeen,
      videos_upserted: videosUpserted,
      comments_seen: commentsSeen,
      comments_upserted: commentsUpserted,
      units_used: runMeter.used,
    };

    if (limitedBy) {
      const platformQuota = limitedBy.source === "platform";
      const reason = platformQuota ? "platform_quota" : "quota_budget";
      const message = platformQuota
        ? "ingestion paused: YouTube API quota exceeded"
        : "ingestion stopped: quota budget exhausted";
      await deps.store.finishRun(runId, {
        status: "timeout",
        ...counters,
        error_message: platformQuota
          ? "YouTube API quota exceeded; partial progress saved"
          : "quota budget exhausted; partial progress saved",
      });
      await deps.store.log(runId, "warn", message, {
        videosUpserted,
        commentsUpserted,
        unitsUsed: runMeter.used,
      }, scope);
      log(`ingestion timeout for account ${account.id}: ${message}`);
      return {
        accountId: account.id,
        status: "timeout",
        videosUpserted,
        commentsUpserted,
        unitsUsed: runMeter.used,
        reason,
        commentsDisabledVideos,
      };
    }

    await deps.store.finishRun(runId, { status: "succeeded", ...counters });
    await deps.store.markAccountSynced(account.id, now.toISOString());
    log(
      `ingestion succeeded for account ${account.id}: ` +
        `${videosUpserted} videos, ${commentsUpserted} comments, ${runMeter.used} units`,
    );
    return {
      accountId: account.id,
      status: "succeeded",
      videosUpserted,
      commentsUpserted,
      unitsUsed: runMeter.used,
      commentsDisabledVideos,
    };
  } catch (err) {
    const isQuota = err instanceof QuotaExhaustedError;
    const isToken = err instanceof NoUsableTokenError;
    const message = err instanceof Error ? err.message : String(err);
    const status = isQuota ? "timeout" : "failed";
    const unitsUsed = meter?.used ?? 0;

    // Units already spent against the platform are real spend: record them.
    try {
      await flushUsage();
    } catch (flushErr) {
      log(
        `usage flush failed for account ${account.id}: ` +
          (flushErr instanceof Error ? flushErr.message : String(flushErr)),
      );
    }

    await deps.store.finishRun(runId, {
      status,
      videos_seen: videosSeen,
      videos_upserted: videosUpserted,
      comments_seen: commentsSeen,
      comments_upserted: commentsUpserted,
      units_used: unitsUsed,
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
      scope,
    );
    log(`ingestion ${status} for account ${account.id}: ${message}`);
    return {
      accountId: account.id,
      status,
      videosUpserted,
      commentsUpserted,
      unitsUsed,
      reason: message,
    };
  }
}

// Scheduled/user-triggered sweep: syncs up to `maxAccountsPerRun` due accounts.
// Stops early when the platform reports its project quota is spent, because
// every remaining account shares that same quota.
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

  const log = deps.log ?? (() => {});
  const results: AccountSyncResult[] = [];
  for (const account of accounts) {
    const result = await syncAccount(deps, account, opts.trigger);
    results.push(result);
    if (result.reason === "platform_quota") {
      log("sweep stopped early: YouTube API quota exceeded");
      break;
    }
  }
  return results;
}
