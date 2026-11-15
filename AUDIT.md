# CommentGuard AI — Complete SaaS Development Audit

**Repository:** `sudipchohan/CommentGuard-AI`
**Branch audited:** `trae/agent-mrTIJS` (HEAD `c5759cf`)
**Audit type:** Read-only. No files modified, no data changed, no deploy.
**Date:** 2026-11-15

> This document is the final deliverable for the audit phase. It reports what is genuinely
> finished versus what remains, then proposes a prioritized roadmap. **No implementation has
> begun and none will begin until you approve Phase 1.**

---

## 0. Executive summary

CommentGuard AI today is a **production-quality front-end with a real, hardened backend *foundation*
— but not yet a connected product.** Two vertical slices are genuinely real and working:

1. **Authentication** — real Supabase email/password sign-up, login, session persistence, and RLS-scoped data access.
2. **YouTube OAuth connection** — a real Edge Function that performs the Google OAuth flow, fetches the channel, and persists tokens **encrypted at rest with AES-256-GCM**, plus a hardened backfill migration to encrypt legacy plaintext tokens.

Everything else along the core product journey — **video retrieval, comment retrieval, real AI
classification, comment persistence, moderation persistence, analytics from real data, automation
rules, and billing** — is either **UI-only, sample-data-only, or missing**. The application looks
complete because the UI is polished, but the *data pipeline from a connected platform to a moderated
comment* is almost entirely absent.

**Bottom line:** The scaffolding is excellent and reusable. The gap is the entire middle of the
pipeline. The single highest-value workstream is: **YouTube videos → YouTube comments → persistence →
real analysis → inbox → moderation write-back.**

### Scorecard

| Layer | Status |
|---|---|
| Frontend UI / navigation | ✅ Complete (polished) |
| Auth (signup/login/session/RLS) | ✅ Real & working |
| Database schema + RLS | ✅ Real (foundation for all platforms) |
| YouTube OAuth + token encryption | ✅ Real & working |
| Connected accounts read path | 🟡 Real for YouTube, placeholders otherwise |
| Video retrieval | ❌ Missing |
| Comment retrieval | ❌ Missing |
| AI detection / classification | ❌ Simulated (no AI engine) |
| Comment inbox + moderation | 🟡 UI-only on sample data |
| Dashboard / analytics | 🟡 Sample data only |
| Automation / rules engine | ❌ Missing (marketing copy only) |
| Settings / account mgmt | 🟡 Local-only demo state |
| Billing / subscription | ❌ Placeholder pricing only |
| Tests | 🟡 64 Deno tests (OAuth + backfill); 0 frontend tests |
| Deployment config | 🟡 Partial (function deploy state; no CI/CD) |

**Legend:** ✅ working · 🟢 implemented-not-live-tested · 🟡 sample/mock or partial · 🔵 UI-only · ❌ missing · 🔴 broken/blocked

---

## Phase 1 — Repository audit (15 areas)

### 1. Frontend pages & navigation

**Real and complete.** 7 pages wired through a simple `Page` union type + local state router in
[App.tsx](file:///workspace/src/App.tsx) (no react-router; intentional and consistent).

| Page | File | Backend? |
|---|---|---|
| Landing | [LandingPage.tsx](file:///workspace/src/pages/LandingPage.tsx) | None (marketing + pricing display) |
| Auth | [AuthPage.tsx](file:///workspace/src/pages/AuthPage.tsx) | ✅ Supabase auth |
| Dashboard | [DashboardPage.tsx](file:///workspace/src/pages/DashboardPage.tsx) | ❌ sample data |
| Connected Accounts | [ConnectedAccountsPage.tsx](file:///workspace/src/pages/ConnectedAccountsPage.tsx) | 🟡 real read for YouTube |
| Comment Inbox | [CommentInboxPage.tsx](file:///workspace/src/pages/CommentInboxPage.tsx) | ❌ sample data |
| AI Analysis | [AIAnalysisPage.tsx](file:///workspace/src/pages/AIAnalysisPage.tsx) | ❌ simulated |
| Settings | [SettingsPage.tsx](file:///workspace/src/pages/SettingsPage.tsx) | ❌ local demo state |

Layout/components are clean and reusable: [DashboardLayout.tsx](file:///workspace/src/components/layout/DashboardLayout.tsx), [Sidebar.tsx](file:///workspace/src/components/layout/Sidebar.tsx), [Topbar.tsx](file:///workspace/src/components/layout/Topbar.tsx), UI kit under [components/ui](file:///workspace/src/components/ui), [PlatformIcon.tsx](file:///workspace/src/components/PlatformIcon.tsx), [Logo.tsx](file:///workspace/src/components/Logo.tsx).

**Classification:** ✅ Fully implemented (presentation layer).
**Gap:** No router, no route guards beyond the session/demo gate, no deep-linkable URLs.

### 2. Signup, login & authentication

**Real and working.** [AuthPage.tsx](file:///workspace/src/pages/AuthPage.tsx) + [auth.tsx](file:///workspace/src/lib/auth.tsx)
call `supabase.auth.signInWithPassword` / `signUp`, subscribe to `onAuthStateChange`, persist sessions,
and gate the app on `session`. A SECURITY DEFINER trigger (`handle_new_user`) provisions profile +
workspace + membership + notification prefs + 6 connected-account rows on signup.

**Classification:** ✅ Fully implemented for email/password.
**Gaps:** No password reset, no email verification UX, no OAuth (Google sign-in) for the *app* itself,
no error mapping beyond raw Supabase messages.

### 3. Supabase database, tables & RLS

**Real, well-designed foundation.** Three migrations in [supabase/migrations](file:///workspace/supabase/migrations):

- [20261114065920_create_core_tables.sql](file:///workspace/supabase/migrations/20261114065920_create_core_tables.sql) — 7 tables: `profiles`, `workspaces`, `workspace_members`, `connected_accounts`, `youtube_channels`, `notification_preferences` (+ related). RLS enabled with 4 policies each. **Column-level GRANT excludes `encrypted_access_token` / `encrypted_refresh_token` from `authenticated`** — tokens are never client-readable. `service_role` retains full access.
- [20261114121341_create_oauth_states_table.sql](file:///workspace/supabase/migrations/20261114121341_create_oauth_states_table.sql) — `oauth_states` (single-use CSRF state, `consumed_at`).
- [20261115095544_fix_wm_select_rls_recursion.sql](file:///workspace/supabase/migrations/20261115095544_fix_wm_select_rls_recursion.sql) — fixes infinite RLS recursion in `workspace_members` select policy.

**Classification:** ✅ Fully implemented for what exists.
**Gaps:** **No tables for videos, comments, analysis results, moderation actions/history, rules, or subscriptions.** These are required for every downstream feature.

### 4. Edge Functions & backend APIs

**One function, well-built.** [supabase/functions/youtube-oauth/index.ts](file:///workspace/supabase/functions/youtube-oauth/index.ts)
with three actions:

- `?action=auth` (GET) — validates origin, generates single-use state, returns Google consent URL.
- `?action=callback` — validates state *before* dispatch, exchanges code, fetches channel, **encrypts tokens before persistence**.
- `?action=disconnect` (POST) — decrypts, revokes at Google, clears tokens, deletes cached channel.

Hardened: allowlist-driven CORS (`APP_ORIGINS`, `Vary: Origin`, 403 disallowed, loopback gated to non-prod),
lazy per-call key reads, fail-closed encryption, dependency-injection seam for tests.

**Classification:** ✅ Fully implemented (one domain).
**Gaps:** No functions for comment fetch, AI analysis, moderation write-back, rules, billing webhooks, or any platform other than YouTube.

### 5. YouTube OAuth connection

**Real and end-to-end** at the OAuth + channel level. Scopes: `youtube.readonly`, `youtube.force-ssl`.
Persists `connected_accounts` + `youtube_channels`; writes an activity/status the Connected Accounts page reads.

**Classification:** 🟢 Implemented; OAuth flow itself is not verified against live Google in this environment (requires production credentials). Logic, crypto, and tests are in place.

### 6. Google token encryption & migration

**Real and recently hardened.**

- [crypto.ts](file:///workspace/supabase/functions/youtube-oauth/crypto.ts) — AES-256-GCM via Web Crypto; versioned envelope `v1.<b64url(IV)>.<b64url(ct||tag)>`; strict classifier `empty | plaintext | encrypted | invalid`; optional decrypt-only `OAUTH_TOKEN_ENC_KEY_PREV` for rotation; fail-closed encryption.
- [scripts/backfill-encrypt-tokens.ts](file:///workspace/scripts/backfill-encrypt-tokens.ts) — paginated, idempotent, dry-run-capable migration with **true optimistic concurrency control**: updates are guarded by `id` + original `encrypted_access_token` / `encrypted_refresh_token` values (`.is(col,null)` or `.eq(col,value)`), verified via `.select("id").maybeSingle()`; no row ⇒ concurrency conflict (not success); DB errors counted separately; nonzero exit on unresolved failures.

**Classification:** ✅ Fully implemented and unit-tested (64 Deno tests pass). **Not executed against production** (correctly deferred).

### 7. Connected social accounts

**Partially real.** The read path ([connectedAccounts.ts](file:///workspace/src/lib/connectedAccounts.ts)) genuinely reads `connected_accounts` + `youtube_channels` (excluding token columns) and drives real connect/disconnect for YouTube. Instagram, Facebook, TikTok, X, LinkedIn are **display-only placeholders**.

**Classification:** 🟢 YouTube real; 🟡 other 5 platforms placeholder.

### 8. Video & comment retrieval

**Missing.** No Edge Function, no client call, and no DB table retrieves or stores videos or comments from YouTube (or anywhere). `youtube_channels` stores aggregate counts only. This is the single largest gap: without it, nothing downstream has real input.

**Classification:** ❌ Missing.

### 9. AI comment detection & classification

**Simulated.** [AIAnalysisPage.tsx](file:///workspace/src/pages/AIAnalysisPage.tsx) renders pre-written
analysis from [sampleData.ts](file:///workspace/src/data/sampleData.ts) (spam probability, toxicity,
sentiment, intent, severity, confidence, reasoning). The page's own disclaimer states no AI API is
connected. There is no moderation engine, no model call, no scoring service.

**Classification:** ❌ Missing (UI presents plausible output; no engine).

### 10. Comment inbox & moderation actions

**UI-only on sample data.** [CommentInboxPage.tsx](file:///workspace/src/pages/CommentInboxPage.tsx)
lists `SAMPLE_COMMENTS` in local state; approve/hide/delete/reply mutate local state and fire toasts.
Nothing is persisted; nothing reaches a platform; actions are not reversible or auditable.

**Classification:** 🔵 UI-only (functional-looking, no backend).

### 11. Dashboard & analytics

**Sample data only.** [DashboardPage.tsx](file:///workspace/src/pages/DashboardPage.tsx) renders
`DASHBOARD_STATS`, `SENTIMENT_BREAKDOWN`, `SAMPLE_ACTIVITY`, `SAMPLE_ACCOUNTS`. Chart visuals are
hand-built (no chart library, consistent with the no-extra-deps constraint). No real aggregation.

**Classification:** 🟡 Sample data only.

### 12. Automation & moderation rules

**Missing.** No rules engine, no rule storage, no evaluation path. Rules are described only as
marketing copy in `FEATURES` ("

Automated Rules Engine").

**Classification:** ❌ Missing.

### 13. User settings & account management

**Local-only.** [SettingsPage.tsx](file:///workspace/src/pages/SettingsPage.tsx) holds `profile`,
`workspace`, `notifications` in component state; nothing persists. Webhook configuration is labeled
"coming soon."

**Classification:** 🔵 UI-only (no persistence).

### 14. Subscription & SaaS billing readiness

**Not ready.** [sampleData.ts](file:///workspace/src/data/sampleData.ts) defines three display-only
plans (Starter $0 / Pro $29 / Business $99) with feature bullets. There is **no** billing provider,
no `subscriptions` table, no entitlement checks, no usage metering, no checkout, no webhook handler.
Note: plans describe quotas ("500 comments/month", "5 connected accounts") that no code enforces.

**Classification:** ❌ Missing (placeholder pricing copy only).

### 15. Tests & deployment configuration

**Tests:** 64 Deno tests, all passing — [tests/youtube-oauth.test.ts](file:///workspace/tests/youtube-oauth.test.ts)
(crypto classifier, encrypt/decrypt, CORS allowlist, state, callback/disconnect handlers) and
[tests/backfill-encrypt-tokens.test.ts](file:///workspace/tests/backfill-encrypt-tokens.test.ts)
(classifier buckets, pagination, idempotency, dry-run parity, concurrency conflicts, partial failures,
interruption/resume, logging hygiene, adapter OCC semantics). **No frontend/component tests, no e2e.**

**Deployment:** [supabase/config.toml](file:///workspace/supabase/config.toml) (`verify_jwt=false` for the
OAuth function; app-level auth retained) and [functions-deploy-state.json](file:///workspace/supabase/functions-deploy-state.json)
(records deployed function hash). **No CI/CD pipeline** (no workflows), no staging/prod env separation
beyond `APP_ORIGINS` behavior.

**Classification:** 🟢 Backend tests strong; 🟡 frontend untested; 🟡 deploy config partial (no CI).

---

## Phase 2 — Feature classification matrix

| # | Module | Classification | Evidence |
|---|---|---|---|
| 1 | Frontend pages & nav | ✅ Complete | 7 pages, layout, UI kit |
| 2 | Signup/login/auth | ✅ Working | Supabase auth + session gate |
| 3 | DB schema + RLS | ✅ Working | 7 tables, 4 policies each, column GRANT |
| 4 | Edge Functions | ✅ Working (1) | `youtube-oauth` only |
| 5 | YouTube OAuth | 🟢 Implemented, not live-tested | Real flow; needs live Google creds |
| 6 | Token encryption + backfill | ✅ Working | AES-256-GCM + OCC backfill; 64 tests |
| 7 | Connected accounts | 🟢 YouTube / 🟡 others | Real read; 5 placeholders |
| 8 | Video retrieval | ❌ Missing | No function, no table |
| 9 | Comment retrieval | ❌ Missing | No function, no table |
| 10 | AI detection/classification | ❌ Missing | Simulated from sample data |
| 11 | Comment inbox | 🔵 UI-only | Local state + toasts |
| 12 | Moderation actions | 🔵 UI-only | No persistence, no write-back |
| 13 | Dashboard/analytics | 🟡 Sample data | Hard-coded stats |
| 14 | Automation/rules | ❌ Missing | Marketing copy only |
| 15 | Settings/account mgmt | 🔵 UI-only | Local state, no persistence |
| 16 | Billing/subscription | ❌ Missing | Display-only plans |
| 17 | Notifications/prefs | ❌ Missing (table only) | `notification_preferences` table unused |
| 18 | Tests | 🟢 Backend strong / frontend none | 64 Deno tests, 0 FE tests |
| 19 | Deploy/CI | 🟡 Partial | Function state; no CI/CD |

**Explicitly not-working-despite-a-page:** Dashboard, Inbox, AI Analysis, Settings all *render* and
*feel* finished but have no backend. Billing plans *appear* purchasable but have no checkout.

---

## Phase 3 — Actual user journey (with gaps)

```
Signup ──────────── ✅ real (Supabase auth + provisioning trigger)
  │
Login ───────────── ✅ real (session persistence + gate)
  │
Connect YouTube ─── ✅ real (Edge Function OAuth + AES-256-GCM token storage)
  │
Retrieve channel ── ✅ real (channels?mine=true → youtube_channels)
  │
Retrieve videos ─── ❌ MISSING  ◀── pipeline breaks here
  │
Retrieve comments ─ ❌ MISSING  ◀── no input for everything below
  │
AI analysis ─────── ❌ MISSING (simulated from sample data)
  │
Comment inbox ───── 🔵 UI-only (SAMPLE_COMMENTS, not DB-backed)
  │
Moderation ──────── 🔵 UI-only (local mutations, no write-back, no audit)
  │
Analytics ───────── 🟡 Sample data (DASHBOARD_STATS, not derived)
```

**Missing connections, in order of unblocking value:**

1. **Videos table + fetch** — nothing to attach comments to.
2. **Comments table + fetch** — the pipeline's missing heart.
3. **Comment persistence & dedup** — inbox/analytics/moderation have no source of truth.
4. **Analysis engine + `comment_analysis` table** — turns raw comments into scores/decisions.
5. **Moderation persistence + YouTube write-back** — actions must be real and auditable.
6. **Analytics aggregation** — derive dashboard from real rows.
7. **Rules engine** — automate the moderation decisions.
8. **Billing + entitlements** — monetize and enforce quotas.

Everything above YouTube-connect currently runs on sample data, so **the journey is broken immediately
after "Retrieve channel."**

---

## Phase 4 — Prioritized development roadmap

> Guiding rule from your brief: **YouTube first, fully functional, then reuse the architecture for other
> platforms.** Each phase is independently shippable and testable. Nothing here is started yet.

### Cross-cutting architecture (applies to every phase)

- **Reusable platform-abstraction layer.** Add a `PollDriver`/`PlatformAdapter` interface so a platform
  implements: `listVideos`, `listComments`, `reply`, `hide/delete`, `refreshToken`. YouTube is the first
  implementation; others follow without touching the core pipeline.
- **Ingestion worker.** One scheduled Edge Function dispatches per connected account to its adapter,
  paginates, upserts, and advances a `sync_cursor`. Idempotent by `(platform, external_id)`.
- **Server-only token access.** All platform calls run in Edge Functions (service role); the client never
  sees tokens (already enforced by column GRANTs).
- **Security invariants for every new table:** RLS on, workspace-scoped policies, `auth.uid()`-based
  access, no token columns client-readable, all writes through SECURITY DEFINER or Edge Functions.

---

### Phase 1 — YouTube data acquisition (highest priority)

**Goal:** Turn "connected channel" into "stored videos and comments."

| Item | Detail |
|---|---|
| **Reuse** | [youtube-oauth/index.ts](file:///workspace/supabase/functions/youtube-oauth/index.ts) (pattern, CORS, DI seam), [crypto.ts](file:///workspace/supabase/functions/youtube-oauth/crypto.ts) (decrypt tokens to call the API), [connectedAccounts.ts](file:///workspace/src/lib/connectedAccounts.ts), `youtube_channels` table |
| **Modify** | Add adapter interface; extend the YouTube function or add `youtube-sync` function |
| **New files** | `supabase/functions/youtube-sync/index.ts`; `supabase/functions/_shared/platform.ts` (adapter types); `_shared/google.ts` (Data API client) |
| **New tables** | `videos` (id, connected_account_id, workspace_id, platform_video_id, title, published_at, stats…), `comments` (id, video_id, workspace_id, platform_slug, author, text, published_at, parent_id, moderation_status, raw jsonb) — both RLS + workspace-scoped, unique on `(workspace_id, platform_slug)` |
| **Backend** | `search.list`/`playlistItems.list` for videos; `commentThreads.list`/`comments.list` for comments (50/page); pagination + `sync_cursor`; quota-aware batching |
| **Security** | Service-role only; decrypt token in-memory; never return raw tokens; enqueue/upsert, not client writes |
| **Acceptance tests** | Live: connect a channel → `videos` populated; `comments` populated and deduped across re-runs; re-run produces zero duplicates; RLS blocks cross-workspace reads; quota-limit path degrades gracefully |
| **Dependencies** | Live Google credentials (blocker you must supply); `youtube_channels` populated; scheduled trigger (pg_cron or external scheduler — decide) |

**Blocker:** Live YouTube API + OAuth credentials are required to validate end-to-end. Everything else is testable with fixtures.

---

### Phase 2 — Real AI analysis engine + persistence

**Goal:** Replace simulated analysis with a real engine and store results.

| Item | Detail |
|---|---|
| **Reuse** | [AIAnalysisPage.tsx](file:///workspace/src/pages/AIAnalysisPage.tsx) UI; `SampleComment` shape as the result contract |
| **Modify** | AIAnalysisPage to read real results; CommentInboxPage to display real scores |
| **New files** | `supabase/functions/analyze-comments/index.ts`; `_shared/analysis/` (classifier interface + provider) |
| **New tables** | `comment_analysis` (comment_id, model, spam_probability, toxicity, sentiment, intent, severity, confidence, reasoning, created_at); optional `analysis_jobs` for batching |
| **Backend** | Batch comments through a classifier; write results; idempotent per `(comment_id, model_version)` |
| **Security** | Run server-side only (API keys never client-side); rate-limit; no PII leakage in logs |
| **Acceptance tests** | Known spam/harassment fixtures classified correctly; results persisted and re-read; re-analysis is idempotent; no API keys in client bundle |
| **Dependencies** | **Cost decision → your approval required.** Options: a hosted LLM API (paid), a local/open model, or a rules+heuristics baseline. The current sample thresholds suggest a rules baseline could ship a v1 with no paid API. **Flagged per your "no paid APIs without approval" restriction.** |

---

### Phase 3 — Comment inbox & moderation on real data + write-back

**Goal:** Inbox reads real comments; moderation actions persist and (optionally) propagate to YouTube.

| Item | Detail |
|---|---|
| **Reuse** | [CommentInboxPage.tsx](file:///workspace/src/pages/CommentInboxPage.tsx) UI + filters; `comments.moderation_status` |
| **Modify** | Inbox to query `comments` + `comment_analysis`; add real actions |
| **New files** | `supabase/functions/moderate-comment/index.ts`; `moderation_actions` table (actor, action, target, reason, created_at) |
| **New tables** | `moderation_actions` (audit trail) |
| **Backend** | Persist action + audit row; call YouTube `comments.setModerationStatus` / `comments.delete` on `youtube.force-ssl`; optimistic UI with rollback on failure |
| **Security** | Workspace-scoped RLS; server-side platform call; audit every action; authz check before write |
| **Acceptance tests** | Approve/hide/delete/reply persist and survive reload; audit rows created; YouTube reflects the action; failed platform call rolls back and surfaces an error |
| **Dependencies** | Phase 1 (comments) + Phase 2 (scores). Write-back needs `youtube.force-ssl` (already requested). |

---

### Phase 4 — Dashboard & analytics from real data

**Goal:** Replace `DASHBOARD_STATS` with real aggregations.

| Item | Detail |
|---|---|
| **Reuse** | [DashboardPage.tsx](file:///workspace/src/pages/DashboardPage.tsx) visuals |
| **Modify** | Replace sample constants with queries/views |
| **New files** | SQL views or an RPC (e.g., `workspace_analytics`) for totals, sentiment, spam trend, pending queue |
| **Backend** | Aggregate over `comments` + `comment_analysis` + `moderation_actions`; cache/period windows |
| **Security** | RLS-safe views (Security Invoker) scoped to caller's workspace |
| **Acceptance tests** | Numbers match row counts; empty workspace shows empty state; time filters correct |

---

### Phase 5 — Automation & rules engine

**Goal:** Evaluate stored comments against workspace rules and auto-act.

| Item | Detail |
|---|---|
| **New files** | `supabase/functions/apply-rules/index.ts`; `rules` table (conditions: toxicity/spam/keyword thresholds; action: approve/hide/delete/flag); `rule_evaluations` log |
| **Reuse** | Phase 2 scores as rule inputs; Phase 3 action path for execution |
| **Backend** | Evaluate on ingest (Phase 1) and post-analysis (Phase 2); idempotent; both manual + automated actions audited |
| **Security** | Rules are workspace-scoped; execution uses service role; dry-run mode recommended |
| **Acceptance tests** | Rule fires on matching comment; non-matching untouched; dry-run changes nothing; every automated action auditable and reversible |

---

### Phase 6 — Settings, notifications & account management (persistence)

**Goal:** Persist what is currently local state.

| Item | Detail |
|---|---|
| **Reuse** | [SettingsPage.tsx](file:///workspace/src/pages/SettingsPage.tsx); `notification_preferences` table (already exists, unused) |
| **Modify** | Wire settings to `profiles`, `workspaces`, `notification_preferences` |
| **Backend** | Read/write via RLS; profile update; workspace rename; prefs toggle |
| **Acceptance tests** | Changes persist and reload; RLS prevents cross-workspace writes; webhooks marked "coming soon" remain honest |

---

### Phase 7 — Billing & SaaS readiness

**Goal:** Make plans real, enforce quotas, gate features.

| Item | Detail |
|---|---|
| **New tables** | `subscriptions`, `usage_counters`, `plans` (seed from sample `PRICING_PLANS`), `billing_events` |
| **Backend** | Provider choice (Stripe = paid; **needs your approval**); checkout + webhook Edge Function; entitlement checks in ingest/analysis |
| **Modify** | Enforce the quota copy already advertised (500 / 10k / unlimited comments; 1/5/unlimited accounts) |
| **Security** | Webhook signature verification; subscriptions server-controlled (no client writes) |
| **Acceptance tests** | Plan limits enforced; webhook lifecycle (create/update/cancel) updates entitlements; no entitlement bypass via client |

**Blocker:** requires a paid provider decision → **your approval.**

---

### Phase 8 — Multi-platform (reusable adapters)

**Goal:** Instagram, Facebook, TikTok, X, LinkedIn on the same pipeline.

| Item | Detail |
|---|---|
| **New files** | `_shared/platforms/{instagram,facebook,...}.ts` implementing the Phase-1 adapter interface |
| **Reuse** | Entire pipeline from Phases 1–6 unchanged |
| **Dependencies** | Each platform's app review + API access (external, time-consuming). YouTube proves the architecture first. |

---

### Phase 9 — Hardening, tests & CI/CD

| Item | Detail |
|---|---|
| **Add** | Frontend component tests (Vitest + Testing Library); e2e (Playwright) for the real journey; GitHub Actions (typecheck + build + deno test + lint) |
| **Modify** | Clear the 6 pre-existing lint errors; add env separation (staging/prod) |
| **Acceptance** | CI green on PR; journey e2e passes against staging |

---

## Immediate recommended sequence (smallest path to a *real* product)

1. **Phase 1 (YouTube videos + comments + persistence)** — unblocks everything.
2. **Phase 2 (real analysis)** — decide engine (rules baseline vs. paid LLM — needs your call).
3. **Phase 3 (inbox + moderation on real data + write-back)** — makes moderation genuinely functional.
4. **Phase 4 (real analytics)** — closes the journey.
5. Then 5 → 9 in order.

Phases 1, 3, 4, 6 need **no paid services** and can proceed on open data. Phase 2 ships a rules
baseline without paid APIs; a paid LLM is optional and needs approval. Phase 7 needs a paid provider
decision. Phase 8 is gated by external platform approvals.

---

## Restrictions honored in this audit

- ✅ Read-only: no files modified, no commits, no merges, no deploy, no publish.
- ✅ `main` untouched; work remains on `trae/agent-mrTIJS`.
- ✅ No production DB records, credentials, or Supabase secrets changed.
- ✅ No paid APIs/services introduced; all such choices flagged for your approval.
- ✅ Existing working code, UI, auth, and architecture preserved (nothing removed).
- ✅ **No implementation begun** — awaiting your approval to start Phase 1.

---

## Decisions needed from you before Phase 1 begins

1. **Scheduling for ingestion** — pg_cron (in-DB) vs. an external scheduler? (affects how `youtube-sync` is triggered)
2. **AI engine** — rules/heuristics baseline (no paid API, shippable now) vs. a paid LLM later?
3. **Live credentials** — can you provide a Google Cloud OAuth client + a test YouTube channel for end-to-end validation?
4. **Quota realism** — keep the advertised comment/account limits as-is, or revise before enforcing them in Phase 7?
