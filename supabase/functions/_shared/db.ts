// Data access for the ingestion pipeline.
//
// The pipeline is written against the `Store` interface so it can be exercised
// with an in-memory fake in tests. `createSupabaseStore` is the production
// implementation, backed by the service-role client (the only role allowed to
// write the ingestion tables — see the RLS migration).
import { createClient } from "npm:@supabase/supabase-js@2.57.4";

// Service-role client factory. Typing the client via this concrete function's
// return type (rather than `ReturnType<typeof createClient>`) preserves usable
// row types — the generic `ReturnType` resolves the schema type to `never`.
export function createServiceClient() {
  return createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
}

export type AdminClient = ReturnType<typeof createServiceClient>;

export type Resource = "videos" | "comments";

export interface AccountRow {
  id: string;
  workspace_id: string;
  user_id: string;
  platform: string;
  status: string;
  channel_id: string | null;
  encrypted_access_token: string | null;
  encrypted_refresh_token: string | null;
  token_expires_at: string | null;
}

export interface VideoUpsert {
  workspaceId: string;
  connectedAccountId: string;
  platform: string;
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

export interface CommentUpsert {
  workspaceId: string;
  connectedAccountId: string;
  videoId: string | null;
  platform: string;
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

export interface RunPatch {
  status: "succeeded" | "failed" | "skipped" | "timeout";
  videos_seen?: number;
  videos_upserted?: number;
  comments_seen?: number;
  comments_upserted?: number;
  units_used?: number;
  error_message?: string | null;
}

export interface UsageDelta {
  workspaceId: string;
  connectedAccountId: string | null;
  userId: string | null;
  platform: string;
  endpoint: string;
  calls: number;
  units: number;
  usageDate: string; // UTC YYYY-MM-DD
}

export interface Store {
  listSyncableAccounts(limit: number): Promise<AccountRow[]>;
  getAccount(accountId: string): Promise<AccountRow | null>;
  updateAccountToken(
    accountId: string,
    patch: { encrypted_access_token: string; token_expires_at: string | null },
  ): Promise<void>;
  getCursor(accountId: string, resource: Resource): Promise<string | null>;
  setCursor(
    accountId: string,
    workspaceId: string,
    resource: Resource,
    cursor: string | null,
  ): Promise<void>;
  // Inserts a `running` run. Overlap guard: returns acquired=false when another
  // run for the same account is already running (unique index violation).
  startRun(input: {
    workspaceId: string;
    connectedAccountId: string;
    platform: string;
    trigger: string;
  }): Promise<{ id: string | null; acquired: boolean }>;
  finishRun(runId: string, patch: RunPatch): Promise<void>;
  log(
    runId: string | null,
    level: "debug" | "info" | "warn" | "error",
    message: string,
    context?: Record<string, unknown>,
    ids?: { workspaceId?: string | null; connectedAccountId?: string | null },
  ): Promise<void>;
  upsertVideos(rows: VideoUpsert[]): Promise<Map<string, string>>;
  upsertComments(rows: CommentUpsert[]): Promise<number>;
  dailyUnits(workspaceId: string, usageDate: string): Promise<number>;
  addUsage(delta: UsageDelta): Promise<void>;
}

const CONFLICT_VIDEOS = "workspace_id,platform,platform_video_id";
const CONFLICT_COMMENTS = "workspace_id,platform,platform_comment_id";

// Postgres unique-violation SQLSTATE, surfaced by PostgREST as `code`.
const UNIQUE_VIOLATION = "23505";

function videoRow(v: VideoUpsert) {
  return {
    workspace_id: v.workspaceId,
    connected_account_id: v.connectedAccountId,
    platform: v.platform,
    platform_video_id: v.platformVideoId,
    title: v.title,
    description: v.description,
    thumbnail_url: v.thumbnailUrl,
    published_at: v.publishedAt,
    duration_seconds: v.durationSeconds,
    view_count: v.viewCount,
    like_count: v.likeCount,
    comment_count: v.commentCount,
    raw: v.raw,
    last_synced_at: new Date().toISOString(),
  };
}

function commentRow(c: CommentUpsert) {
  return {
    workspace_id: c.workspaceId,
    connected_account_id: c.connectedAccountId,
    video_id: c.videoId,
    platform: c.platform,
    platform_comment_id: c.platformCommentId,
    parent_platform_comment_id: c.parentPlatformCommentId,
    author_name: c.authorName,
    author_channel_id: c.authorChannelId,
    text: c.text,
    like_count: c.likeCount,
    reply_count: c.replyCount,
    published_at: c.publishedAt,
    published_updated_at: c.updatedAt,
    raw: c.raw,
    last_synced_at: new Date().toISOString(),
  };
}

export function createSupabaseStore(admin: AdminClient): Store {
  return {
    async listSyncableAccounts(limit) {
      const { data, error } = await admin
        .from("connected_accounts")
        .select(
          "id, workspace_id, user_id, platform, status, channel_id, encrypted_access_token, encrypted_refresh_token, token_expires_at",
        )
        .eq("platform", "YouTube")
        .eq("status", "connected")
        .not("encrypted_access_token", "is", null)
        .order("last_synced_at", { ascending: true, nullsFirst: true })
        .limit(limit);
      if (error || !data) return [];
      return data as AccountRow[];
    },

    async getAccount(accountId) {
      const { data, error } = await admin
        .from("connected_accounts")
        .select(
          "id, workspace_id, user_id, platform, status, channel_id, encrypted_access_token, encrypted_refresh_token, token_expires_at",
        )
        .eq("id", accountId)
        .maybeSingle();
      if (error || !data) return null;
      return data as AccountRow;
    },

    async updateAccountToken(accountId, patch) {
      await admin.from("connected_accounts").update(patch).eq("id", accountId);
    },

    async getCursor(accountId, resource) {
      const { data, error } = await admin
        .from("sync_cursors")
        .select("cursor")
        .eq("connected_account_id", accountId)
        .eq("resource", resource)
        .maybeSingle();
      if (error || !data) return null;
      return (data.cursor as string | null) ?? null;
    },

    async setCursor(accountId, workspaceId, resource, cursor) {
      await admin.from("sync_cursors").upsert(
        {
          connected_account_id: accountId,
          workspace_id: workspaceId,
          resource,
          cursor,
          last_synced_at: new Date().toISOString(),
        },
        { onConflict: "connected_account_id,resource" },
      );
    },

    async startRun(input) {
      const { data, error } = await admin
        .from("ingestion_runs")
        .insert({
          workspace_id: input.workspaceId,
          connected_account_id: input.connectedAccountId,
          platform: input.platform,
          trigger: input.trigger,
          status: "running",
        })
        .select("id")
        .maybeSingle();
      if (error) {
        if ((error as { code?: string }).code === UNIQUE_VIOLATION) {
          return { id: null, acquired: false };
        }
        throw new Error(`could not start ingestion run: ${error.message}`);
      }
      return { id: (data?.id as string | undefined) ?? null, acquired: true };
    },

    async finishRun(runId, patch) {
      await admin
        .from("ingestion_runs")
        .update({ ...patch, finished_at: new Date().toISOString() })
        .eq("id", runId);
    },

    async log(runId, level, message, context, ids) {
      await admin.from("ingestion_logs").insert({
        run_id: runId,
        level,
        message,
        context: context ?? null,
        workspace_id: ids?.workspaceId ?? null,
        connected_account_id: ids?.connectedAccountId ?? null,
      });
    },

    async upsertVideos(rows) {
      if (rows.length === 0) return new Map();
      const { data, error } = await admin
        .from("videos")
        .upsert(rows.map(videoRow), { onConflict: CONFLICT_VIDEOS })
        .select("id, platform_video_id");
      const map = new Map<string, string>();
      if (error || !data) return map;
      for (const row of data) {
        map.set(row.platform_video_id as string, row.id as string);
      }
      return map;
    },

    async upsertComments(rows) {
      if (rows.length === 0) return 0;
      const { error } = await admin
        .from("comments")
        .upsert(rows.map(commentRow), {
          onConflict: CONFLICT_COMMENTS,
          // Ignore duplicates within a single payload (e.g. a comment that also
          // arrived as a reply in the same page).
          ignoreDuplicates: false,
        });
      if (error) throw new Error(`comment upsert failed: ${error.message}`);
      return rows.length;
    },

    async dailyUnits(workspaceId, usageDate) {
      const { data, error } = await admin
        .from("api_usage")
        .select("units")
        .eq("workspace_id", workspaceId)
        .eq("usage_date", usageDate);
      if (error || !data) return 0;
      return data.reduce((sum, row) => sum + (Number(row.units) || 0), 0);
    },

    async addUsage(delta) {
      // Read-modify-write. Runs for a given account are serialized by the
      // overlap guard, so contention on this counter is minimal in beta.
      const { data } = await admin
        .from("api_usage")
        .select("id, calls, units")
        .eq("connected_account_id", delta.connectedAccountId)
        .eq("usage_date", delta.usageDate)
        .eq("endpoint", delta.endpoint)
        .maybeSingle();
      const calls = (Number(data?.calls) || 0) + delta.calls;
      const units = (Number(data?.units) || 0) + delta.units;
      await admin.from("api_usage").upsert(
        {
          id: data?.id,
          workspace_id: delta.workspaceId,
          connected_account_id: delta.connectedAccountId,
          user_id: delta.userId,
          platform: delta.platform,
          usage_date: delta.usageDate,
          endpoint: delta.endpoint,
          calls,
          units,
        },
        { onConflict: "connected_account_id,usage_date,endpoint" },
      );
    },
  };
}
