# AI Chat Dashboard

Multi-tenant AI chat dashboard — technical test. Full spec lives in [`instructions-test.md`](./instructions-test.md). The architecture and decisions are documented in [`docs/superpowers/specs/2026-04-09-foundation-design.md`](./docs/superpowers/specs/2026-04-09-foundation-design.md).

## Current status

**Sub-project 1 of 7 (Foundation & Contracts) — in progress.**
What works today: monorepo, Postgres via Prisma with multi-tenant client extension, `POST /api/auth/login` + `GET /api/auth/me`, WebSocket handshake with JWT auth + ping/pong echo, seed data for two organizations, docker-compose stack for local dev.

## Prerequisites

- Docker + Docker Compose
- Node 24 and pnpm 10 (only needed if running services outside Docker)

## Setup

```bash
git clone <repo>
cd ai-chat-dashboard
cp .env.example .env
# Edit .env and set OPENROUTER_API_KEY (any value works for Foundation)

docker compose up -d
docker compose exec backend pnpm --filter @ai-chat/backend exec prisma migrate deploy
docker compose exec backend pnpm --filter @ai-chat/backend exec tsx prisma/seed.ts
```

## Reachable services

| Service | URL |
|---|---|
| Frontend | http://localhost:5173 |
| Backend API | http://localhost:8080 |
| Backend `/metrics` | http://localhost:8080/metrics |
| Grafana | http://localhost:3000 (anonymous Viewer) |
| Prometheus | http://localhost:9090 |
| Postgres | `postgresql://postgres:postgres@localhost:5433/ai_chat` |

> Postgres is published on host port `5433` to avoid collisions with a local Postgres on `5432`. Inside the compose network the service still listens on `5432`.

## Seed credentials

All users have password `password123`.

- `analyst@acme.test` / `ops@acme.test` — Acme Corp
- `analyst@globex.test` / `ops@globex.test` — Globex Inc

## Try it

```bash
curl -X POST localhost:8080/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"analyst@acme.test","password":"password123"}'
```

Copy the `token` from the response and call `/api/auth/me`:

```bash
TOKEN=<paste>
curl localhost:8080/api/auth/me -H "Authorization: Bearer $TOKEN"
```

## Running tests

Unit tests run anywhere:

```bash
pnpm --filter @ai-chat/backend test
```

Integration tests need a Postgres instance. The easiest path is the compose stack:

```bash
docker compose up -d postgres
DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ai_chat \
  JWT_SECRET=$(printf 'x%.0s' {1..32}) \
  OPENROUTER_API_KEY=fake \
  pnpm --filter @ai-chat/backend test
```

## Deployment (Render + Terraform)

Deployment lives in [`infra/terraform/`](./infra/terraform/) and targets Render. Three resources are provisioned:

- `render_postgres` — managed Postgres 17 (free plan)
- `render_web_service` — backend Docker deploy (`backend/Dockerfile` target `prod`). Migrations run on boot.
- `render_static_site` — frontend Vite build served as static assets

Auto-deploy is wired to a Git branch; Render rebuilds on every push. CI (GitHub Actions) gates merges with typecheck + tests but does not deploy.

### One-time setup

1. Create a Render account and generate an API key (Account Settings → API Keys).
2. Install Render's GitHub App on the repo (Dashboard → New → Connect repository).
3. Copy your Render owner ID from Account Settings.

### Apply

```bash
cd infra/terraform
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars: render_owner_id, github_repo_url.

export RENDER_API_KEY=rnd_xxx
export TF_VAR_jwt_secret=$(openssl rand -base64 48)
export TF_VAR_openrouter_api_key=sk-or-v1-...

terraform init
terraform plan
terraform apply
```

After apply, run the seed script once via the Render shell:

```bash
# Render dashboard → ai-chat-backend → Shell
node_modules/.bin/tsx prisma/seed.ts
```

See [`infra/terraform/README.md`](./infra/terraform/README.md) for caveats (free plan cold starts, 90-day Postgres expiry, CORS hostname assumptions).

## Architecture decisions

See [the Foundation design doc](./docs/superpowers/specs/2026-04-09-foundation-design.md) for the full rationale. Quick summary:

- **Multi-tenancy:** shared schema with `org_id` on every tenant-owned row, enforced by a Prisma client extension reading `orgId` from async-local storage. Isolation is a single chokepoint (`backend/src/tenancy/extension.ts`) verified by integration tests.
- **Monorepo:** pnpm workspaces — `shared/` (types only), `backend/` (Fastify + Prisma), `frontend/` (Vite + React).
- **Auth:** HS256 JWT, access-only (24h), argon2id passwords. Token travels as `Authorization: Bearer` on REST and as `?token=` query param on the WS upgrade.
- **Streaming:** single multiplexed WebSocket connection per client, discriminated-union protocol typed in `@ai-chat/shared`. Chat streaming itself lands in sub-project 2.
- **Deployment target:** Northflank free tier via Terraform, with the frontend bundled into the backend image as static assets (single service slot). Infra lands in sub-project 7.
- **Observability:** Prometheus + Grafana in docker-compose, dashboard provisioning lands in sub-project 6. Observability is local-only per the spec's literal reading.

## Not implemented

- Signup flow (seed users only).

## Repository layout

```
.
├── backend/        @ai-chat/backend  (Fastify + Prisma + ws)
├── frontend/       @ai-chat/frontend (Vite + React + Tailwind)
├── shared/         @ai-chat/shared   (TS types, zero runtime)
├── observability/  prometheus + grafana config
├── docs/           design specs + implementation plans
└── docker-compose.yml
```

## Frontend Auth & WebSocket Contract

The frontend shell lives in `frontend/src/` and exposes three pieces parallel feature views plug into:

### Auth context — `@/lib/auth-context`

```ts
const { status, user, token, login, logout } = useAuth();
```

- `status`: `'loading' | 'unauthed' | 'authed' | 'error'`
- `login(email, password)` throws `ApiError` on failure
- `logout()` fires `POST /api/auth/logout`, clears the token, and flips `status` to `unauthed`. The WebSocket closes as a side effect of `WsProvider`'s auth-driven lifecycle effect, and `ProtectedLayout` redirects to `/login` on the next render.
- 401 from any `lib/api.ts` call triggers a centralized logout

Token is stored in `localStorage['ai-chat.token']`. This accepts an XSS tradeoff in exchange for test simplicity; httpOnly cookies would require a backend session flow outside this sub-project's scope.

### WebSocket context — `@/lib/ws-context`

```ts
const sendMsg = useWsSend();
useWsSubscription('chat.chunk', (msg) => { /* msg typed as the chat.chunk variant */ });
const { status } = useWs();
```

- One authenticated socket per session, opened after auth hydration succeeds
- `useWsSubscription<T>(type, handler)` is generic over `ServerMsg['type']` — handlers receive the narrowed variant
- Close code 1008 → forced logout
- Any other unexpected close → exactly one immediate reconnect; if that also fails, `status` transitions to `'error'` and stays there. The status is exposed for a future connectivity banner — no banner component is wired in this sub-project.
- On logout, the auth-driven effect in `WsProvider` runs its cleanup and closes the socket with code `1000` before the next render

### Routes

Protected routes live under `/` with `<ProtectedLayout>` as the gate:

| Path | Component |
|---|---|
| `/login` | public login page |
| `/resumen` | KPIs (stub → sub-project 5) |
| `/conversaciones` | list (stub) |
| `/conversaciones/:id` | chat detail (stub) |
| `/analytics` | charts (stub) |
| `/configuracion` | settings (stub) |

### Seed users (all password `password123`)

- `analyst@acme.test`, `ops@acme.test` — Acme Corp
- `analyst@globex.test`, `ops@globex.test` — Globex Inc
