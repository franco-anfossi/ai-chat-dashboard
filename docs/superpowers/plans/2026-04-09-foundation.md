# Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stand up the shared skeleton for the AI Chat Dashboard: pnpm monorepo, Postgres via Prisma with a multi-tenant client extension, Fastify backend with JWT auth and a WebSocket echo endpoint, a Vite/React frontend that boots, seed data for two organizations, and a docker-compose stack that runs all of the above cleanly.

**Architecture:** Three pnpm workspace packages — `shared/` (TS types only, no runtime), `backend/` (Fastify + Prisma + ws + argon2 + zod), `frontend/` (Vite + React + Tailwind + shadcn). Multi-tenancy is enforced by a single Prisma client extension that reads `orgId` from async-local-storage populated by the auth middleware; every tenant-scoped query is transparently filtered. The WebSocket server authenticates on upgrade via a JWT query param and, at the end of this plan, only echoes `pong` — chat streaming lands in sub-project 2.

**Tech Stack:** Node 24, TypeScript 5.7, pnpm 10, Fastify 5, Prisma 6, Postgres 17, `ws` 8, argon2, jose (JWT), zod 4, Vitest 3, Vite 6, React 19, Tailwind 4, shadcn/ui, Docker Compose.

**Reference spec:** `docs/superpowers/specs/2026-04-09-foundation-design.md`. All design rationale lives there; this plan is purely executable.

---

## File Structure

Files this plan creates, grouped by responsibility. Every path is exact.

**Workspace root**
- `package.json` — workspace root, scripts, dev deps (typescript, prettier)
- `pnpm-workspace.yaml` — lists the three packages
- `tsconfig.base.json` — shared compiler options extended by every package
- `.nvmrc` — pins Node 24
- `.env.example` — documents every env var
- `docker-compose.yml` — 6 services for local dev
- `README.md` — setup instructions

**Shared types (`shared/`)**
- `shared/package.json` — `@ai-chat/shared`, `main: src/index.ts`
- `shared/tsconfig.json` — extends base
- `shared/src/index.ts` — re-exports everything
- `shared/src/domain.ts` — `OrgDTO`, `UserDTO`, `PromptDTO`, `ConversationDTO`, `MessageDTO`, `Channel`, `ConvStatus`, `MsgRole`
- `shared/src/api-types.ts` — request/response DTOs for every REST endpoint defined in the spec
- `shared/src/ws-protocol.ts` — `ClientMsg` and `ServerMsg` discriminated unions

**Backend (`backend/`)**
- `backend/package.json` — `@ai-chat/backend`, runtime + dev deps
- `backend/tsconfig.json` — extends base, emits to `dist/`
- `backend/Dockerfile` — multi-stage; this plan only wires the `dev` target
- `backend/prisma/schema.prisma` — the full schema from the spec
- `backend/prisma/seed.ts` — 2 orgs, 4 users, 8 prompts, ~40 conversations, messages
- `backend/src/server.ts` — Fastify bootstrap, plugin registration, listens on `$PORT`
- `backend/src/config.ts` — zod-validated env loader
- `backend/src/db.ts` — Prisma client instance with tenancy extension applied
- `backend/src/tenancy/context.ts` — AsyncLocalStorage wrapper
- `backend/src/tenancy/extension.ts` — Prisma client extension injecting `where.orgId`
- `backend/src/auth/jwt.ts` — sign + verify using `jose`
- `backend/src/auth/password.ts` — argon2id wrapper
- `backend/src/auth/middleware.ts` — Fastify preHandler
- `backend/src/auth/routes.ts` — `/api/auth/login`, `/api/auth/me`, `/api/auth/logout`
- `backend/src/ws/server.ts` — WS upgrade handler + ping/pong echo
- `backend/src/metrics/prometheus.ts` — `fastify-metrics` registration (so `/metrics` responds)
- `backend/src/errors.ts` — small error helpers
- `backend/src/test/helpers.ts` — test utilities (boot app, mint JWT, reset DB)
- `backend/src/test/tenancy-extension.test.ts` — unit test for the extension
- `backend/src/test/tenancy-isolation.test.ts` — integration test seeding two orgs and asserting cross-org isolation via the real Prisma client
- `backend/src/test/auth-routes.test.ts` — integration tests for login + me + logout
- `backend/src/test/ws-auth.test.ts` — integration tests for WS upgrade auth + ping/pong
- `backend/src/test/jwt.test.ts` — unit tests for sign/verify
- `backend/src/test/password.test.ts` — unit tests for argon2 wrapper

**Frontend (`frontend/`)**
- `frontend/package.json` — `@ai-chat/frontend`, Vite + React + Tailwind deps
- `frontend/tsconfig.json` — extends base
- `frontend/tsconfig.node.json` — for vite.config.ts
- `frontend/Dockerfile` — dev target only
- `frontend/vite.config.ts` — React plugin + `@tailwindcss/vite` + dev server proxy to backend
- `frontend/index.html`
- `frontend/src/main.tsx` — React root
- `frontend/src/App.tsx` — empty app that imports a shared type, for wiring verification
- `frontend/src/styles/globals.css` — Tailwind v4 `@import "tailwindcss"` + CSS-first config

**Observability (minimal stubs — real dashboards land in sub-project 6)**
- `observability/prometheus/prometheus.yml` — scrape backend:8080
- `observability/grafana/provisioning/datasources/prometheus.yml`
- `observability/grafana/provisioning/dashboards/default.yml`
- `observability/grafana/dashboards/.gitkeep`

---

## Task 1: Initialize pnpm workspace root

**Files:**
- Create: `package.json`
- Create: `pnpm-workspace.yaml`
- Create: `tsconfig.base.json`
- Create: `.nvmrc`

- [ ] **Step 1: Verify pnpm is installed**

Run: `pnpm --version`
Expected: a version number ≥ 10. If not installed: `npm install -g pnpm@10`.

- [ ] **Step 2: Create `.nvmrc`**

```
24
```

- [ ] **Step 3: Create `pnpm-workspace.yaml`**

```yaml
packages:
  - "shared"
  - "backend"
  - "frontend"
```

- [ ] **Step 4: Create `tsconfig.base.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "lib": ["ES2022", "DOM"],
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "forceConsistentCasingInFileNames": true,
    "declaration": true,
    "sourceMap": true
  }
}
```

- [ ] **Step 5: Create root `package.json`**

```json
{
  "name": "ai-chat-dashboard",
  "private": true,
  "packageManager": "pnpm@10.0.0",
  "scripts": {
    "dev": "docker compose up",
    "dev:backend": "pnpm --filter @ai-chat/backend dev",
    "dev:frontend": "pnpm --filter @ai-chat/frontend dev",
    "db:migrate": "pnpm --filter @ai-chat/backend exec prisma migrate deploy",
    "db:seed": "pnpm --filter @ai-chat/backend exec tsx prisma/seed.ts",
    "lint": "pnpm -r lint",
    "build": "pnpm -r build",
    "test": "pnpm -r test"
  },
  "devDependencies": {
    "typescript": "^5.7.0",
    "prettier": "^3.4.0"
  }
}
```

- [ ] **Step 6: Verify pnpm parses the workspace**

Run: `pnpm install`
Expected: `Scope: all 1 workspace projects ... Done` (only the root package has been declared). No errors about missing packages — empty workspace children are fine.

- [ ] **Step 7: Commit**

```bash
git add package.json pnpm-workspace.yaml tsconfig.base.json .nvmrc pnpm-lock.yaml
git commit -m "chore: init pnpm workspace"
```

---

## Task 2: Create `shared` package skeleton

**Files:**
- Create: `shared/package.json`
- Create: `shared/tsconfig.json`
- Create: `shared/src/index.ts`

- [ ] **Step 1: Create `shared/package.json`**

```json
{
  "name": "@ai-chat/shared",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "main": "src/index.ts",
  "types": "src/index.ts",
  "exports": {
    ".": "./src/index.ts"
  },
  "scripts": {
    "lint": "tsc --noEmit",
    "build": "echo 'types-only package, nothing to build'",
    "test": "echo 'no tests'"
  }
}
```

- [ ] **Step 2: Create `shared/tsconfig.json`**

```json
{
  "extends": "../tsconfig.base.json",
  "compilerOptions": {
    "noEmit": true,
    "rootDir": "src"
  },
  "include": ["src"]
}
```

- [ ] **Step 3: Create `shared/src/index.ts` as a placeholder**

```ts
export {};
```

- [ ] **Step 4: Verify the package lints cleanly**

Run: `pnpm --filter @ai-chat/shared lint`
Expected: exit code 0, no output.

- [ ] **Step 5: Commit**

```bash
git add shared/
git commit -m "chore: add empty @ai-chat/shared package"
```

---

## Task 3: Populate shared types

**Files:**
- Create: `shared/src/domain.ts`
- Create: `shared/src/api-types.ts`
- Create: `shared/src/ws-protocol.ts`
- Modify: `shared/src/index.ts`

- [ ] **Step 1: Create `shared/src/domain.ts`**

```ts
export type Channel = 'WEB' | 'WHATSAPP' | 'INSTAGRAM';
export type ConvStatus = 'OPEN' | 'CLOSED';
export type MsgRole = 'USER' | 'ASSISTANT' | 'SYSTEM';

export interface OrgDTO {
  id: string;
  name: string;
  slug: string;
}

export interface UserDTO {
  id: string;
  email: string;
  name: string;
  avatarUrl?: string | null;
  orgId: string;
  orgName: string;
}

export interface PromptDTO {
  id: string;
  name: string;
  systemPrompt: string;
  isDefault: boolean;
  isBuiltIn: boolean;
  createdAt: string;
}

export interface ConversationDTO {
  id: string;
  userId: string;
  promptId: string;
  channel: Channel;
  status: ConvStatus;
  rating: number | null;
  startedAt: string;
  closedAt: string | null;
  durationSeconds: number | null;
}

export interface MessageDTO {
  id: string;
  conversationId: string;
  role: MsgRole;
  content: string;
  promptSnapshot?: string | null;
  createdAt: string;
  tokenCount: number | null;
  latencyMs: number | null;
}
```

- [ ] **Step 2: Create `shared/src/api-types.ts`**

```ts
import type { ConversationDTO, MessageDTO, PromptDTO, UserDTO, Channel, ConvStatus } from './domain.js';

// Auth
export interface LoginRequest {
  email: string;
  password: string;
}
export interface LoginResponse {
  token: string;
  user: UserDTO;
}
export interface MeResponse {
  user: UserDTO;
}

// Conversations
export interface ListConversationsQuery {
  page?: number;
  pageSize?: number;
  from?: string;
  to?: string;
  status?: ConvStatus;
  minRating?: number;
  channel?: Channel;
}
export interface Paginated<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
}
export type ListConversationsResponse = Paginated<ConversationDTO>;

export interface CreateConversationRequest {
  promptId?: string;
}
export type CreateConversationResponse = ConversationDTO;

export interface ConversationDetailResponse {
  conversation: ConversationDTO;
  messages: MessageDTO[];
}

export interface RateConversationRequest {
  rating: 1 | 2 | 3 | 4 | 5;
}
export type RateConversationResponse = ConversationDTO;

// Prompts
export type ListPromptsResponse = { prompts: PromptDTO[] };
export interface CreatePromptRequest {
  name: string;
  systemPrompt: string;
}
export type CreatePromptResponse = PromptDTO;

// Analytics
export interface AnalyticsSummaryResponse {
  totals: { today: number; week: number; month: number };
  satisfactionRate: number;
  avgResponseTimeSeconds: number;
}
export type AnalyticsVolumeResponse = Array<{ date: string; count: number }>;
export type AnalyticsRatingsResponse = Array<{ rating: number; count: number; percent: number }>;
export type AnalyticsChannelsResponse = Array<{ channel: Channel; count: number; percent: number }>;
export type AnalyticsWorstPromptsResponse = Array<{ promptSnapshot: string; avgRating: number; uses: number }>;

// Config
export interface ConfigAIResponse {
  endpoint: string;
  modelLabel: string;
  apiKeyMasked: string;
}

// Errors
export interface ErrorResponse {
  error: string;
  message?: string;
}
```

- [ ] **Step 3: Create `shared/src/ws-protocol.ts`**

```ts
import type { ConversationDTO } from './domain.js';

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

- [ ] **Step 4: Update `shared/src/index.ts` to re-export everything**

```ts
export * from './domain.js';
export * from './api-types.js';
export * from './ws-protocol.js';
```

- [ ] **Step 5: Verify the package type-checks cleanly**

Run: `pnpm --filter @ai-chat/shared lint`
Expected: exit 0, no errors.

- [ ] **Step 6: Commit**

```bash
git add shared/src/
git commit -m "feat(shared): add domain, api, and ws protocol types"
```

---

## Task 4: Initialize backend package with Fastify bootstrap

**Files:**
- Create: `backend/package.json`
- Create: `backend/tsconfig.json`
- Create: `backend/src/server.ts`
- Create: `backend/src/errors.ts`

- [ ] **Step 1: Create `backend/package.json`**

```json
{
  "name": "@ai-chat/backend",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "main": "dist/server.js",
  "scripts": {
    "dev": "tsx watch src/server.ts",
    "build": "tsc -p .",
    "start": "node dist/server.js",
    "lint": "tsc --noEmit",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "dependencies": {
    "@ai-chat/shared": "workspace:*",
    "@fastify/request-context": "^6.2.0",
    "@fastify/static": "^8.1.0",
    "@fastify/websocket": "^11.0.2",
    "argon2": "^0.43.0",
    "fastify": "^5.2.0",
    "fastify-metrics": "^12.1.0",
    "jose": "^5.9.6",
    "zod": "^4.0.0"
  },
  "devDependencies": {
    "@types/node": "^24.0.0",
    "@types/ws": "^8.5.13",
    "prisma": "^6.1.0",
    "@prisma/client": "^6.1.0",
    "tsx": "^4.19.2",
    "typescript": "^5.7.0",
    "vitest": "^3.0.0"
  }
}
```

- [ ] **Step 2: Create `backend/tsconfig.json`**

```json
{
  "extends": "../tsconfig.base.json",
  "compilerOptions": {
    "outDir": "dist",
    "rootDir": "src",
    "types": ["node"]
  },
  "include": ["src"]
}
```

**Note:** No `references` block. `@ai-chat/shared` is a types-only package wired directly via source (`main: src/index.ts`); with `moduleResolution: Bundler` inherited from `tsconfig.base.json` and pnpm workspace symlinks, backend imports `@ai-chat/shared` as source without any project reference. Adding a project reference would force `shared` into composite mode, which defeats the types-only design.

- [ ] **Step 3: Create `backend/src/errors.ts`**

```ts
export class HttpError extends Error {
  constructor(public statusCode: number, public code: string, message?: string) {
    super(message ?? code);
  }
}
```

- [ ] **Step 4: Create a minimal `backend/src/server.ts`**

```ts
import Fastify from 'fastify';

export async function buildApp() {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' } });

  app.get('/health', async () => ({ status: 'ok' }));

  return app;
}

// Boot only when run directly, not when imported by tests
const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const app = await buildApp();
  const port = Number(process.env.PORT ?? 8080);
  await app.listen({ port, host: '0.0.0.0' });
  app.log.info(`listening on ${port}`);
}
```

- [ ] **Step 5: Allow native postinstall scripts (pnpm 10)**

pnpm 10 blocks postinstall scripts by default for security. `argon2`, `@prisma/client`, `@prisma/engines`, `prisma`, and `esbuild` need theirs to build native binaries / engines. Add to the root `package.json`:

```json
  "pnpm": {
    "onlyBuiltDependencies": ["@prisma/client", "@prisma/engines", "argon2", "esbuild", "prisma"]
  }
```

- [ ] **Step 6: Install backend dependencies**

Run: `pnpm install`
Expected: resolves and installs. Node `argon2` compiles a native binary — on some systems this needs `build-essential` / Xcode CLT. If it fails, document the fix in the README later.

- [ ] **Step 7: Type-check backend**

Run: `pnpm --filter @ai-chat/backend lint`
Expected: exit 0, no errors.

- [ ] **Step 8: Boot it once to confirm the health route works**

Run: `PORT=8081 pnpm --filter @ai-chat/backend dev &` then `curl -s localhost:8081/health`
Expected: `{"status":"ok"}`.
Kill with: `kill %1` (or `pkill -f 'tsx watch'`).

- [ ] **Step 9: Commit**

```bash
git add package.json backend/package.json backend/tsconfig.json backend/src/server.ts backend/src/errors.ts pnpm-lock.yaml
git commit -m "feat(backend): bootstrap fastify server with /health"
```

---

## Task 5: Zod-validated env config

**Files:**
- Create: `backend/src/config.ts`
- Create: `backend/src/test/config.test.ts`

- [ ] **Step 1: Write the failing test**

File: `backend/src/test/config.test.ts`

```ts
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';

describe('loadConfig', () => {
  it('parses a valid env object', () => {
    const cfg = loadConfig({
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      JWT_SECRET: 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
      OPENROUTER_API_KEY: 'sk-or-fake',
      OPENROUTER_MODEL: 'meta-llama/llama-3.2-3b-instruct:free',
      PORT: '8080',
    });
    expect(cfg.port).toBe(8080);
    expect(cfg.databaseUrl).toBe('postgresql://u:p@localhost:5432/db');
    expect(cfg.jwtSecret).toHaveLength(32);
  });

  it('throws on missing required vars', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });

  it('rejects JWT_SECRET shorter than 16 chars', () => {
    expect(() =>
      loadConfig({
        DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
        JWT_SECRET: 'short',
        OPENROUTER_API_KEY: 'k',
      })
    ).toThrow(/JWT_SECRET/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @ai-chat/backend test src/test/config.test.ts`
Expected: FAIL — `Cannot find module '../config.js'`.

- [ ] **Step 3: Create `backend/src/config.ts`**

```ts
import { z } from 'zod';

const EnvSchema = z.object({
  DATABASE_URL: z.url(),
  JWT_SECRET: z.string().min(16),
  OPENROUTER_API_KEY: z.string().min(1),
  OPENROUTER_MODEL: z.string().default('meta-llama/llama-3.2-3b-instruct:free'),
  OPENROUTER_ENDPOINT: z.string().default('https://openrouter.ai/api/v1/chat/completions'),
  PORT: z.coerce.number().int().positive().default(8080),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export interface AppConfig {
  databaseUrl: string;
  jwtSecret: string;
  openrouter: { apiKey: string; model: string; endpoint: string };
  port: number;
  logLevel: string;
}

export function loadConfig(env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment: ${issues}`);
  }
  const e = parsed.data;
  return {
    databaseUrl: e.DATABASE_URL,
    jwtSecret: e.JWT_SECRET,
    openrouter: { apiKey: e.OPENROUTER_API_KEY, model: e.OPENROUTER_MODEL, endpoint: e.OPENROUTER_ENDPOINT },
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @ai-chat/backend test src/test/config.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add backend/src/config.ts backend/src/test/config.test.ts
git commit -m "feat(backend): add zod-validated env config"
```

---

## Task 6: Prisma schema and first migration

**Files:**
- Create: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/` (generated by prisma)

- [ ] **Step 1: Ensure a local Postgres is reachable**

Run: `docker run -d --rm --name ai-chat-pg-bootstrap -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=ai_chat -p 5432:5432 postgres:17-alpine`
Wait ~3s, then: `docker exec ai-chat-pg-bootstrap pg_isready -U postgres`
Expected: `accepting connections`.

- [ ] **Step 2: Create `backend/prisma/schema.prisma`**

```prisma
generator client {
  provider        = "prisma-client-js"
  previewFeatures = ["clientExtensions"]
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

enum Channel {
  WEB
  WHATSAPP
  INSTAGRAM
}

enum ConvStatus {
  OPEN
  CLOSED
}

enum MsgRole {
  USER
  ASSISTANT
  SYSTEM
}

model Organization {
  id            String         @id @default(cuid())
  name          String
  slug          String         @unique
  createdAt     DateTime       @default(now())
  users         User[]
  prompts       Prompt[]
  conversations Conversation[]
  messages      Message[]
}

model User {
  id           String         @id @default(cuid())
  orgId        String
  org          Organization   @relation(fields: [orgId], references: [id], onDelete: Cascade)
  email        String         @unique
  passwordHash String
  name         String
  avatarUrl    String?
  createdAt    DateTime       @default(now())
  conversations Conversation[]

  @@index([orgId, email])
}

model Prompt {
  id            String         @id @default(cuid())
  orgId         String
  org           Organization   @relation(fields: [orgId], references: [id], onDelete: Cascade)
  name          String
  systemPrompt  String
  isDefault     Boolean        @default(false)
  isBuiltIn     Boolean        @default(false)
  createdAt     DateTime       @default(now())
  conversations Conversation[]

  @@index([orgId])
}

model Conversation {
  id              String     @id @default(cuid())
  orgId           String
  org             Organization @relation(fields: [orgId], references: [id], onDelete: Cascade)
  userId          String
  user            User       @relation(fields: [userId], references: [id], onDelete: Cascade)
  promptId        String
  prompt          Prompt     @relation(fields: [promptId], references: [id])
  channel         Channel    @default(WEB)
  status          ConvStatus @default(OPEN)
  rating          Int?
  startedAt       DateTime   @default(now())
  closedAt        DateTime?
  durationSeconds Int?
  messages        Message[]

  @@index([orgId, startedAt(sort: Desc)])
  @@index([orgId, status])
  @@index([orgId, rating])
}

model Message {
  id             String       @id @default(cuid())
  conversationId String
  conversation   Conversation @relation(fields: [conversationId], references: [id], onDelete: Cascade)
  orgId          String
  org            Organization @relation(fields: [orgId], references: [id], onDelete: Cascade)
  role           MsgRole
  content        String
  promptSnapshot String?
  tokenCount     Int?
  latencyMs      Int?
  createdAt      DateTime     @default(now())

  @@index([conversationId, createdAt])
  @@index([orgId, createdAt(sort: Desc)])
  @@index([orgId, role])
}
```

- [ ] **Step 3: Run the first migration against the local DB**

Run: `DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ai_chat pnpm --filter @ai-chat/backend exec prisma migrate dev --name init`
Expected: creates `backend/prisma/migrations/<timestamp>_init/migration.sql`, applies it, generates the client, no errors.

- [ ] **Step 4: Verify the schema landed**

Run: `docker exec ai-chat-pg-bootstrap psql -U postgres -d ai_chat -c "\dt"`
Expected: lists `Organization`, `User`, `Prompt`, `Conversation`, `Message`, plus `_prisma_migrations`.

- [ ] **Step 5: Clean up the bootstrap container**

Run: `docker stop ai-chat-pg-bootstrap`
(The docker-compose postgres service will take over in Task 21.)

- [ ] **Step 6: Commit**

```bash
git add backend/prisma/schema.prisma backend/prisma/migrations/
git commit -m "feat(backend): add prisma schema and initial migration"
```

---

## Task 7: Async request context + tenancy extension

**Files:**
- Create: `backend/src/tenancy/context.ts`
- Create: `backend/src/tenancy/extension.ts`
- Create: `backend/src/test/tenancy-extension.test.ts`

- [ ] **Step 1: Write the failing test**

File: `backend/src/test/tenancy-extension.test.ts`

```ts
import { describe, expect, it } from 'vitest';
import { withOrgContext, getCurrentOrgId } from '../tenancy/context.js';
import { buildTenancyExtension } from '../tenancy/extension.js';

describe('orgContext', () => {
  it('returns undefined outside any context', () => {
    expect(getCurrentOrgId()).toBeUndefined();
  });

  it('exposes the orgId inside withOrgContext', () => {
    const value = withOrgContext('org_abc', () => getCurrentOrgId());
    expect(value).toBe('org_abc');
  });
});

describe('buildTenancyExtension', () => {
  it('injects orgId into where clauses for tenant-scoped models', () => {
    const captured: any[] = [];
    const ext = buildTenancyExtension();
    const fakeQuery = async (args: any) => {
      captured.push(args);
      return [];
    };

    withOrgContext('org_acme', async () => {
      await ext.query.$allModels.findMany({
        model: 'Conversation',
        operation: 'findMany',
        args: { where: { status: 'OPEN' } },
        query: fakeQuery,
      });
    });

    expect(captured[0].where).toEqual({ status: 'OPEN', orgId: 'org_acme' });
  });

  it('does not inject for non-tenant models (Organization)', () => {
    const captured: any[] = [];
    const ext = buildTenancyExtension();
    const fakeQuery = async (args: any) => {
      captured.push(args);
      return [];
    };

    withOrgContext('org_acme', async () => {
      await ext.query.$allModels.findMany({
        model: 'Organization',
        operation: 'findMany',
        args: { where: { slug: 'acme' } },
        query: fakeQuery,
      });
    });

    expect(captured[0].where).toEqual({ slug: 'acme' });
  });

  it('throws if tenant-scoped query runs without an org context', () => {
    const ext = buildTenancyExtension();
    return expect(
      ext.query.$allModels.findMany({
        model: 'Conversation',
        operation: 'findMany',
        args: { where: {} },
        query: async () => [],
      })
    ).rejects.toThrow(/org context/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @ai-chat/backend test src/test/tenancy-extension.test.ts`
Expected: FAIL — modules do not exist.

- [ ] **Step 3: Create `backend/src/tenancy/context.ts`**

```ts
import { AsyncLocalStorage } from 'node:async_hooks';

interface Store {
  orgId: string;
}

const storage = new AsyncLocalStorage<Store>();

export function withOrgContext<T>(orgId: string, fn: () => T): T {
  return storage.run({ orgId }, fn);
}

export function getCurrentOrgId(): string | undefined {
  return storage.getStore()?.orgId;
}
```

- [ ] **Step 4: Create `backend/src/tenancy/extension.ts`**

```ts
import { getCurrentOrgId } from './context.js';

const TENANT_MODELS = new Set([
  'User',
  'Prompt',
  'Conversation',
  'Message',
]);

const READ_OPS = new Set(['findFirst', 'findUnique', 'findMany', 'count', 'aggregate', 'groupBy']);
const WRITE_OPS = new Set(['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany']);

export function buildTenancyExtension() {
  return {
    query: {
      $allModels: {
        async findMany({ model, operation, args, query }: any) {
          return scopedQuery({ model, operation, args, query });
        },
        async findFirst({ model, operation, args, query }: any) {
          return scopedQuery({ model, operation, args, query });
        },
        async findUnique({ model, operation, args, query }: any) {
          return scopedQuery({ model, operation, args, query });
        },
        async count({ model, operation, args, query }: any) {
          return scopedQuery({ model, operation, args, query });
        },
        async aggregate({ model, operation, args, query }: any) {
          return scopedQuery({ model, operation, args, query });
        },
        async groupBy({ model, operation, args, query }: any) {
          return scopedQuery({ model, operation, args, query });
        },
        async updateMany({ model, operation, args, query }: any) {
          return scopedQuery({ model, operation, args, query });
        },
        async deleteMany({ model, operation, args, query }: any) {
          return scopedQuery({ model, operation, args, query });
        },
      },
    },
  };
}

async function scopedQuery({ model, operation, args, query }: any) {
  if (!TENANT_MODELS.has(model)) return query(args);
  const orgId = getCurrentOrgId();
  if (!orgId) {
    throw new Error(`Missing org context for ${model}.${operation}`);
  }
  const nextArgs = { ...args, where: { ...(args?.where ?? {}), orgId } };
  return query(nextArgs);
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `pnpm --filter @ai-chat/backend test src/test/tenancy-extension.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 6: Commit**

```bash
git add backend/src/tenancy/ backend/src/test/tenancy-extension.test.ts
git commit -m "feat(backend): add tenancy context and prisma extension"
```

---

## Task 8: Wire Prisma client with the tenancy extension

**Files:**
- Create: `backend/src/db.ts`

- [ ] **Step 1: Create `backend/src/db.ts`**

```ts
import { PrismaClient } from '@prisma/client';
import { buildTenancyExtension } from './tenancy/extension.js';

const base = new PrismaClient({ log: ['warn', 'error'] });

export const prisma = base.$extends(buildTenancyExtension() as any);
export type Prisma = typeof prisma;
```

- [ ] **Step 2: Confirm backend still type-checks**

Run: `pnpm --filter @ai-chat/backend lint`
Expected: exit 0.

- [ ] **Step 3: Commit**

```bash
git add backend/src/db.ts
git commit -m "feat(backend): wire extended prisma client"
```

---

## Task 9: Cross-org isolation integration test (against real DB)

**Files:**
- Create: `backend/src/test/helpers.ts`
- Create: `backend/src/test/tenancy-isolation.test.ts`
- Create: `backend/vitest.config.ts`

This test requires a running Postgres. It's gated on the `DATABASE_URL` env var — if not set, the test is skipped so unit tests still run locally without docker.

- [ ] **Step 1: Create `backend/vitest.config.ts`**

```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    testTimeout: 15000,
    hookTimeout: 15000,
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
  },
});
```

- [ ] **Step 2: Create `backend/src/test/helpers.ts`**

```ts
import { PrismaClient } from '@prisma/client';
import { buildTenancyExtension } from '../tenancy/extension.js';

export const hasDatabase = Boolean(process.env.DATABASE_URL);

export function makeRawPrisma() {
  return new PrismaClient({ log: ['warn', 'error'] });
}

export function makeScopedPrisma() {
  return new PrismaClient({ log: ['warn', 'error'] }).$extends(buildTenancyExtension() as any);
}

export async function resetDb(raw: PrismaClient) {
  await raw.message.deleteMany({});
  await raw.conversation.deleteMany({});
  await raw.prompt.deleteMany({});
  await raw.user.deleteMany({});
  await raw.organization.deleteMany({});
}
```

- [ ] **Step 3: Write the failing test**

File: `backend/src/test/tenancy-isolation.test.ts`

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { hasDatabase, makeRawPrisma, makeScopedPrisma, resetDb } from './helpers.js';
import { withOrgContext } from '../tenancy/context.js';

const d = hasDatabase ? describe : describe.skip;

d('tenancy isolation (real DB)', () => {
  let raw: PrismaClient;
  let acmeId = '';
  let globexId = '';

  beforeAll(async () => {
    raw = makeRawPrisma();
    await resetDb(raw);

    const acme = await raw.organization.create({ data: { name: 'Acme', slug: 'acme' } });
    const globex = await raw.organization.create({ data: { name: 'Globex', slug: 'globex' } });
    acmeId = acme.id;
    globexId = globex.id;

    await raw.user.createMany({
      data: [
        { orgId: acmeId, email: 'a@acme.test', passwordHash: 'x', name: 'Alice' },
        { orgId: globexId, email: 'g@globex.test', passwordHash: 'x', name: 'Greg' },
      ],
    });

    const acmePrompt = await raw.prompt.create({
      data: { orgId: acmeId, name: 'acme prompt', systemPrompt: 'hi', isDefault: true, isBuiltIn: true },
    });
    const globexPrompt = await raw.prompt.create({
      data: { orgId: globexId, name: 'globex prompt', systemPrompt: 'hi', isDefault: true, isBuiltIn: true },
    });

    const acmeUser = await raw.user.findFirstOrThrow({ where: { orgId: acmeId } });
    const globexUser = await raw.user.findFirstOrThrow({ where: { orgId: globexId } });

    await raw.conversation.create({
      data: { orgId: acmeId, userId: acmeUser.id, promptId: acmePrompt.id, channel: 'WEB' },
    });
    await raw.conversation.create({
      data: { orgId: globexId, userId: globexUser.id, promptId: globexPrompt.id, channel: 'WEB' },
    });
  });

  afterAll(async () => {
    await resetDb(raw);
    await raw.$disconnect();
  });

  it('Acme context only sees Acme users, conversations, prompts, messages', async () => {
    const scoped = makeScopedPrisma();
    await withOrgContext(acmeId, async () => {
      const users = await scoped.user.findMany();
      const convos = await scoped.conversation.findMany();
      const prompts = await scoped.prompt.findMany();
      const messages = await scoped.message.findMany();

      expect(users).toHaveLength(1);
      expect(users[0]!.email).toBe('a@acme.test');
      expect(convos).toHaveLength(1);
      expect(prompts).toHaveLength(1);
      expect(messages).toHaveLength(0);

      for (const u of users) expect(u.orgId).toBe(acmeId);
      for (const c of convos) expect(c.orgId).toBe(acmeId);
    });
    await scoped.$disconnect();
  });

  it('Globex context only sees Globex data', async () => {
    const scoped = makeScopedPrisma();
    await withOrgContext(globexId, async () => {
      const users = await scoped.user.findMany();
      expect(users).toHaveLength(1);
      expect(users[0]!.email).toBe('g@globex.test');
    });
    await scoped.$disconnect();
  });

  it('queries outside any org context are rejected', async () => {
    const scoped = makeScopedPrisma();
    await expect(scoped.conversation.findMany()).rejects.toThrow(/org context/);
    await scoped.$disconnect();
  });
});
```

- [ ] **Step 4: Run the test against a local Postgres**

Run:
```bash
docker run -d --rm --name ai-chat-pg-test -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=ai_chat -p 5432:5432 postgres:17-alpine
sleep 3
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ai_chat pnpm --filter @ai-chat/backend exec prisma migrate deploy
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ai_chat pnpm --filter @ai-chat/backend test src/test/tenancy-isolation.test.ts
```
Expected: 3 tests pass.

- [ ] **Step 5: Clean up**

Run: `docker stop ai-chat-pg-test`

- [ ] **Step 6: Commit**

```bash
git add backend/vitest.config.ts backend/src/test/helpers.ts backend/src/test/tenancy-isolation.test.ts
git commit -m "test(backend): add cross-org prisma isolation test"
```

---

## Task 10: JWT sign and verify

**Files:**
- Create: `backend/src/auth/jwt.ts`
- Create: `backend/src/test/jwt.test.ts`

- [ ] **Step 1: Write the failing test**

File: `backend/src/test/jwt.test.ts`

```ts
import { describe, expect, it } from 'vitest';
import { signToken, verifyToken } from '../auth/jwt.js';

const SECRET = 'x'.repeat(32);

describe('jwt', () => {
  it('signs and verifies a token round-trip', async () => {
    const token = await signToken({ sub: 'u1', orgId: 'o1', email: 'a@b.c', name: 'A' }, SECRET);
    const payload = await verifyToken(token, SECRET);
    expect(payload.sub).toBe('u1');
    expect(payload.orgId).toBe('o1');
    expect(payload.email).toBe('a@b.c');
    expect(payload.name).toBe('A');
  });

  it('rejects a token signed with a different secret', async () => {
    const token = await signToken({ sub: 'u1', orgId: 'o1', email: 'a@b.c', name: 'A' }, SECRET);
    await expect(verifyToken(token, 'y'.repeat(32))).rejects.toThrow();
  });

  it('rejects a malformed token', async () => {
    await expect(verifyToken('not.a.jwt', SECRET)).rejects.toThrow();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @ai-chat/backend test src/test/jwt.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Create `backend/src/auth/jwt.ts`**

```ts
import { SignJWT, jwtVerify } from 'jose';

export interface JwtPayload {
  sub: string;
  orgId: string;
  email: string;
  name: string;
}

const ISS = 'ai-chat-dashboard';
const AUD = 'ai-chat-dashboard';
const ALG = 'HS256';

function keyFrom(secret: string) {
  return new TextEncoder().encode(secret);
}

export async function signToken(payload: JwtPayload, secret: string): Promise<string> {
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: ALG })
    .setSubject(payload.sub)
    .setIssuedAt()
    .setIssuer(ISS)
    .setAudience(AUD)
    .setExpirationTime('24h')
    .sign(keyFrom(secret));
}

export async function verifyToken(token: string, secret: string): Promise<JwtPayload> {
  const { payload } = await jwtVerify(token, keyFrom(secret), { issuer: ISS, audience: AUD });
  if (typeof payload.sub !== 'string' || typeof payload.orgId !== 'string'
      || typeof payload.email !== 'string' || typeof payload.name !== 'string') {
    throw new Error('invalid token payload');
  }
  return { sub: payload.sub, orgId: payload.orgId, email: payload.email, name: payload.name };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @ai-chat/backend test src/test/jwt.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add backend/src/auth/jwt.ts backend/src/test/jwt.test.ts
git commit -m "feat(backend): add jwt sign and verify"
```

---

## Task 11: Argon2 password hashing

**Files:**
- Create: `backend/src/auth/password.ts`
- Create: `backend/src/test/password.test.ts`

- [ ] **Step 1: Write the failing test**

File: `backend/src/test/password.test.ts`

```ts
import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../auth/password.js';

describe('password', () => {
  it('hashes and verifies a password', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(hash).not.toContain('correct');
    expect(await verifyPassword('correct horse battery staple', hash)).toBe(true);
  });

  it('rejects a wrong password', async () => {
    const hash = await hashPassword('password123');
    expect(await verifyPassword('password124', hash)).toBe(false);
  });

  it('returns different hashes for the same password (salt)', async () => {
    const a = await hashPassword('same');
    const b = await hashPassword('same');
    expect(a).not.toBe(b);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @ai-chat/backend test src/test/password.test.ts`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Create `backend/src/auth/password.ts`**

```ts
import argon2 from 'argon2';

export async function hashPassword(plain: string): Promise<string> {
  return argon2.hash(plain, { type: argon2.argon2id });
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @ai-chat/backend test src/test/password.test.ts`
Expected: PASS (3 tests). Note argon2 is slow; each hash takes ~100ms.

- [ ] **Step 5: Commit**

```bash
git add backend/src/auth/password.ts backend/src/test/password.test.ts
git commit -m "feat(backend): add argon2 password hashing"
```

---

## Task 12: Auth middleware preHandler

**Files:**
- Create: `backend/src/auth/middleware.ts`

- [ ] **Step 1: Create `backend/src/auth/middleware.ts`**

```ts
import type { FastifyReply, FastifyRequest } from 'fastify';
import { verifyToken, type JwtPayload } from './jwt.js';

declare module 'fastify' {
  interface FastifyRequest {
    user?: JwtPayload;
  }
}

export function makeRequireAuth(secret: string) {
  return async function requireAuth(req: FastifyRequest, reply: FastifyReply) {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      return reply.code(401).send({ error: 'missing_token' });
    }
    const token = header.slice('Bearer '.length);
    try {
      const payload = await verifyToken(token, secret);
      req.user = payload;
    } catch {
      return reply.code(401).send({ error: 'invalid_token' });
    }
  };
}
```

- [ ] **Step 2: Type-check**

Run: `pnpm --filter @ai-chat/backend lint`
Expected: exit 0.

- [ ] **Step 3: Commit**

```bash
git add backend/src/auth/middleware.ts
git commit -m "feat(backend): add fastify auth preHandler"
```

---

## Task 13: Auth routes — login, me, logout

**Files:**
- Create: `backend/src/auth/routes.ts`
- Modify: `backend/src/server.ts`
- Create: `backend/src/test/auth-routes.test.ts`

- [ ] **Step 1: Create `backend/src/auth/routes.ts`**

```ts
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { LoginRequest, LoginResponse, MeResponse } from '@ai-chat/shared';
import type { PrismaClient } from '@prisma/client';
import { signToken } from './jwt.js';
import { verifyPassword } from './password.js';
import { makeRequireAuth } from './middleware.js';
import { withOrgContext } from '../tenancy/context.js';

const LoginBody = z.object({
  email: z.email(),
  password: z.string().min(1),
});

interface Deps {
  prisma: PrismaClient; // raw — auth needs to query Users across orgs during login
  jwtSecret: string;
}

export async function registerAuthRoutes(app: FastifyInstance, deps: Deps) {
  const requireAuth = makeRequireAuth(deps.jwtSecret);

  app.post('/api/auth/login', async (req, reply) => {
    const parsed = LoginBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_body' });
    }
    const { email, password } = parsed.data;

    const user = await deps.prisma.user.findUnique({
      where: { email },
      include: { org: true },
    });
    if (!user) return reply.code(401).send({ error: 'invalid_credentials' });

    const ok = await verifyPassword(password, user.passwordHash);
    if (!ok) return reply.code(401).send({ error: 'invalid_credentials' });

    const token = await signToken(
      { sub: user.id, orgId: user.orgId, email: user.email, name: user.name },
      deps.jwtSecret
    );

    const body: LoginResponse = {
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        avatarUrl: user.avatarUrl ?? null,
        orgId: user.orgId,
        orgName: user.org.name,
      },
    };
    return body;
  });

  app.get('/api/auth/me', { preHandler: [requireAuth] }, async (req, reply) => {
    const u = req.user!;
    const user = await withOrgContext(u.orgId, () =>
      deps.prisma.user.findUnique({ where: { id: u.sub }, include: { org: true } })
    );
    if (!user) return reply.code(404).send({ error: 'user_not_found' });
    const body: MeResponse = {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        avatarUrl: user.avatarUrl ?? null,
        orgId: user.orgId,
        orgName: user.org.name,
      },
    };
    return body;
  });

  app.post('/api/auth/logout', { preHandler: [requireAuth] }, async (_req, reply) => {
    return reply.code(204).send();
  });
}
```

Note: the login route uses the **raw** `PrismaClient`, not the extended one, because the user row must be fetched before we know which org the request belongs to. Once the token is signed and subsequent requests arrive with `Authorization: Bearer`, the middleware sets the org context and the extended client takes over for everything else. The `/me` route uses `withOrgContext` explicitly since it runs inside a request that already has a valid token.

- [ ] **Step 2: Modify `backend/src/server.ts` to wire the routes**

```ts
import Fastify from 'fastify';
import { PrismaClient } from '@prisma/client';
import { loadConfig } from './config.js';
import { registerAuthRoutes } from './auth/routes.js';

export async function buildApp() {
  const config = loadConfig();
  const rawPrisma = new PrismaClient({ log: ['warn', 'error'] });

  const app = Fastify({ logger: { level: config.logLevel } });
  app.decorate('config', config);
  app.decorate('prisma', rawPrisma);

  app.get('/health', async () => ({ status: 'ok' }));

  await registerAuthRoutes(app, { prisma: rawPrisma, jwtSecret: config.jwtSecret });

  app.addHook('onClose', async () => {
    await rawPrisma.$disconnect();
  });

  return app;
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const app = await buildApp();
  const port = Number(process.env.PORT ?? 8080);
  await app.listen({ port, host: '0.0.0.0' });
  app.log.info(`listening on ${port}`);
}
```

- [ ] **Step 3: Write the integration test**

File: `backend/src/test/auth-routes.test.ts`

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../server.js';
import { hashPassword } from '../auth/password.js';
import { hasDatabase, resetDb } from './helpers.js';

const d = hasDatabase ? describe : describe.skip;

d('auth routes', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: PrismaClient;

  beforeAll(async () => {
    process.env.JWT_SECRET = 'x'.repeat(32);
    process.env.OPENROUTER_API_KEY = 'sk-or-fake';
    raw = new PrismaClient();
    await resetDb(raw);

    const org = await raw.organization.create({ data: { name: 'Acme', slug: 'acme' } });
    await raw.user.create({
      data: {
        orgId: org.id,
        email: 'analyst@acme.test',
        passwordHash: await hashPassword('password123'),
        name: 'Ana Analyst',
      },
    });

    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
    await resetDb(raw);
    await raw.$disconnect();
  });

  it('POST /api/auth/login returns a token for valid creds', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'analyst@acme.test', password: 'password123' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.token).toBeTypeOf('string');
    expect(body.user.email).toBe('analyst@acme.test');
    expect(body.user.orgName).toBe('Acme');
  });

  it('POST /api/auth/login 401s on bad password', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'analyst@acme.test', password: 'wrong' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('GET /api/auth/me 401s without a token', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(res.statusCode).toBe(401);
  });

  it('GET /api/auth/me returns the current user with a valid token', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'analyst@acme.test', password: 'password123' },
    });
    const token = login.json().token as string;

    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBe('analyst@acme.test');
  });

  it('POST /api/auth/logout returns 204 with a valid token', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'analyst@acme.test', password: 'password123' },
    });
    const token = login.json().token as string;
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(204);
  });
});
```

- [ ] **Step 4: Run the test against the local DB**

Run:
```bash
docker run -d --rm --name ai-chat-pg-test -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=ai_chat -p 5432:5432 postgres:17-alpine
sleep 3
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ai_chat pnpm --filter @ai-chat/backend exec prisma migrate deploy
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ai_chat JWT_SECRET=$(printf 'x%.0s' {1..32}) OPENROUTER_API_KEY=fake pnpm --filter @ai-chat/backend test src/test/auth-routes.test.ts
docker stop ai-chat-pg-test
```
Expected: 5 tests pass.

- [ ] **Step 5: Commit**

```bash
git add backend/src/auth/routes.ts backend/src/server.ts backend/src/test/auth-routes.test.ts
git commit -m "feat(backend): add auth login/me/logout routes"
```

---

## Task 14: WebSocket server with auth on upgrade + ping/pong echo

**Files:**
- Create: `backend/src/ws/server.ts`
- Modify: `backend/src/server.ts`
- Create: `backend/src/test/ws-auth.test.ts`

- [ ] **Step 1: Create `backend/src/ws/server.ts`**

```ts
import type { FastifyInstance } from 'fastify';
import fastifyWebsocket from '@fastify/websocket';
import type { ClientMsg, ServerMsg } from '@ai-chat/shared';
import { verifyToken, type JwtPayload } from '../auth/jwt.js';

interface WsDeps {
  jwtSecret: string;
}

export async function registerWsServer(app: FastifyInstance, deps: WsDeps) {
  await app.register(fastifyWebsocket);

  app.get('/ws', { websocket: true }, async (socket, req) => {
    const token = (req.query as any)?.token as string | undefined;
    let user: JwtPayload;
    try {
      if (!token) throw new Error('missing_token');
      user = await verifyToken(token, deps.jwtSecret);
    } catch {
      socket.close(1008, 'unauthorized');
      return;
    }

    const send = (msg: ServerMsg) => socket.send(JSON.stringify(msg));

    socket.on('message', (raw) => {
      let parsed: ClientMsg;
      try {
        parsed = JSON.parse(raw.toString()) as ClientMsg;
      } catch {
        return;
      }
      if (parsed.type === 'ping') {
        send({ type: 'pong' });
        return;
      }
      // chat.send is handled in sub-project 2 — no-op for Foundation
    });

    // Attach user to socket for future use
    (socket as any).user = user;
  });
}
```

- [ ] **Step 2: Modify `backend/src/server.ts` to register the WS server**

Find the line `await registerAuthRoutes(app, { prisma: rawPrisma, jwtSecret: config.jwtSecret });` and add immediately after:

```ts
  await registerWsServer(app, { jwtSecret: config.jwtSecret });
```

And add the import at the top:

```ts
import { registerWsServer } from './ws/server.js';
```

- [ ] **Step 3: Write the failing test**

File: `backend/src/test/ws-auth.test.ts`

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../server.js';
import { hashPassword } from '../auth/password.js';
import { hasDatabase, resetDb } from './helpers.js';

const d = hasDatabase ? describe : describe.skip;

d('ws auth', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: PrismaClient;
  let port = 0;
  let token = '';

  beforeAll(async () => {
    process.env.JWT_SECRET = 'x'.repeat(32);
    process.env.OPENROUTER_API_KEY = 'sk-or-fake';

    raw = new PrismaClient();
    await resetDb(raw);
    const org = await raw.organization.create({ data: { name: 'Acme', slug: 'acme' } });
    await raw.user.create({
      data: {
        orgId: org.id,
        email: 'analyst@acme.test',
        passwordHash: await hashPassword('password123'),
        name: 'Ana',
      },
    });

    app = await buildApp();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    if (!addr || typeof addr === 'string') throw new Error('no address');
    port = addr.port;

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'analyst@acme.test', password: 'password123' },
    });
    token = login.json().token;
  });

  afterAll(async () => {
    await app.close();
    await resetDb(raw);
    await raw.$disconnect();
  });

  it('rejects a WS upgrade without a token', async () => {
    await new Promise<void>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      ws.on('close', (code) => {
        expect(code).toBe(1008);
        resolve();
      });
      ws.on('error', () => {});
    });
  });

  it('rejects a WS upgrade with a bad token', async () => {
    await new Promise<void>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=not.a.jwt`);
      ws.on('close', (code) => {
        expect(code).toBe(1008);
        resolve();
      });
      ws.on('error', () => {});
    });
  });

  it('accepts a WS upgrade with a valid token and echoes pong', async () => {
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
      ws.on('open', () => ws.send(JSON.stringify({ type: 'ping' })));
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        try {
          expect(msg).toEqual({ type: 'pong' });
          ws.close();
          resolve();
        } catch (e) {
          reject(e);
        }
      });
      ws.on('error', reject);
    });
  });
});
```

Note: `ws` is already a dep of `@fastify/websocket`, but add it explicitly to backend's devDependencies for the test's import.

- [ ] **Step 4: Install `ws` as a dev dep**

Run: `pnpm --filter @ai-chat/backend add -D ws @types/ws`

- [ ] **Step 5: Run the WS test**

Run:
```bash
docker run -d --rm --name ai-chat-pg-test -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=ai_chat -p 5432:5432 postgres:17-alpine
sleep 3
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ai_chat pnpm --filter @ai-chat/backend exec prisma migrate deploy
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ai_chat JWT_SECRET=$(printf 'x%.0s' {1..32}) OPENROUTER_API_KEY=fake pnpm --filter @ai-chat/backend test src/test/ws-auth.test.ts
docker stop ai-chat-pg-test
```
Expected: 3 tests pass.

- [ ] **Step 6: Commit**

```bash
git add backend/src/ws/ backend/src/server.ts backend/src/test/ws-auth.test.ts backend/package.json pnpm-lock.yaml
git commit -m "feat(backend): add websocket server with jwt handshake and ping/pong"
```

---

## Task 15: Seed script (orgs, users, prompts, conversations, messages)

**Files:**
- Create: `backend/prisma/seed.ts`

- [ ] **Step 1: Create `backend/prisma/seed.ts`**

```ts
import { PrismaClient, type Channel, type ConvStatus, type MsgRole } from '@prisma/client';
import argon2 from 'argon2';

const prisma = new PrismaClient();

const BUILTIN_PROMPTS = [
  { name: 'Asistente profesional', systemPrompt: 'Eres un asistente profesional, claro y conciso. Respondes en español neutro.', isDefault: true },
  { name: 'Joven simpático', systemPrompt: 'Eres un asistente joven y simpático, usas lenguaje casual y emojis ocasionalmente. 😊', isDefault: false },
  { name: 'Viejo tradicional', systemPrompt: 'Eres un asistente formal y tradicional, usas vocabulario cuidado y respondes con cortesía anticuada.', isDefault: false },
  { name: 'Gringo aprendiendo español', systemPrompt: 'You are an American learning Spanish. Mix English and Spanish palabras, sometimes bad grammar, muy funny.', isDefault: false },
];

const CHANNELS: Channel[] = ['WEB', 'WHATSAPP', 'INSTAGRAM'];

function pickChannel(): Channel {
  const r = Math.random();
  if (r < 0.6) return 'WEB';
  if (r < 0.85) return 'WHATSAPP';
  return 'INSTAGRAM';
}

function pickRating(): number {
  // Weighted: lots of 4s/5s, a few 1s/2s
  const weights = [1, 1, 2, 4, 5];
  const total = weights.reduce((a, b) => a + b, 0);
  let r = Math.random() * total;
  for (let i = 0; i < weights.length; i++) {
    r -= weights[i]!;
    if (r <= 0) return i + 1;
  }
  return 5;
}

function randomPastDate(maxDaysAgo: number): Date {
  const ms = Math.random() * maxDaysAgo * 24 * 3600 * 1000;
  return new Date(Date.now() - ms);
}

async function seedOrg(slug: string, name: string) {
  const org = await prisma.organization.create({ data: { slug, name } });

  const passwordHash = await argon2.hash('password123', { type: argon2.argon2id });

  const [analyst, ops] = await Promise.all([
    prisma.user.create({
      data: { orgId: org.id, email: `analyst@${slug}.test`, passwordHash, name: 'Ana Analyst' },
    }),
    prisma.user.create({
      data: { orgId: org.id, email: `ops@${slug}.test`, passwordHash, name: 'Oscar Ops' },
    }),
  ]);

  const prompts = await Promise.all(
    BUILTIN_PROMPTS.map((p) =>
      prisma.prompt.create({
        data: { orgId: org.id, name: p.name, systemPrompt: p.systemPrompt, isDefault: p.isDefault, isBuiltIn: true },
      })
    )
  );
  const defaultPrompt = prompts.find((p) => p.isDefault)!;

  const users = [analyst, ops];

  const CONV_COUNT = 20;
  for (let i = 0; i < CONV_COUNT; i++) {
    const user = users[i % users.length]!;
    const prompt = prompts[i % prompts.length]!;
    const channel = pickChannel();
    const startedAt = randomPastDate(30);
    const isClosed = Math.random() < 0.7;
    const status: ConvStatus = isClosed ? 'CLOSED' : 'OPEN';
    const rating = isClosed ? pickRating() : null;
    const durationSeconds = isClosed ? Math.floor(60 + Math.random() * 540) : null;
    const closedAt = isClosed ? new Date(startedAt.getTime() + (durationSeconds ?? 0) * 1000) : null;

    const conversation = await prisma.conversation.create({
      data: {
        orgId: org.id,
        userId: user.id,
        promptId: prompt.id,
        channel,
        status,
        rating,
        startedAt,
        closedAt,
        durationSeconds,
      },
    });

    const msgCount = 3 + Math.floor(Math.random() * 6);
    for (let m = 0; m < msgCount; m++) {
      const role: MsgRole = m % 2 === 0 ? 'USER' : 'ASSISTANT';
      const createdAt = new Date(startedAt.getTime() + m * 15 * 1000);
      await prisma.message.create({
        data: {
          conversationId: conversation.id,
          orgId: org.id,
          role,
          content: role === 'USER' ? sampleUserMessage(m) : sampleAssistantMessage(m),
          promptSnapshot: role === 'USER' ? prompt.systemPrompt : null,
          tokenCount: role === 'ASSISTANT' ? 20 + Math.floor(Math.random() * 80) : null,
          latencyMs: role === 'ASSISTANT' ? 300 + Math.floor(Math.random() * 1200) : null,
          createdAt,
        },
      });
    }
  }

  // Silence "unused var" warning — defaultPrompt is reserved for future seeding of active conversations
  void defaultPrompt;
}

function sampleUserMessage(i: number): string {
  const samples = [
    '¿Podrías ayudarme con mi pedido?',
    'No encuentro mi factura del mes pasado.',
    '¿Cuánto tarda el envío a Santiago?',
    'El producto llegó dañado, ¿cómo hago una devolución?',
    '¿Tienen stock del modelo azul?',
    '¿Puedo cambiar mi método de pago?',
    'No recibí el código de descuento prometido.',
  ];
  return samples[i % samples.length]!;
}

function sampleAssistantMessage(i: number): string {
  const samples = [
    'Claro, con gusto te ayudo. ¿Puedes darme tu número de pedido?',
    'He revisado tu cuenta y encontré la factura. Te la envío por email.',
    'El envío a Santiago demora entre 2 y 5 días hábiles.',
    'Lamento escuchar eso. Inicio el proceso de devolución ahora mismo.',
    'Sí, tenemos stock del modelo azul en talla M y L.',
    'Por supuesto, puedes cambiar tu método de pago desde tu perfil.',
    'Revisé tu cuenta y veo el cupón aplicado. Ya lo corregí.',
  ];
  return samples[i % samples.length]!;
}

async function main() {
  console.log('Resetting database...');
  await prisma.message.deleteMany({});
  await prisma.conversation.deleteMany({});
  await prisma.prompt.deleteMany({});
  await prisma.user.deleteMany({});
  await prisma.organization.deleteMany({});

  console.log('Seeding Acme...');
  await seedOrg('acme', 'Acme Corp');
  console.log('Seeding Globex...');
  await seedOrg('globex', 'Globex Inc');

  console.log('Done.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
```

- [ ] **Step 2: Run the seed script against the local DB**

Run:
```bash
docker run -d --rm --name ai-chat-pg-seed -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=ai_chat -p 5432:5432 postgres:17-alpine
sleep 3
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ai_chat pnpm --filter @ai-chat/backend exec prisma migrate deploy
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ai_chat pnpm --filter @ai-chat/backend exec tsx prisma/seed.ts
```
Expected: "Resetting database..." → "Seeding Acme..." → "Seeding Globex..." → "Done."

- [ ] **Step 3: Sanity-check the data**

Run: `docker exec ai-chat-pg-seed psql -U postgres -d ai_chat -c "SELECT COUNT(*) FROM \"Conversation\";"`
Expected: 40.

Run: `docker exec ai-chat-pg-seed psql -U postgres -d ai_chat -c "SELECT \"channel\", COUNT(*) FROM \"Conversation\" GROUP BY \"channel\";"`
Expected: three rows (WEB, WHATSAPP, INSTAGRAM) with WEB dominant.

- [ ] **Step 4: Clean up**

Run: `docker stop ai-chat-pg-seed`

- [ ] **Step 5: Commit**

```bash
git add backend/prisma/seed.ts
git commit -m "feat(backend): add seed with 2 orgs users prompts and conversations"
```

---

## Task 16: Frontend package with Vite + React + Tailwind

**Files:**
- Create: `frontend/package.json`
- Create: `frontend/tsconfig.json`
- Create: `frontend/tsconfig.node.json`
- Create: `frontend/vite.config.ts`
- Create: `frontend/index.html`
- Create: `frontend/src/main.tsx`
- Create: `frontend/src/App.tsx`
- Create: `frontend/src/styles/globals.css` (Tailwind v4 CSS-first config)

- [ ] **Step 1: Create `frontend/package.json`**

```json
{
  "name": "@ai-chat/frontend",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite --host 0.0.0.0",
    "build": "tsc -b && vite build",
    "preview": "vite preview",
    "lint": "tsc --noEmit",
    "test": "echo 'no tests yet'"
  },
  "dependencies": {
    "@ai-chat/shared": "workspace:*",
    "react": "^19.0.0",
    "react-dom": "^19.0.0"
  },
  "devDependencies": {
    "@tailwindcss/vite": "^4.0.0",
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "@vitejs/plugin-react": "^4.3.4",
    "tailwindcss": "^4.0.0",
    "typescript": "^5.7.0",
    "vite": "^6.0.0"
  }
}
```

- [ ] **Step 2: Install frontend deps**

Run: `pnpm install`
Expected: installs without errors.

- [ ] **Step 3: Create `frontend/tsconfig.json`**

```json
{
  "extends": "../tsconfig.base.json",
  "compilerOptions": {
    "jsx": "react-jsx",
    "types": ["vite/client"],
    "noEmit": true,
    "baseUrl": ".",
    "paths": { "@/*": ["src/*"] }
  },
  "include": ["src"],
  "references": [{ "path": "../shared" }, { "path": "./tsconfig.node.json" }]
}
```

- [ ] **Step 4: Create `frontend/tsconfig.node.json`**

```json
{
  "extends": "../tsconfig.base.json",
  "compilerOptions": {
    "noEmit": true,
    "moduleResolution": "Bundler",
    "types": ["node"]
  },
  "include": ["vite.config.ts"]
}
```

- [ ] **Step 5: Create `frontend/vite.config.ts`**

Tailwind v4 integrates through its own Vite plugin — no `postcss.config.js`, no `tailwind.config.ts`.

```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    host: '0.0.0.0',
    proxy: {
      '/api': { target: 'http://backend:8080', changeOrigin: true },
      '/ws': { target: 'ws://backend:8080', ws: true },
    },
  },
});
```

- [ ] **Step 6: Create `frontend/index.html`**

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>AI Chat Dashboard</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

- [ ] **Step 7: Create `frontend/src/styles/globals.css`**

Tailwind v4 uses a single `@import` and CSS-first config via `@theme` blocks (optional here — defaults are fine for Foundation).

```css
@import "tailwindcss";

html, body, #root { height: 100%; }
body { font-family: system-ui, -apple-system, sans-serif; }
```

- [ ] **Step 8: Create `frontend/src/App.tsx`**

```tsx
import type { UserDTO } from '@ai-chat/shared';

// Importing a shared type verifies cross-package TS wiring works at build time.
// The actual authenticated shell lands in sub-project 4.
const _typeCheck: UserDTO | null = null;
void _typeCheck;

export default function App() {
  return (
    <div className="flex h-full items-center justify-center bg-slate-50 text-slate-700">
      <div className="text-center">
        <h1 className="text-2xl font-semibold">AI Chat Dashboard</h1>
        <p className="mt-2 text-sm text-slate-500">Foundation build — full shell lands in sub-project 4.</p>
      </div>
    </div>
  );
}
```

- [ ] **Step 9: Create `frontend/src/main.tsx`**

```tsx
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.js';
import './styles/globals.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
```

- [ ] **Step 10: Type-check frontend**

Run: `pnpm --filter @ai-chat/frontend lint`
Expected: exit 0.

- [ ] **Step 11: Verify the build works**

Run: `pnpm --filter @ai-chat/frontend build`
Expected: Vite writes to `frontend/dist/` with no errors.

- [ ] **Step 12: Commit**

```bash
git add frontend/ pnpm-lock.yaml
git commit -m "feat(frontend): bootstrap vite react tailwind skeleton"
```

---

## Task 17: Backend Dockerfile (dev target)

**Files:**
- Create: `backend/Dockerfile`
- Create: `backend/.dockerignore`

- [ ] **Step 1: Create `backend/.dockerignore`**

```
node_modules
dist
.env
.env.*
```

- [ ] **Step 2: Create `backend/Dockerfile`**

```dockerfile
# ---- base image with pnpm ----
FROM node:24-alpine AS base
RUN corepack enable && corepack prepare pnpm@10.0.0 --activate
WORKDIR /app

# ---- dev target ----
FROM base AS dev
# Native deps for argon2
RUN apk add --no-cache python3 make g++
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY shared/package.json ./shared/
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/
RUN pnpm install --frozen-lockfile
COPY shared ./shared
COPY backend ./backend
WORKDIR /app/backend
RUN pnpm exec prisma generate
EXPOSE 8080
CMD ["pnpm", "dev"]
```

- [ ] **Step 3: Build the image**

Run: `docker build -f backend/Dockerfile --target dev -t ai-chat-backend:dev .`
Expected: build succeeds. First build may take a few minutes for argon2 native compile.

- [ ] **Step 4: Commit**

```bash
git add backend/Dockerfile backend/.dockerignore
git commit -m "build(backend): add dev dockerfile"
```

---

## Task 18: Frontend Dockerfile (dev target)

**Files:**
- Create: `frontend/Dockerfile`
- Create: `frontend/.dockerignore`

- [ ] **Step 1: Create `frontend/.dockerignore`**

```
node_modules
dist
```

- [ ] **Step 2: Create `frontend/Dockerfile`**

```dockerfile
FROM node:24-alpine AS base
RUN corepack enable && corepack prepare pnpm@10.0.0 --activate
WORKDIR /app

FROM base AS dev
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY shared/package.json ./shared/
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/
RUN pnpm install --frozen-lockfile
COPY shared ./shared
COPY frontend ./frontend
WORKDIR /app/frontend
EXPOSE 5173
CMD ["pnpm", "dev"]
```

- [ ] **Step 3: Build the image**

Run: `docker build -f frontend/Dockerfile --target dev -t ai-chat-frontend:dev .`
Expected: build succeeds.

- [ ] **Step 4: Commit**

```bash
git add frontend/Dockerfile frontend/.dockerignore
git commit -m "build(frontend): add dev dockerfile"
```

---

## Task 19: Observability config stubs (prometheus + grafana)

**Files:**
- Create: `observability/prometheus/prometheus.yml`
- Create: `observability/grafana/provisioning/datasources/prometheus.yml`
- Create: `observability/grafana/provisioning/dashboards/default.yml`
- Create: `observability/grafana/dashboards/.gitkeep`

- [ ] **Step 1: Create `observability/prometheus/prometheus.yml`**

```yaml
global:
  scrape_interval: 15s
  evaluation_interval: 15s

scrape_configs:
  - job_name: 'backend'
    static_configs:
      - targets: ['backend:8080']
    metrics_path: /metrics
```

- [ ] **Step 2: Create `observability/grafana/provisioning/datasources/prometheus.yml`**

```yaml
apiVersion: 1
datasources:
  - name: Prometheus
    type: prometheus
    access: proxy
    url: http://prometheus:9090
    isDefault: true
    editable: false
```

- [ ] **Step 3: Create `observability/grafana/provisioning/dashboards/default.yml`**

```yaml
apiVersion: 1
providers:
  - name: 'default'
    orgId: 1
    folder: ''
    type: file
    disableDeletion: false
    editable: true
    updateIntervalSeconds: 30
    options:
      path: /var/lib/grafana/dashboards
```

- [ ] **Step 4: Create `observability/grafana/dashboards/.gitkeep`**

Empty file — the actual dashboard JSON lands in sub-project 6.

- [ ] **Step 5: Register `fastify-metrics` in the backend so `/metrics` exists**

Modify `backend/src/server.ts`. Add import at the top:

```ts
import fastifyMetrics from 'fastify-metrics';
```

Inside `buildApp`, after `const app = Fastify(...)` and before `app.get('/health', ...)`:

```ts
  await app.register(fastifyMetrics, { endpoint: '/metrics' });
```

- [ ] **Step 6: Commit**

```bash
git add observability/ backend/src/server.ts
git commit -m "feat: add observability stubs and /metrics endpoint"
```

---

## Task 20: docker-compose.yml

**Files:**
- Create: `docker-compose.yml`
- Create: `.env.example`

- [ ] **Step 1: Create `.env.example`**

```
# Backend
DATABASE_URL=postgresql://postgres:postgres@postgres:5432/ai_chat
JWT_SECRET=change-me-to-a-long-random-string-at-least-32-chars
OPENROUTER_API_KEY=sk-or-your-key-here
OPENROUTER_MODEL=meta-llama/llama-3.2-3b-instruct:free
PORT=8080
LOG_LEVEL=info

# Seed users (documented only — set in backend/prisma/seed.ts)
# analyst@acme.test / password123
# ops@acme.test / password123
# analyst@globex.test / password123
# ops@globex.test / password123
```

- [ ] **Step 2: Create `docker-compose.yml`**

```yaml
services:
  postgres:
    image: postgres:17-alpine
    environment:
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: postgres
      POSTGRES_DB: ai_chat
    volumes:
      - pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres"]
      interval: 5s
      timeout: 3s
      retries: 10
    ports:
      - "5432:5432"

  backend:
    build:
      context: .
      dockerfile: backend/Dockerfile
      target: dev
    environment:
      DATABASE_URL: postgresql://postgres:postgres@postgres:5432/ai_chat
      JWT_SECRET: ${JWT_SECRET:-dev-secret-change-in-prod-at-least-32-chars}
      OPENROUTER_API_KEY: ${OPENROUTER_API_KEY}
      OPENROUTER_MODEL: ${OPENROUTER_MODEL:-meta-llama/llama-3.2-3b-instruct:free}
      PORT: "8080"
      LOG_LEVEL: info
    volumes:
      - ./backend/src:/app/backend/src
      - ./backend/prisma:/app/backend/prisma
      - ./shared/src:/app/shared/src
    depends_on:
      postgres:
        condition: service_healthy
    ports:
      - "8080:8080"

  frontend:
    build:
      context: .
      dockerfile: frontend/Dockerfile
      target: dev
    environment:
      VITE_API_URL: http://localhost:8080
      VITE_WS_URL: ws://localhost:8080/ws
    volumes:
      - ./frontend/src:/app/frontend/src
      - ./frontend/index.html:/app/frontend/index.html
      - ./shared/src:/app/shared/src
    ports:
      - "5173:5173"

  prometheus:
    image: prom/prometheus:latest
    volumes:
      - ./observability/prometheus:/etc/prometheus
    ports:
      - "9090:9090"

  grafana:
    image: grafana/grafana:latest
    environment:
      GF_SECURITY_ADMIN_PASSWORD: admin
      GF_AUTH_ANONYMOUS_ENABLED: "true"
      GF_AUTH_ANONYMOUS_ORG_ROLE: Viewer
    volumes:
      - ./observability/grafana/provisioning:/etc/grafana/provisioning
      - ./observability/grafana/dashboards:/var/lib/grafana/dashboards
    depends_on:
      - prometheus
    ports:
      - "3000:3000"

volumes:
  pgdata:
```

- [ ] **Step 3: Create a local `.env` and set a dummy OpenRouter key**

Run: `cp .env.example .env`
Then edit `.env`: set `OPENROUTER_API_KEY=sk-or-test` (any non-empty string — Foundation doesn't call the API).

- [ ] **Step 4: Boot the stack**

Run: `docker compose up -d`
Expected: all 5 services start. `docker compose ps` should show `postgres`, `backend`, `frontend`, `prometheus`, `grafana` as `Up` (or `Up (healthy)` for postgres).

- [ ] **Step 5: Run migrations and seed through the running backend**

Run: `docker compose exec backend pnpm --filter @ai-chat/backend exec prisma migrate deploy`
Expected: "All migrations have been successfully applied."

Run: `docker compose exec backend pnpm --filter @ai-chat/backend exec tsx prisma/seed.ts`
Expected: "Done."

- [ ] **Step 6: Smoke-test each service**

Run: `curl -s localhost:8080/health`
Expected: `{"status":"ok"}`

Run: `curl -s localhost:8080/metrics | head -5`
Expected: Prometheus-format metrics starting with `# HELP ...`.

Run: `curl -s -X POST localhost:8080/api/auth/login -H 'Content-Type: application/json' -d '{"email":"analyst@acme.test","password":"password123"}'`
Expected: JSON with `token` and `user.orgName: "Acme Corp"`.

Run: `curl -s localhost:5173 | head -20`
Expected: HTML containing `<div id="root">` and the Vite dev-server inject script.

Run: `curl -s localhost:3000/api/health`
Expected: `{"database":"ok","version":"..."}` (Grafana anonymous health).

Run: `curl -s localhost:9090/-/ready`
Expected: `Prometheus Server is Ready.`.

- [ ] **Step 7: Take the stack down**

Run: `docker compose down`

- [ ] **Step 8: Commit**

```bash
git add docker-compose.yml .env.example
git commit -m "build: add docker-compose stack for local dev"
```

---

## Task 21: README with setup instructions

**Files:**
- Create: `README.md`

- [ ] **Step 1: Create `README.md`**

````markdown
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
| Postgres | `postgresql://postgres:postgres@localhost:5432/ai_chat` |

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
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ai_chat \
  JWT_SECRET=$(printf 'x%.0s' {1..32}) \
  OPENROUTER_API_KEY=fake \
  pnpm --filter @ai-chat/backend test
```

## Architecture decisions

See [the Foundation design doc](./docs/superpowers/specs/2026-04-09-foundation-design.md) for the full rationale. Quick summary:

- **Multi-tenancy:** shared schema with `org_id` on every tenant-owned row, enforced by a Prisma client extension reading `orgId` from async-local storage. Isolation is a single chokepoint (`backend/src/tenancy/extension.ts`) verified by integration tests.
- **Monorepo:** pnpm workspaces — `shared/` (types only), `backend/` (Fastify + Prisma), `frontend/` (Vite + React).
- **Auth:** HS256 JWT, access-only (24h), argon2id passwords. Token travels as `Authorization: Bearer` on REST and as `?token=` query param on the WS upgrade.
- **Streaming:** single multiplexed WebSocket connection per client, discriminated-union protocol typed in `@ai-chat/shared`. Chat streaming itself lands in sub-project 2.
- **Deployment target:** Northflank free tier via Terraform, with the frontend bundled into the backend image as static assets (single service slot). Infra lands in sub-project 7.
- **Observability:** Prometheus + Grafana in docker-compose, dashboard provisioning lands in sub-project 6. Observability is local-only per the spec's literal reading.

## Out of scope for Foundation

- Chat streaming, analytics queries, frontend feature views, Prometheus custom metrics + Grafana dashboards, Terraform, CI pipeline, signup flow.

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
````

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs: add README with setup and architecture summary"
```

---

## Task 22: Full stack smoke test

**Purpose:** One manual verification run that proves every piece of the Foundation works end-to-end. This is a gate, not a commit.

- [ ] **Step 1: Bring everything up from scratch**

Run:
```bash
docker compose down -v
docker compose up -d --build
sleep 10
docker compose exec backend pnpm --filter @ai-chat/backend exec prisma migrate deploy
docker compose exec backend pnpm --filter @ai-chat/backend exec tsx prisma/seed.ts
```
Expected: all services healthy, migrations applied, seed prints "Done."

- [ ] **Step 2: Verify the tenancy extension blocks cross-org reads via the HTTP surface**

Run (Acme login):
```bash
ACME_TOKEN=$(curl -s -X POST localhost:8080/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"analyst@acme.test","password":"password123"}' | jq -r .token)
curl -s localhost:8080/api/auth/me -H "Authorization: Bearer $ACME_TOKEN" | jq .user.orgName
```
Expected: `"Acme Corp"`.

Run (Globex login):
```bash
GLOBEX_TOKEN=$(curl -s -X POST localhost:8080/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"analyst@globex.test","password":"password123"}' | jq -r .token)
curl -s localhost:8080/api/auth/me -H "Authorization: Bearer $GLOBEX_TOKEN" | jq .user.orgName
```
Expected: `"Globex Inc"`.

- [ ] **Step 3: Verify WS auth + ping/pong**

Using `wscat` (install with `npm i -g wscat` if needed):

```bash
wscat -c "ws://localhost:8080/ws?token=$ACME_TOKEN"
# in the interactive prompt, paste:
{"type":"ping"}
```
Expected: server responds with `{"type":"pong"}`.

- [ ] **Step 4: Verify observability is booting**

Run: `curl -s localhost:8080/metrics | grep -c http_request_duration_seconds`
Expected: non-zero.

Open `http://localhost:3000` in a browser. Expected: Grafana loads, anonymous viewer can see an empty Dashboards list (no dashboards yet — those land in sub-project 6). Datasource `Prometheus` should be listed under Connections.

- [ ] **Step 5: Full test suite**

Run: `docker compose exec -e OPENROUTER_API_KEY=fake -e JWT_SECRET=$(printf 'x%.0s' {1..32}) backend pnpm --filter @ai-chat/backend test`
Expected: all tests pass — config (3), tenancy extension (5), tenancy isolation (3), jwt (3), password (3), auth routes (5), ws auth (3). Total: 25 tests passing.

- [ ] **Step 6: Bring the stack down**

Run: `docker compose down`

- [ ] **Step 7: No commit** — this task is a verification gate only. If everything passes, Foundation is done.

---

## Spec Coverage Check

Walking through the Foundation spec's "delivers" list:

| Spec requirement | Implemented by |
|---|---|
| Monorepo skeleton compiling | Tasks 1–3, 4, 16 |
| `docker-compose up` booting 6 services | Tasks 19, 20 (+ Task 22 gate) |
| Prisma schema + migration | Task 6 |
| Seed script (2 orgs, 4 users, 8 prompts, ~40 conversations, messages) | Task 15 |
| `POST /api/auth/login` + `GET /api/auth/me` | Task 13 |
| WebSocket with JWT auth + ping/pong | Task 14 |
| Prisma tenancy extension enforcing org_id | Tasks 7, 8 |
| Integration test for cross-org isolation | Task 9 |
| Frontend booting to empty Vite app importing shared types | Task 16 |
| `/metrics` endpoint for Prometheus | Task 19 (fastify-metrics registration) |
| README with setup + architecture summary | Task 21 |
| End-to-end smoke test gate | Task 22 |

## Out of Scope (confirmed — lands in later sub-projects)

- Chat streaming implementation (sub-project 2)
- Analytics queries (sub-project 3)
- Frontend auth flow, sidebar, routing (sub-project 4)
- Frontend feature views (sub-project 5)
- Custom Prometheus metrics + Grafana dashboard JSON (sub-project 6)
- Terraform + Northflank + CI pipeline (sub-project 7)
