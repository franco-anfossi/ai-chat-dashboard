# AI Chat Dashboard

[![CI](https://github.com/franco-anfossi/ai-chat-dashboard/actions/workflows/ci.yml/badge.svg?branch=develop)](https://github.com/franco-anfossi/ai-chat-dashboard/actions/workflows/ci.yml)

Multi-tenant dashboard to monitor and analyze AI chat conversations across channels (web, WhatsApp, Instagram). Built for a Customer Success / Ops Analyst persona: KPIs, analytics, real-time streaming chat, organization isolation, observability, and deployed infrastructure as code.

Full spec lives in [`instructions-test.md`](./instructions-test.md). This README is the source of truth for how the work maps to it.

## Live deploy

| | URL |
|---|---|
| **Frontend** | https://ai-chat-frontend-bbto.onrender.com |
| **Backend** | https://ai-chat-backend-761t.onrender.com |
| **WebSocket** | `wss://ai-chat-backend-761t.onrender.com/ws` |

Both services run on Render's free plan, which sleeps after 15 min of inactivity — expect a ~30s cold start on the first request. Log in with any seed user (below).

### Seed credentials

All users share password `password123`. Two organizations, fully isolated.

- **Acme Corp** — `analyst@acme.test` / `ops@acme.test`
- **Globex Inc** — `analyst@globex.test` / `ops@globex.test`

## How to run locally (Docker)

```bash
git clone https://github.com/franco-anfossi/ai-chat-dashboard
cd ai-chat-dashboard
cp .env.example .env
# Edit .env and set OPENROUTER_API_KEY (get a free key at https://openrouter.ai/keys)

docker compose up -d
docker compose exec backend pnpm --filter @ai-chat/backend exec prisma migrate deploy
docker compose exec backend pnpm --filter @ai-chat/backend exec tsx prisma/seed.ts
```

Then open the services below.

| Service | URL | Notes |
|---|---|---|
| Frontend | http://localhost:5173 | Vite dev server |
| Backend API | http://localhost:8080 | Fastify |
| Backend `/metrics` | http://localhost:8080/metrics | Prometheus scrape target |
| Grafana | http://localhost:3000 | Anonymous Viewer, dashboard auto-provisioned |
| Prometheus | http://localhost:9090 | |
| Postgres | `postgresql://postgres:postgres@localhost:5433/ai_chat` | Host port is `5433` to avoid collisions with a local Postgres on `5432` |

## Architecture diagram

```mermaid
flowchart LR
    subgraph Browser
        UI[React 19 + Vite<br/>TanStack Query<br/>shadcn/ui + Recharts]
    end

    subgraph Render[Render free plan]
        FE[Static Site<br/>frontend/dist]
        BE[Fastify 5<br/>Docker web service]
        PG[(Managed Postgres 17)]
    end

    subgraph External
        OR[OpenRouter<br/>chat completions]
    end

    subgraph LocalObservability[docker-compose only]
        PR[Prometheus]
        GR[Grafana<br/>auto-provisioned]
    end

    UI -- HTTPS /api/* --> BE
    UI -- WSS /ws ?token --> BE
    UI -- served from --> FE
    BE -- Prisma --> PG
    BE -- SSE stream --> OR
    BE -- /metrics --> PR
    PR --> GR
```

### Multi-tenancy chokepoint

Every tenant-scoped query goes through a single Prisma client extension. If `orgId` is missing from the async context, the query throws — there's no way to accidentally leak data across organizations.

```mermaid
sequenceDiagram
    participant C as Client
    participant F as Fastify route
    participant A as AsyncLocalStorage
    participant P as Prisma extension
    participant DB as Postgres

    C->>F: Request + JWT (orgId claim)
    F->>A: withOrgContext(orgId, fn)
    A->>P: prisma.conversation.findMany(...)
    P->>P: inject where.orgId = <ctx>
    P->>DB: SELECT ... WHERE org_id = $1
    DB-->>C: only this org's rows
```

Chokepoint: `backend/src/tenancy/extension.ts`. Verified by `backend/src/test/tenancy-isolation.test.ts`.

## Architecture decisions and models

Decision log of the non-obvious calls. Full rationale in [`docs/superpowers/specs/2026-04-09-foundation-design.md`](./docs/superpowers/specs/2026-04-09-foundation-design.md).

### Stack
- **Frontend:** React 19 + Vite 6 + TypeScript 5.7 + TanStack Query v5 + React Router v7 + shadcn/ui (Radix + Tailwind v4) + Recharts 3.
- **Backend:** Fastify 5 + Prisma 6 + `@fastify/websocket` + `jose` (HS256) + `argon2id` + `prom-client` + `fastify-metrics` + `zod` for env parsing.
- **Shared:** a type-only pnpm workspace package (`@ai-chat/shared`) holds every DTO, API type, and WS protocol variant. Zero runtime — everything is stripped by tsc at build time. Keeps the backend and frontend contracts in lockstep without an extra build step.

### Multi-tenancy — shared schema with a chokepoint
Every tenant-scoped table carries `org_id`. A Prisma client extension reads the current `orgId` from AsyncLocalStorage and rewrites every `findMany` / `findUnique` / mutation on tenant models to include `where.orgId`. The extension is the only place that reads/writes the context — **one** file to audit, and integration tests cover the isolation invariant. Chose this over row-level security to keep the deploy story single-service (no DB role juggling).

### Auth
HS256 JWT, access-only, 24h. `orgId` is a first-class claim. REST uses `Authorization: Bearer`; the WS upgrade accepts `?token=` because browsers can't set headers on `new WebSocket()`. Passwords are argon2id. Frontend stores the token in `localStorage` — an explicit XSS tradeoff for test simplicity, documented in [ADR].

### Streaming
Single multiplexed WebSocket per client. Protocol is a discriminated union (`ClientMsg | ServerMsg`) typed in `@ai-chat/shared` and enforced at the edges. On `chat.send`:
1. Persist the user message.
2. Stream `chat.chunk` deltas straight from OpenRouter SSE through the WS.
3. Persist the final assistant message and emit `chat.done` with usage metadata.

Errors emit `chat.error` with a code the frontend toasts.

### AI provider
OpenRouter. Pluggable by swapping `makeOpenRouterClient` via `buildApp` overrides — the test suite injects a deterministic fake. Default model: `openai/gpt-oss-120b:free` (no credit card required). Swappable via `OPENROUTER_MODEL`.

### Deployment
Render + Terraform (`render-oss/render` provider). Three resources: managed Postgres, backend Docker web service (builds the `prod` stage of `backend/Dockerfile`), and a static site for the frontend. Migrations run on every backend boot via the image's `CMD`, so deploys are idempotent and no manual shell access is required — which matters because Render's Shell feature is paywalled on the free plan.

### Observability scope
Prometheus + Grafana are wired into `docker-compose.yml` with full dashboard provisioning (datasource + dashboard JSON, zero manual clicks). On Render's free plan they are **not** deployed — Prometheus needs a persistent scrape target and Grafana needs a disk, both of which break the free-tier service budget. The `/metrics` endpoint is still live in production so any external scraper can read it.

## AI tools used

Per the spec's instruction to use AI tools heavily, every part of this work was built with an AI pair-programmer. Breakdown of what each was used for:

| Tool | Role | Scope |
|---|---|---|
| **Claude Code (Anthropic, Opus 4.6)** | Primary pair-programmer | Architecture, implementation, refactors, test writing, debugging, Terraform config, writing this README |
| **OpenAI Codex** | Independent PR reviewer | Second-opinion review on each sub-project's PR before merging into `develop`, catching issues Claude missed |
| **Superset** | Host editor | IDE where Claude Code ran |

The workflow was deliberate: I planned each sub-project in conversation with Claude, implemented it with Claude driving the edits, then ran the PR through Codex for an independent review before merging. Points where Codex flagged something Claude missed were fed back and fixed — most commonly typing edge cases and missing test coverage on error paths.

A `superpowers` skill system (see `docs/superpowers/`) was used to keep Claude on structured workflows: brainstorming → spec → TDD → review. The specs in `docs/superpowers/specs/` are byproducts of that workflow and document every architectural decision as it was made.

## UX improvements beyond the mockup

The Lovable mockup was treated as a reference, not a spec. The notable deliberate deviations and additions:

1. **Streaming cursor indicator (`▋`)** in the assistant bubble while tokens arrive. The mockup just shows a static waiting state; a visible cursor makes it obvious the AI is actively responding and helps users distinguish "thinking" from "frozen."
2. **Real-time conversation list updates.** When any user in the same organization creates a conversation, every other open tab sees it appear without a refresh. Backed by the WsHub broadcasting `conversation.created` events scoped by `orgId`.
3. **Volume chart on Resumen** (not in the mockup). The spec asks for a trend line in Resumen — KPI cards answer "how many," the chart answers "how has this been trending." Placing it directly below the KPIs avoids a jump to the Analytics tab for the single most common follow-up question.
4. **Optimistic user message on send.** The user's input appears in the transcript immediately — no waiting on the WS round trip before visual feedback. If the WS send fails, the optimistic entry is rolled back and a toast explains why.
5. **Centralized 401 → forced logout.** Any API call that returns 401 triggers the auth context to clear the token, close the WS, and redirect to `/login`. Users never see a broken-looking app because of a stale token.
6. **WS auto-reconnect with a single retry.** Transient disconnects recover silently; repeated failures surface as an `error` status exposed by `useWs()` so a future banner can react. Prevents the "empty dashboard after the laptop wakes from sleep" class of bugs.
7. **Star rating disabled while streaming.** You can't rate a conversation mid-response — the state would be half-baked and the number would mean something different later.
8. **ID-based dedupe on message append.** Belt-and-suspenders against double-invoked React StrictMode updater functions. I hit this as a real bug during the test and the guard prevents regressions.

## Scope — what's in and what isn't

### Built and working
- All 4 sidebar sections (Resumen, Conversaciones, Analytics, Configuración) with the functionality the spec lists.
- JWT auth with `orgId` claim + 2 seed orgs + integration test that proves User A cannot read Org B's data.
- Token-by-token WebSocket streaming from OpenRouter, with persistence on completion.
- Conversation create / list (paginated, filtered by date range, status, min rating, channel) / rate / detail.
- Prompt list + create (4 seeded built-ins per org).
- Analytics: summary KPIs, daily volume, rating distribution, channel breakdown, worst-5 prompts, resolution rate, CSAT by prompt.
- Prometheus: `http_requests_total` (method/path/status_code), `http_request_duration_seconds` (fastify-metrics), `ws_active_connections`, `ai_api_request_duration_seconds`, plus `ai_tokens_streamed_total` and `messages_persisted_total` for bonus context.
- Grafana dashboard auto-provisioned with HTTP rate, error rate, p95 latency, active WS, AI latency p50/p95/p99.
- Terraform deploys all three Render resources end-to-end from a fresh account. Secrets are held out of state via `TF_VAR_*` env vars.
- GitHub Actions CI: backend typecheck + tests (against a real Postgres service), frontend typecheck + build, shared typecheck, Terraform fmt + validate. Runs on every push to `develop` and `main` plus every PR.
- Multi-stage backend `Dockerfile` with a slim `prod` target that auto-runs `prisma migrate deploy` on boot.

### Intentionally out of scope
- **Signup flow.** Spec doesn't require it; seed users cover every test scenario.
- **Prompt delete / update.** Spec marks this as optional; `create` is the minimum that enables the "selectable personalities" requirement.
- **Deployed Grafana / Prometheus.** Explained under "Observability scope" above — the free plan can't host them. Everything they'd show is in the local docker-compose stack.
- **httpOnly cookie auth.** Explicit tradeoff for test simplicity (`localStorage` token, documented).

### Known limitations
- **Render free-plan cold starts.** First request after 15 min of inactivity takes ~30s. Not fixable without paying.
- **Managed Postgres expires after 90 days** on Render's free plan. Not fixable without paying.
- **Render Shell is paywalled**, so the seed script has to be run by pointing `DATABASE_URL` at the external connection string from your laptop — documented in `infra/terraform/README.md`.
- **Free-plan Postgres rejects external connections by default.** To run the seed, temporarily allowlist your IP in the Render dashboard (`Networking → Access Control`), seed, then remove the rule.

## Environment variables

Backend (all validated by `zod` in `backend/src/config.ts` — the server refuses to start if any are missing or malformed):

| Variable | Required | Default | Notes |
|---|---|---|---|
| `DATABASE_URL` | ✓ | — | Postgres URL, `postgres://` or `postgresql://` |
| `JWT_SECRET` | ✓ | — | ≥16 chars. Generate with `openssl rand -base64 48` |
| `OPENROUTER_API_KEY` | ✓ | — | https://openrouter.ai/keys |
| `OPENROUTER_MODEL` | | `openai/gpt-oss-120b:free` | Any OpenRouter model slug |
| `OPENROUTER_ENDPOINT` | | OpenRouter default | Override for testing |
| `PORT` | | `8080` | |
| `LOG_LEVEL` | | `info` | `fatal\|error\|warn\|info\|debug\|trace` |
| `CORS_ORIGIN` | | `http://localhost:5173` | Comma-separated list of allowed browser origins |

Frontend (baked in at build time by Vite):

| Variable | Notes |
|---|---|
| `VITE_API_URL` | Backend base URL, e.g. `https://ai-chat-backend-761t.onrender.com` |
| `VITE_WS_URL` | Full WS URL including path, e.g. `wss://ai-chat-backend-761t.onrender.com/ws` |

## Running tests

Unit tests need no external services:

```bash
pnpm --filter @ai-chat/backend test
```

Integration tests (auth routes, conversation routes, analytics queries, tenancy isolation, WS chat flow) need a real Postgres. Easiest path is the compose stack:

```bash
docker compose up -d postgres
DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ai_chat \
  JWT_SECRET=$(printf 'x%.0s' {1..32}) \
  OPENROUTER_API_KEY=fake \
  pnpm --filter @ai-chat/backend test
```

CI runs the full suite against a fresh Postgres service on every push.

## Deployment — Render + Terraform

Deployment lives in [`infra/terraform/`](./infra/terraform/). Three resources:

- `render_postgres.db` — managed Postgres 17 (free plan)
- `render_web_service.backend` — Docker build of `backend/Dockerfile` (target `prod`). Migrations run automatically on boot.
- `render_static_site.frontend` — Vite build served from `frontend/dist`

Auto-deploy is wired to the `develop` branch; Render rebuilds on every push. CI gates merges with typecheck + tests but does not deploy — Render's git integration handles that.

### First deploy

```bash
cd infra/terraform
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars: render_owner_id, github_repo_url

export RENDER_API_KEY=rnd_xxx
export TF_VAR_jwt_secret=$(openssl rand -base64 48)
export TF_VAR_openrouter_api_key=sk-or-v1-...

terraform init
terraform plan
terraform apply
```

After `apply`, seed the DB from your laptop (Render Shell is paywalled on free plan):

```bash
# 1. Render dashboard → ai-chat-db → Networking → temporarily allow your IP
# 2. Copy the External Database URL from the same page
cd backend
DATABASE_URL='<external-url>' pnpm exec tsx prisma/seed.ts
# 3. Remove the IP allow rule immediately after
```

See [`infra/terraform/README.md`](./infra/terraform/README.md) for the full playbook including the suffix override dance (Render sometimes appends a random suffix to service hostnames when the bare name collides with another tenant's deployment).

## Repository layout

```
.
├── backend/          @ai-chat/backend   Fastify + Prisma + ws
├── frontend/         @ai-chat/frontend  Vite + React + Tailwind
├── shared/           @ai-chat/shared    Type-only DTOs + WS protocol
├── observability/    prometheus + grafana provisioning
├── infra/terraform/  Render deploy
├── .github/workflows/ci.yml
├── docs/             Design specs (docs/superpowers/specs/)
└── docker-compose.yml
```

## Additional notes

- **Commit style:** Conventional Commits, one-liners, many small commits. The history is meant to read as a plan-of-record — you can follow the work chronologically through commits.
- **Sub-project structure:** Work was decomposed into 7 sub-projects; specs for each live in `docs/superpowers/specs/`. Each landed as its own PR into `develop` after Codex review.
- **Type-only shared package:** `@ai-chat/shared` has `main: src/index.ts`, which Node can't execute — but every import in the backend is `import type`, so tsc strips them completely and the compiled `dist/` has no dependency on the shared workspace at runtime. Cleanest way to share types across a pnpm workspace without a build step.
- **Default branch is `develop`.** Render auto-deploys from it, CI runs on both `develop` and `main`.
