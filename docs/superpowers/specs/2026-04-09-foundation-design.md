# Foundation Design — AI Chat Dashboard

**Date:** 2026-04-09
**Sub-project:** 1 of 7 (Foundation & Contracts)
**Status:** Design approved, awaiting implementation plan

---

## 1. Context

This spec covers the **Foundation** sub-project of the AI Chat Dashboard technical test (`instructions-test.md`). It defines the shared ground everything else builds on: monorepo layout, Postgres schema, JWT auth contract, REST API surface, WebSocket protocol, local dev experience via docker-compose, and seed data.

The test is decomposed into 7 sub-projects. Subsequent sub-projects (backend chat+streaming, backend analytics+CRUD, frontend shell, frontend views, observability, infrastructure) depend on the contracts defined here and can run in parallel worktrees once this is committed.

**Audience:** a Customer Success / Operations Analyst at a SaaS chatbot platform. Evaluation criteria prioritize functional core (25%), multi-tenancy + WebSockets (20%), infrastructure (20%), observability (15%), code quality (10%), UX (5%), docs (5%).

**Scope boundary for Foundation:**
- In: repo skeleton, DB schema, Prisma tenancy extension, auth endpoints, WS handshake + protocol types, docker-compose stub, seed data, shared TS types package.
- Out: feature code for chat streaming, analytics queries, frontend UI, Terraform, Grafana dashboards, CI pipeline. Those land in later sub-projects.

## 2. Stack Decisions

| Layer | Choice | Rationale |
|---|---|---|
| Backend | Node 24 + TypeScript 5.7 + Fastify 5 + Prisma 6 + `ws` | Shared language with frontend. Fastify's `fastify-metrics` satisfies two Prometheus metrics out-of-the-box. Prisma middleware/extensions are the cleanest home for multi-tenant scoping. |
| Database | PostgreSQL 17 | Required by spec. Single shared schema with `org_id` per row. |
| AI provider | OpenRouter (free models) | OpenAI-compatible API, streaming support, genuinely free tier, provider-swappable. |
| Frontend | Vite 6 + React 19 + TS 5.7 + React Router + TanStack Query + Tailwind 4 + shadcn/ui | Vite over Next.js because this is an authenticated SPA with no SEO needs. shadcn matches the mockup aesthetic. |
| Shared | pnpm workspace package `@ai-chat/shared`, types-only | Zero runtime code means no build-order issues; types flow both directions. |
| IaaS (prod) | Northflank Developer Sandbox (free tier) | Real free tier (2 services + 1 addon + 2 jobs), official Terraform provider, Docker-native. |
| Observability | Prometheus + Grafana via docker-compose, **local only** | Strict spec reading — spec references `localhost:3000` and `docker-compose up`. Prod observability deliberately out of scope. |
| CI | GitHub Actions | Lint + Docker build on every push to main. |

## 3. Multi-Tenancy Strategy

**Chosen approach:** shared schema + `org_id` column on every tenant-owned table, enforced by a Prisma client extension that injects `WHERE org_id = <current>` on every query.

**Why not Postgres RLS:** RLS is defense-in-depth but adds real complexity to Prisma's integration (every request must run inside a transaction with `SET LOCAL app.org_id = ...`). The extension approach is the industry default at this scale and the isolation chokepoint is a single file.

**Why not schema-per-tenant:** overkill for 2 seed orgs, breaks cross-tenant analytics, fights Prisma.

**Enforcement chokepoint:** `backend/src/tenancy/extension.ts`. All tenant-scoped models go through the extension. The extension reads `orgId` from Fastify's async request context (`@fastify/request-context`), which is populated by the auth middleware. Any service code that uses the Prisma client gets scoping for free — there is no per-call `where: { orgId }` sprinkled through the codebase.

**Mandatory integration test (before merging this sub-project):** seed two orgs with disjoint data, mint a JWT for Org A, call every GET endpoint, assert nothing from Org B appears in responses. This test is the contract.

## 4. Repository Layout

The tree below shows the **target structure at end of sub-project 7**. Foundation creates the skeleton (root workspace, `shared/`, `backend/` with migrations + tenancy + auth + WS handshake, and a minimal `frontend/` that boots a Vite app with shadcn + Tailwind base and an empty `App.tsx` routing stub). Files like `pages/Resumen.tsx` and the observability provisioning directories are listed here for forward-reference and land in later sub-projects.

```
ai-chat-dashboard/
├── package.json                 # pnpm workspace root
├── pnpm-workspace.yaml
├── docker-compose.yml           # postgres, backend, frontend, prometheus, grafana
├── .env.example
├── README.md
│
├── shared/                      # @ai-chat/shared — TS types only
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts
│       ├── ws-protocol.ts       # ClientMsg / ServerMsg discriminated unions
│       ├── api-types.ts         # REST request/response DTOs
│       └── domain.ts            # Conversation, Message, User, Org, Prompt, enums
│
├── backend/                     # @ai-chat/backend
│   ├── package.json
│   ├── Dockerfile               # multi-stage (dev target + prod target)
│   ├── tsconfig.json
│   ├── prisma/
│   │   ├── schema.prisma
│   │   ├── migrations/
│   │   └── seed.ts
│   └── src/
│       ├── server.ts            # Fastify bootstrap, plugin registration
│       ├── config.ts            # zod-validated env parsing
│       ├── db.ts                # Prisma client + tenancy extension wiring
│       ├── auth/
│       │   ├── jwt.ts
│       │   ├── routes.ts        # POST /auth/login, GET /auth/me, POST /auth/logout
│       │   └── middleware.ts    # requireAuth preHandler
│       ├── tenancy/
│       │   ├── extension.ts     # Prisma client extension
│       │   └── context.ts       # async local storage wrapper
│       ├── conversations/
│       │   ├── routes.ts
│       │   └── service.ts
│       ├── messages/
│       │   └── service.ts
│       ├── prompts/
│       │   ├── routes.ts
│       │   └── service.ts
│       ├── ai/
│       │   ├── openrouter.ts    # thin streaming client
│       │   └── prompts.ts       # 4 hardcoded personalities
│       ├── ws/
│       │   ├── server.ts        # ws.Server + auth on upgrade
│       │   ├── router.ts        # dispatches ClientMsg by type
│       │   ├── hub.ts           # in-memory pub/sub keyed by orgId
│       │   └── chat-handler.ts  # chat.send → stream → persist → broadcast
│       ├── analytics/
│       │   ├── routes.ts
│       │   └── queries.ts
│       ├── metrics/
│       │   └── prometheus.ts    # fastify-metrics + custom gauges/histograms
│       ├── errors.ts
│       └── types.ts
│
└── frontend/                    # @ai-chat/frontend
    ├── package.json
    ├── Dockerfile               # dev target only; prod bundles into backend image
    ├── vite.config.ts
    ├── tailwind.config.ts
    ├── index.html
    └── src/
        ├── main.tsx
        ├── App.tsx
        ├── router.tsx
        ├── lib/
        │   ├── api.ts           # typed fetch client
        │   ├── ws.ts            # reconnecting WS client
        │   ├── auth.ts          # token storage + user context
        │   └── query.ts         # TanStack Query setup
        ├── components/
        │   ├── ui/              # shadcn generated
        │   ├── Sidebar.tsx
        │   └── AppShell.tsx
        ├── pages/
        │   ├── Login.tsx
        │   ├── Resumen.tsx
        │   ├── Conversaciones.tsx
        │   ├── ChatDetail.tsx
        │   ├── Analytics.tsx
        │   └── Configuracion.tsx
        └── styles/globals.css
```

**Bundling decision for prod:** The frontend's `dist/` is copied into the backend Docker image via a multi-stage build. Fastify serves static assets under `/` with a SPA fallback. One container = one Northflank service slot, zero CORS, single origin. Dev uses Vite's own server with a proxy to the backend.

**`shared/` has zero runtime code** — only types and discriminated unions. Both backend and frontend import from it via TypeScript path references. This avoids build-order surprises.

## 5. Database Schema

### Entities

**`Organization`** — tenant boundary.
- `id` (cuid), `name`, `slug` (unique), `createdAt`

**`User`** — belongs to exactly one org.
- `id`, `orgId` (FK → Organization, indexed), `email` (unique), `passwordHash`, `name`, `avatarUrl?`, `createdAt`
- Index: `(orgId, email)`

**`Prompt`** — personality definitions. Four built-ins per org, custom adds allowed.
- `id`, `orgId` (FK, indexed), `name`, `systemPrompt` (text), `isDefault` (bool, default false), `isBuiltIn` (bool, default false), `createdAt`
- Built-ins are copies per org (not shared rows) so orgs can delete/modify freely without cross-tenant leaks.

**`Conversation`** — one chat session.
- `id`, `orgId` (FK, indexed), `userId` (FK, indexed — who started it), `promptId` (FK → Prompt, the personality selected at creation), `channel` (enum: `WEB | WHATSAPP | INSTAGRAM`), `status` (enum: `OPEN | CLOSED`, default `OPEN`), `rating` (int? nullable, 1–5), `startedAt`, `closedAt?`, `durationSeconds?` (stored on close)
- Indexes: `(orgId, startedAt DESC)`, `(orgId, status)`, `(orgId, rating)`

**`Message`** — one turn in a conversation.
- `id`, `conversationId` (FK, indexed), `orgId` (FK, indexed — **denormalized**), `role` (enum: `USER | ASSISTANT | SYSTEM`), `content` (text), `promptSnapshot` (text?, only set on USER messages — stores the active system prompt text at send time), `tokenCount?`, `latencyMs?` (assistant-only — time from request to full response), `createdAt`
- Indexes: `(conversationId, createdAt ASC)`, `(orgId, createdAt DESC)`, `(orgId, role)`

### Enums

```prisma
enum Channel    { WEB WHATSAPP INSTAGRAM }
enum ConvStatus { OPEN CLOSED }
enum MsgRole    { USER ASSISTANT SYSTEM }
```

### Design choices

**`orgId` denormalized onto `Message`:** adds one column, lets the tenancy extension filter messages directly without joining through conversation. Every analytics query stays fast and the extension stays simple. Invariant "message.orgId == conversation.orgId" enforced at the service layer on create.

**`promptSnapshot` text column:** the "Top 5 worst-rated prompts" analytics groups by snapshot text, so prompt edits and deletions don't break history. Costs a few KB per user message, saves the entire feature from bit-rot the first time someone touches a prompt.

**No refresh token table, no soft deletes, no audit log, no per-message ratings, no conversation tags** — out of scope for a test.

## 6. Authentication

**Approach:** stateless HS256 JWT, access-only, 24h expiry. No refresh tokens.

**Claims:** `{ sub: userId, orgId, email, name, iat, exp }`. `orgId` lives in the token so the tenancy extension reads it without a DB roundtrip per query.

**Password hashing:** `argon2id` via the `argon2` npm package.

**Transport:**
- REST: `Authorization: Bearer <token>` header.
- WebSocket: token passed as query param on upgrade (`wss://host/ws?token=<jwt>`) because browser `WebSocket` constructors cannot set custom headers. Server validates on `connection`, rejects with `1008` close on failure.

**Frontend token storage:** `localStorage` under `ai-chat.token`. Tradeoff (vulnerable to XSS in theory) accepted for test simplicity and documented in the README.

**Endpoints:**

| Method | Path | Body | Response |
|---|---|---|---|
| `POST` | `/api/auth/login` | `{ email, password }` | `{ token, user: { id, email, name, orgId, orgName, avatarUrl? } }` |
| `GET` | `/api/auth/me` | — | `{ user }` |
| `POST` | `/api/auth/logout` | — | `204` (stateless no-op) |

**No signup.** Spec doesn't require it, adds surface area the spec never resolves (new-org flow? invites?), and dilutes the multi-tenancy demo (fresh signup = empty dashboard). Deliberate exclusion, documented in the README's Scope section.

**Seed users** (all `password123`):
- `analyst@acme.test` / `ops@acme.test` — Acme Corp
- `analyst@globex.test` / `ops@globex.test` — Globex Inc

## 7. REST API Surface

All routes under `/api`. Every route except `POST /api/auth/login` requires `Authorization: Bearer` and is auto-scoped by the Prisma extension. Request/response shapes live in `@ai-chat/shared/api-types.ts`.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/auth/login` | Login |
| `GET` | `/api/auth/me` | Current user hydration |
| `POST` | `/api/auth/logout` | Stateless no-op |
| `GET` | `/api/conversations` | Paginated list. Query: `page`, `pageSize`, `from`, `to`, `status`, `minRating`, `channel` |
| `POST` | `/api/conversations` | Create. Body: `{ promptId? }` (defaults to org default). Channel forced to `WEB`. Broadcasts `conversation.created` on WS. |
| `GET` | `/api/conversations/:id` | Detail + ordered messages |
| `POST` | `/api/conversations/:id/rate` | Body: `{ rating: 1..5 }`. Atomically sets `rating`, `status: CLOSED`, `closedAt`, `durationSeconds`. |
| `GET` | `/api/prompts` | List org prompts (built-in + custom) |
| `POST` | `/api/prompts` | Create custom. Body: `{ name, systemPrompt }` |
| `DELETE` | `/api/prompts/:id` | Refuses if `isBuiltIn` or referenced by any `OPEN` conversation |
| `PATCH` | `/api/prompts/:id/default` | Mark as org default, atomically unset previous |
| `GET` | `/api/analytics/summary` | KPI cards: `{ totals: {today, week, month}, satisfactionRate, avgResponseTimeSeconds }` |
| `GET` | `/api/analytics/volume` | `[{date, count}]`, default 30 days, `?days=N` override |
| `GET` | `/api/analytics/ratings` | `[{rating, count, percent}]` |
| `GET` | `/api/analytics/channels` | `[{channel, count, percent}]` |
| `GET` | `/api/analytics/worst-prompts` | Top 5 by avg rating, grouped by `promptSnapshot` text |
| `GET` | `/api/config/ai` | `{ endpoint, modelLabel, apiKeyMasked }` — never returns the real key |
| `GET` | `/metrics` | Prometheus, unauthenticated, outside `/api` |

**Pagination shape:** `{ data, total, page, pageSize }`. Offset-based to match the mockup's numbered pager.

**No `/api/messages` routes** — messages are created exclusively via the WebSocket `chat.send` flow. Reading happens via `GET /api/conversations/:id`.

**No CRUD for users/orgs, no prompt editing, no conversation deletion, no search, no export** — out of scope.

## 8. WebSocket Protocol

**One connection per client**, multiplexed by a `type` discriminator. Mounted at `/ws`. Auth via query-param JWT on upgrade.

**Types live in `@ai-chat/shared/ws-protocol.ts`:**

```ts
export type ClientMsg =
  | { type: 'chat.send'; conversationId: string; content: string }
  | { type: 'ping' };

export type ServerMsg =
  | { type: 'chat.token'; conversationId: string; token: string }
  | { type: 'chat.done'; conversationId: string; messageId: string; usage?: { tokens: number; latencyMs: number } }
  | { type: 'chat.error'; conversationId: string; error: string }
  | { type: 'conversation.created'; conversation: ConversationDTO }
  | { type: 'conversation.updated'; conversation: ConversationDTO }
  | { type: 'pong' };
```

**Hub semantics:** `backend/src/ws/hub.ts` is an in-memory pub/sub keyed by `orgId`. When a socket connects, it subscribes to its user's `orgId` channel. When something interesting happens (conversation created, rated, etc.), the emitter calls `hub.publish(orgId, serverMsg)` and every subscribed socket in that org receives it. Cross-org leaks are impossible by construction — the hub's API takes `orgId` as the first argument and the socket's `orgId` was set at auth time on upgrade.

**Single-process scope:** the hub is in-memory, so it works for a single backend instance. Scaling out would require Redis pub/sub or similar — out of scope for this test (Northflank free tier runs a single instance anyway).

**`ws_active_connections` gauge** increments on `connection` and decrements on `close`, giving a meaningful "logged-in tabs per instance" reading for the required Prometheus metric.

**Chat flow:**
1. Client sends `{ type: 'chat.send', conversationId, content }`
2. Server persists the user message (with `promptSnapshot` copied from the conversation's current prompt)
3. Server opens a streaming request to OpenRouter
4. For each token received, server emits `{ type: 'chat.token', conversationId, token }` on that socket only
5. When the stream ends, server persists the full assistant message + `latencyMs` + `tokenCount`, then emits `{ type: 'chat.done', conversationId, messageId, usage }`
6. On error, server emits `{ type: 'chat.error', conversationId, error }` and persists nothing for the assistant turn

**Multiplexing invariants:** tokens for different conversations can interleave on the same socket (if a user somehow opens two chats at once). The `conversationId` on every message ensures the client routes correctly.

## 9. Local Dev & docker-compose

```yaml
services:
  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: postgres
      POSTGRES_DB: ai_chat
    volumes: [pgdata:/var/lib/postgresql/data]
    healthcheck:
      test: [CMD-SHELL, "pg_isready -U postgres"]
      interval: 5s
    ports: ["5432:5432"]

  backend:
    build: { context: ., dockerfile: backend/Dockerfile, target: dev }
    environment:
      DATABASE_URL: postgresql://postgres:postgres@postgres:5432/ai_chat
      JWT_SECRET: dev-secret-change-in-prod
      OPENROUTER_API_KEY: ${OPENROUTER_API_KEY}
      OPENROUTER_MODEL: ${OPENROUTER_MODEL:-meta-llama/llama-3.2-3b-instruct:free}
      PORT: "8080"
    volumes:
      - ./backend/src:/app/backend/src
      - ./backend/prisma:/app/backend/prisma
      - ./shared/src:/app/shared/src
    depends_on:
      postgres: { condition: service_healthy }
    command: pnpm --filter @ai-chat/backend dev
    ports: ["8080:8080"]

  frontend:
    build: { context: ., dockerfile: frontend/Dockerfile, target: dev }
    environment:
      VITE_API_URL: http://localhost:8080
      VITE_WS_URL: ws://localhost:8080/ws
    volumes:
      - ./frontend/src:/app/frontend/src
      - ./shared/src:/app/shared/src
    command: pnpm --filter @ai-chat/frontend dev
    ports: ["5173:5173"]

  prometheus:
    image: prom/prometheus:latest
    volumes: ["./observability/prometheus:/etc/prometheus"]
    ports: ["9090:9090"]

  grafana:
    image: grafana/grafana:latest
    environment:
      GF_SECURITY_ADMIN_PASSWORD: admin
      GF_AUTH_ANONYMOUS_ENABLED: "true"
      GF_AUTH_ANONYMOUS_ORG_ROLE: Viewer
    volumes:
      - ./observability/grafana/provisioning:/etc/grafana/provisioning
      - ./observability/grafana/dashboards:/var/lib/grafana/dashboards
    depends_on: [prometheus]
    ports: ["3000:3000"]

volumes:
  pgdata:
```

**Reviewer workflow:**
1. Clone
2. `cp .env.example .env` and fill in `OPENROUTER_API_KEY`
3. `docker-compose up`
4. `docker-compose exec backend pnpm db:migrate && docker-compose exec backend pnpm db:seed`
5. Open `localhost:5173` — app. Open `localhost:3000` — Grafana with dashboard visible anonymously.

**Root scripts:**
- `pnpm dev` — `docker-compose up`
- `pnpm db:migrate` / `pnpm db:seed`
- `pnpm lint` — all packages (CI entry point)
- `pnpm build` — shared → backend → frontend

**Prod Dockerfile target** bundles `frontend/dist` into the backend image and serves it under `/` via `@fastify/static` with SPA fallback.

## 10. Seed Data

Single `backend/prisma/seed.ts`.

- **2 organizations** (`acme`, `globex`)
- **4 users** (2 per org, all `password123`)
- **8 prompts** (4 built-ins per org): "Asistente profesional" (default), "Joven simpático", "Viejo tradicional", "Gringo aprendiendo español"
- **~40 conversations** (~20 per org):
  - `startedAt` spread randomly across the last 30 days (trend chart needs shape)
  - Channel mix: ~60% WEB, ~25% WHATSAPP, ~15% INSTAGRAM (pie chart needs all three)
  - Status mix: ~70% CLOSED with ratings, ~30% OPEN
  - Rating distribution deliberately uneven (lots of 4s/5s, some 1s/2s) so histogram has shape and worst-prompts query returns results
  - Each closed conversation has 3–8 alternating USER/ASSISTANT messages
  - `promptSnapshot` populated on all user messages

Goal: a reviewer logging in for the first time sees every chart, KPI, and table populated without generating any data manually.

## 11. Out of Scope for Foundation (handled in later sub-projects)

- Full AI streaming implementation (sub-project 2)
- Full analytics query implementations (sub-project 3)
- Frontend shell, routing, auth flow (sub-project 4)
- Frontend feature views: Resumen, Conversaciones, ChatDetail, Analytics, Configuración (sub-project 5)
- Prometheus custom metrics beyond the defaults, Grafana dashboard JSON (sub-project 6)
- Terraform + Northflank deployment + GitHub Actions CI (sub-project 7)

Foundation delivers:
- Monorepo skeleton compiling end-to-end (pnpm workspaces, `shared/`, `backend/`, `frontend/`)
- `docker-compose up` booting cleanly with all six services healthy (postgres, backend, frontend, prometheus, grafana, and the Prisma migrate init)
- Prisma schema migrating cleanly and seed script populating 2 orgs with their users, prompts, conversations, and messages
- `POST /api/auth/login` and `GET /api/auth/me` working end-to-end against the seeded users
- A WebSocket connection establishing at `/ws` with JWT auth on upgrade, rejecting unauthenticated connections with close code `1008`, and echoing `{type: "ping"}` → `{type: "pong"}`
- Prisma tenancy extension enforcing `org_id` scoping on every tenant-owned model
- Integration test (Vitest or node:test) that seeds both orgs, mints a JWT for Org A, hits every GET endpoint, and asserts zero rows from Org B leak through
- Frontend booting to an empty app that confirms the Vite build, Tailwind, shadcn base, and `@ai-chat/shared` types import all work — no login page, no routing, no sidebar; the full frontend shell + auth flow lands in sub-project 4

## 12. Open Questions

None at time of writing. All stack and architectural decisions are locked.

## 13. Next Step

Invoke the `writing-plans` skill to convert this design into a step-by-step implementation plan with explicit checkpoints.
