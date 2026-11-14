# Project memory

## Product intent & audience

- **CommentGuard AI**: AI-powered social media comment management platform for creators and businesses.
- V0.1 is a front-end-only demo with realistic sample data and clearly labeled demo actions; no real backend, OAuth, or AI APIs.
- Future V1.0+ will add real auth, OAuth, live comment retrieval, AI analysis, data persistence, and paid plans — not started until user approves.

## Brand personality & voice

- Professional, premium SaaS tone.
- Trustworthy and authoritative (moderation/safety domain), but modern and approachable.

## Visual design & UX direction

- Theme: dark navy + white with tasteful purple accents.
- Typography: Inter font family.
- Spacing scale: 8px base grid.
- Layout: responsive across mobile, tablet, desktop; sidebar navigation for app pages, top nav for landing.
- Components: consistent cards, buttons, toggle switches, toast notifications, stat cards with trend indicators, sentiment bars, metric bars.
- Icons: lucide-react only (no extra icon packages).
- Interactions: animations/transitions throughout; toasts for all demo actions (Approve, Hide, Delete, Reply, Connect).
- States: loading, empty (e.g., filter no-results), error, and demo-labeled data are all handled.
- Landing page has hero ("Take Control of Every Comment."), features, supported platforms (YouTube, Instagram, Facebook, TikTok, X, LinkedIn), 3-tier placeholder pricing, footer.

## Decisions, constraints & rationale

- Tech stack confirmed pre-installed: Vite + React + TypeScript + Tailwind CSS + lucide-react.
- `@/` path alias maps to `src/` — used for all project imports (no deep relative paths).
- No Supabase, Firebase, or other paid/external services.
- No real authentication, database, OAuth, social media APIs, or paid AI APIs.
- All sample data is clearly labeled as demo; no fake successful connections or real comment retrieval.
- Folder structure promotes reusable components.
- Build and typecheck both pass cleanly after V0.1 completion.
- Feature icon mapping bug was caught and fixed (all features were mapped to `ShieldCheck`).

## Open questions & assumptions

- V1.0 scope and approval pending; user must approve before V1.0 work begins.
- V1.0 backend choice (database, auth provider, AI service) not yet discussed.
- Real platform OAuth integrations to be designed in future version.
- Pricing plan details and checkout flow deferred to future version.
- No test framework currently discussed or set up.