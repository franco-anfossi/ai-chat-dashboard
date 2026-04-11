# Frontend Feature Views Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement the five protected feature pages (`/resumen`, `/conversaciones`, `/conversaciones/:id`, `/analytics`, `/configuracion`) of the AI Chat Dashboard, plus the narrow backend additions they require (conversation CRUD, prompt CRUD, `/api/config/ai`, WS fan-out hub).

**Architecture:** Fastify plugins register new REST routes reusing the existing tenancy-scoped Prisma client and `withOrgContext` helper. A new WS hub broadcasts `conversation.created` / `conversation.updated` to every socket in an org. The React frontend consumes the REST surface through a TanStack-Query-backed `api` client, and the live streaming `ChatDetail` page uses the existing `useWsSubscription` / `useWsSend` hooks with a small `persisted + streamingContent` state machine.

**Tech Stack:** Fastify 5 + Prisma 6 + zod + vitest (backend) · React 19 + React Router 7 + TanStack Query 5 + Recharts + date-fns + Tailwind 4 + shadcn/ui (frontend) · `@ai-chat/shared` TS types.

**Spec:** [`docs/superpowers/specs/2026-04-10-frontend-views-design.md`](../specs/2026-04-10-frontend-views-design.md)

---

## File Structure

### Files to create

**Backend:**
- `backend/src/ws/hub.ts` — per-org socket registry + `publish(orgId, msg)`
- `backend/src/conversations/routes.ts` — REST routes for conversations
- `backend/src/conversations/dto.ts` — `toConversationDTO()` mapper
- `backend/src/prompts/routes.ts` — REST routes for prompts
- `backend/src/prompts/service.ts` — prompt queries
- `backend/src/config/routes.ts` — `GET /api/config/ai`
- `backend/src/test/conversations-routes.test.ts`
- `backend/src/test/prompts-routes.test.ts`
- `backend/src/test/config-ai-routes.test.ts`
- `backend/src/test/ws-hub.test.ts`

**Frontend:**
- `frontend/src/lib/queries.ts` — TanStack Query key factory
- `frontend/src/lib/global-ws-handlers.tsx` — WS → cache bridge
- `frontend/src/lib/format.ts` — date/duration/rating helpers
- `frontend/src/components/ui/{table,select,badge,tabs,textarea,dialog,popover,calendar,tooltip,progress}.tsx` — shadcn additions
- `frontend/src/components/KpiCard.tsx`
- `frontend/src/components/ConversationFilters.tsx`
- `frontend/src/components/ChatComposer.tsx`
- `frontend/src/components/StarRating.tsx`
- `frontend/src/components/PromptCard.tsx`

### Files to modify

- `shared/src/domain.ts` — extend `ConversationDTO` with `user` and `messageCount`
- `backend/src/conversations/service.ts` — add list/create/rate/detail helpers
- `backend/src/ws/server.ts` — wire the hub on connect / disconnect
- `backend/src/server.ts` — register new routes + hub
- `frontend/src/lib/api.ts` — add conversations, prompts, analytics, config resource groups
- `frontend/src/router.tsx` — mount `<GlobalWsHandlers />` inside `ProtectedLayout`
- `frontend/src/pages/Resumen.tsx` — full implementation
- `frontend/src/pages/Conversaciones.tsx` — full implementation
- `frontend/src/pages/ChatDetail.tsx` — full implementation
- `frontend/src/pages/Analytics.tsx` — full implementation
- `frontend/src/pages/Configuracion.tsx` — full implementation
- `frontend/package.json` — add deps via pnpm
- `frontend/src/styles/globals.css` — add `--chart-1..--chart-5` if missing

---

## Phase A — Backend

### Task A1: Extend `ConversationDTO` and update backend mapper

**Files:**
- Modify: `shared/src/domain.ts`
- Create: `backend/src/conversations/dto.ts`

- [ ] **Step 1: Add fields to `ConversationDTO`**

Edit `shared/src/domain.ts` so `ConversationDTO` becomes:

```ts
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
  user: { id: string; name: string };
  messageCount: number;
}
```

- [ ] **Step 2: Create the DTO mapper**

Write `backend/src/conversations/dto.ts`:

```ts
import type { ConversationDTO } from '@ai-chat/shared';

type Row = {
  id: string;
  userId: string;
  promptId: string;
  channel: ConversationDTO['channel'];
  status: ConversationDTO['status'];
  rating: number | null;
  startedAt: Date;
  closedAt: Date | null;
  durationSeconds: number | null;
  user: { id: string; name: string };
  _count?: { messages: number };
};

export function toConversationDTO(row: Row, messageCount?: number): ConversationDTO {
  return {
    id: row.id,
    userId: row.userId,
    promptId: row.promptId,
    channel: row.channel,
    status: row.status,
    rating: row.rating,
    startedAt: row.startedAt.toISOString(),
    closedAt: row.closedAt ? row.closedAt.toISOString() : null,
    durationSeconds: row.durationSeconds,
    user: { id: row.user.id, name: row.user.name },
    messageCount: messageCount ?? row._count?.messages ?? 0,
  };
}
```

- [ ] **Step 3: Rebuild shared package and typecheck**

Run: `pnpm --filter @ai-chat/shared build && pnpm --filter @ai-chat/backend exec tsc --noEmit`
Expected: clean exit. If the backend fails to typecheck, the failures come from `ws/server.ts` or `conversations/service.ts` — check if they reference `ConversationDTO` construction. They don't touch the new fields, so the build should pass.

- [ ] **Step 4: Commit**

```bash
git add shared/src/domain.ts backend/src/conversations/dto.ts
git commit -m "feat(shared): add user + messageCount to ConversationDTO"
```

---

### Task A2: Build the WS hub

**Files:**
- Create: `backend/src/ws/hub.ts`
- Create: `backend/src/test/ws-hub.test.ts`

- [ ] **Step 1: Write the failing test**

Create `backend/src/test/ws-hub.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { createWsHub } from '../ws/hub.js';
import type { ServerMsg } from '@ai-chat/shared';

describe('ws hub', () => {
  it('publishes messages only to sockets in the same org', () => {
    const hub = createWsHub();
    const acmeA: ServerMsg[] = [];
    const acmeB: ServerMsg[] = [];
    const globex: ServerMsg[] = [];

    const unsubA = hub.subscribe('org-acme', (m) => acmeA.push(m));
    const unsubB = hub.subscribe('org-acme', (m) => acmeB.push(m));
    hub.subscribe('org-globex', (m) => globex.push(m));

    hub.publish('org-acme', { type: 'pong' });
    expect(acmeA).toHaveLength(1);
    expect(acmeB).toHaveLength(1);
    expect(globex).toHaveLength(0);

    unsubA();
    hub.publish('org-acme', { type: 'pong' });
    expect(acmeA).toHaveLength(1);
    expect(acmeB).toHaveLength(2);

    unsubB();
    hub.publish('org-acme', { type: 'pong' });
    expect(acmeB).toHaveLength(2);
  });

  it('is safe to publish to an org with no subscribers', () => {
    const hub = createWsHub();
    expect(() => hub.publish('empty', { type: 'pong' })).not.toThrow();
  });
});
```

- [ ] **Step 2: Run it — expect failure**

Run: `pnpm --filter @ai-chat/backend test -- ws-hub`
Expected: FAIL — module `../ws/hub.js` not found.

- [ ] **Step 3: Implement the hub**

Create `backend/src/ws/hub.ts`:

```ts
import type { ServerMsg } from '@ai-chat/shared';

export type WsSubscriber = (msg: ServerMsg) => void;

export interface WsHub {
  subscribe(orgId: string, subscriber: WsSubscriber): () => void;
  publish(orgId: string, msg: ServerMsg): void;
}

export function createWsHub(): WsHub {
  const byOrg = new Map<string, Set<WsSubscriber>>();

  return {
    subscribe(orgId, subscriber) {
      let set = byOrg.get(orgId);
      if (!set) {
        set = new Set();
        byOrg.set(orgId, set);
      }
      set.add(subscriber);
      return () => {
        const current = byOrg.get(orgId);
        if (!current) return;
        current.delete(subscriber);
        if (current.size === 0) byOrg.delete(orgId);
      };
    },
    publish(orgId, msg) {
      const set = byOrg.get(orgId);
      if (!set) return;
      for (const fn of set) fn(msg);
    },
  };
}
```

- [ ] **Step 4: Run the test — expect pass**

Run: `pnpm --filter @ai-chat/backend test -- ws-hub`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/ws/hub.ts backend/src/test/ws-hub.test.ts
git commit -m "feat(ws): add per-org pub/sub hub"
```

---

### Task A3: Wire the hub into the WS server

**Files:**
- Modify: `backend/src/ws/server.ts`

- [ ] **Step 1: Add hub to `WsDeps` and subscribe on connect**

Replace the relevant parts of `backend/src/ws/server.ts`:

```ts
import { createWsHub, type WsHub } from './hub.js';
// ...
export interface WsDeps {
  jwtSecret: string;
  prisma: ScopedPrisma;
  streamChatCompletion: StreamChatCompletion;
  model: string;
  metrics: AiMetricsHook;
  hub: WsHub;
}
```

Inside the `/ws` connection handler, right after `deps.metrics.wsConnectionsInc();`:

```ts
const unsubscribe = deps.hub.subscribe(user.orgId, (msg) => send(msg));
```

And inside `socket.on('close', ...)` at the top of the body:

```ts
unsubscribe();
```

- [ ] **Step 2: Typecheck**

Run: `pnpm --filter @ai-chat/backend exec tsc --noEmit`
Expected: clean. `server.ts` will now fail to compile because `buildApp` doesn't pass `hub` — that's the next task.

- [ ] **Step 3: Add hub to `buildApp`**

In `backend/src/server.ts`, after `const metrics = buildAiMetrics();`, add:

```ts
const hub = createWsHub();
```

Add the import at the top:

```ts
import { createWsHub } from './ws/hub.js';
```

Pass `hub` to `registerWsServer`:

```ts
await registerWsServer(app, {
  jwtSecret: config.jwtSecret,
  prisma: scopedPrisma,
  streamChatCompletion,
  model: config.openrouter.model,
  metrics,
  hub,
});
```

Export `hub` from `buildApp` so routes can use it. Change the return to:

```ts
return Object.assign(app, { hub });
```

And update the `buildApp` return type signature implicitly (it's inferred). Callers read `app.hub` to publish.

- [ ] **Step 4: Typecheck and run existing WS tests**

Run: `pnpm --filter @ai-chat/backend exec tsc --noEmit`
Expected: clean.

Run: `pnpm --filter @ai-chat/backend test -- ws-auth ws-chat`
Expected: existing WS tests still pass. If `ws-chat.test.ts` constructs `WsDeps` directly it needs a `hub: createWsHub()` added. Check the test and patch if needed.

- [ ] **Step 5: Commit**

```bash
git add backend/src/ws/server.ts backend/src/server.ts
git commit -m "feat(ws): subscribe each socket to the org hub on connect"
```

---

### Task A4: Add conversation service helpers

**Files:**
- Modify: `backend/src/conversations/service.ts`

- [ ] **Step 1: Append list/detail/create/rate helpers**

Append to `backend/src/conversations/service.ts`:

```ts
import type { ConversationDTO, ListConversationsQuery, Paginated } from '@ai-chat/shared';
import { toConversationDTO } from './dto.js';

const CONVERSATION_INCLUDE = {
  user: { select: { id: true, name: true } },
  _count: { select: { messages: true } },
} as const;

export interface ListConversationsArgs extends ListConversationsQuery {}

export async function listConversations(
  prisma: ScopedPrisma,
  args: ListConversationsArgs,
): Promise<Paginated<ConversationDTO>> {
  const page = Math.max(1, args.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, args.pageSize ?? 20));

  const where: any = {};
  if (args.status) where.status = args.status;
  if (args.channel) where.channel = args.channel;
  if (typeof args.minRating === 'number') where.rating = { gte: args.minRating };
  if (args.from || args.to) {
    where.startedAt = {};
    if (args.from) where.startedAt.gte = new Date(args.from);
    if (args.to) where.startedAt.lte = new Date(args.to);
  }

  const [rows, total] = await Promise.all([
    prisma.conversation.findMany({
      where,
      include: CONVERSATION_INCLUDE,
      orderBy: { startedAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.conversation.count({ where }),
  ]);

  return {
    data: rows.map((r: any) => toConversationDTO(r)),
    total,
    page,
    pageSize,
  };
}

export async function getConversationDetail(
  prisma: ScopedPrisma,
  id: string,
): Promise<{ conversation: ConversationDTO; messages: any[] } | null> {
  const row = await prisma.conversation.findFirst({
    where: { id },
    include: {
      ...CONVERSATION_INCLUDE,
      messages: { orderBy: { createdAt: 'asc' } },
    },
  });
  if (!row) return null;
  const conversation = toConversationDTO(row, row.messages.length);
  const messages = row.messages.map((m: any) => ({
    id: m.id,
    conversationId: m.conversationId,
    role: m.role,
    content: m.content,
    promptSnapshot: m.promptSnapshot ?? null,
    createdAt: m.createdAt.toISOString(),
    tokenCount: m.tokenCount ?? null,
    latencyMs: m.latencyMs ?? null,
  }));
  return { conversation, messages };
}

export async function createConversation(
  prisma: ScopedPrisma,
  args: { userId: string; orgId: string; promptId?: string },
): Promise<ConversationDTO> {
  let promptId = args.promptId;
  if (!promptId) {
    const def = await prisma.prompt.findFirst({ where: { isDefault: true } });
    if (!def) throw new Error('no_default_prompt');
    promptId = def.id;
  }
  const row = await prisma.conversation.create({
    data: {
      orgId: args.orgId,
      userId: args.userId,
      promptId,
      channel: 'WEB',
      status: 'OPEN',
      startedAt: new Date(),
    },
    include: CONVERSATION_INCLUDE,
  });
  return toConversationDTO(row);
}

export async function rateConversation(
  prisma: ScopedPrisma,
  id: string,
  rating: 1 | 2 | 3 | 4 | 5,
): Promise<ConversationDTO | null> {
  const existing = await prisma.conversation.findFirst({ where: { id } });
  if (!existing) return null;
  const closedAt = new Date();
  const durationSeconds = Math.max(
    0,
    Math.round((closedAt.getTime() - existing.startedAt.getTime()) / 1000),
  );
  const row = await prisma.conversation.update({
    where: { id },
    data: { rating, status: 'CLOSED', closedAt, durationSeconds },
    include: CONVERSATION_INCLUDE,
  });
  return toConversationDTO(row);
}
```

- [ ] **Step 2: Typecheck**

Run: `pnpm --filter @ai-chat/backend exec tsc --noEmit`
Expected: clean.

- [ ] **Step 3: Commit**

```bash
git add backend/src/conversations/service.ts
git commit -m "feat(conversations): add list/detail/create/rate service helpers"
```

---

### Task A5: Write conversation-routes integration test

**Files:**
- Create: `backend/src/test/conversations-routes.test.ts`

- [ ] **Step 1: Write the failing test**

Create `backend/src/test/conversations-routes.test.ts`:

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../server.js';
import { signToken } from '../auth/jwt.js';
import { hasDatabase, resetDb } from './helpers.js';

const d = hasDatabase ? describe : describe.skip;

d('conversation routes', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: PrismaClient;
  let acmeToken: string;
  let globexToken: string;
  let acmeUserId: string;
  let acmeConvId: string;
  let globexConvId: string;
  let acmePromptId: string;

  beforeAll(async () => {
    process.env.JWT_SECRET = 'x'.repeat(32);
    process.env.OPENROUTER_API_KEY = 'sk-or-fake';
    raw = new PrismaClient();
    await resetDb(raw);

    const acme = await raw.organization.create({ data: { name: 'Acme', slug: 'acme' } });
    const globex = await raw.organization.create({ data: { name: 'Globex', slug: 'globex' } });

    const acmePrompt = await raw.prompt.create({
      data: { orgId: acme.id, name: 'Default', systemPrompt: 'be helpful', isDefault: true, isBuiltIn: true },
    });
    const globexPrompt = await raw.prompt.create({
      data: { orgId: globex.id, name: 'Default', systemPrompt: 'be helpful', isDefault: true, isBuiltIn: true },
    });
    acmePromptId = acmePrompt.id;

    const acmeUser = await raw.user.create({
      data: { orgId: acme.id, email: 'a@acme.test', passwordHash: 'x', name: 'Ana' },
    });
    const globexUser = await raw.user.create({
      data: { orgId: globex.id, email: 'g@globex.test', passwordHash: 'x', name: 'Glenn' },
    });
    acmeUserId = acmeUser.id;

    const acmeConv = await raw.conversation.create({
      data: {
        orgId: acme.id,
        userId: acmeUser.id,
        promptId: acmePrompt.id,
        channel: 'WEB',
        status: 'OPEN',
        startedAt: new Date('2026-04-01T10:00:00Z'),
      },
    });
    acmeConvId = acmeConv.id;

    const globexConv = await raw.conversation.create({
      data: {
        orgId: globex.id,
        userId: globexUser.id,
        promptId: globexPrompt.id,
        channel: 'WEB',
        status: 'OPEN',
        startedAt: new Date('2026-04-01T10:00:00Z'),
      },
    });
    globexConvId = globexConv.id;

    acmeToken = await signToken(
      { sub: acmeUser.id, orgId: acme.id, email: 'a@acme.test', name: 'Ana' },
      process.env.JWT_SECRET!,
    );
    globexToken = await signToken(
      { sub: globexUser.id, orgId: globex.id, email: 'g@globex.test', name: 'Glenn' },
      process.env.JWT_SECRET!,
    );

    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
    await resetDb(raw);
    await raw.$disconnect();
  });

  it('GET /api/conversations lists only the caller org', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/conversations',
      headers: { authorization: `Bearer ${acmeToken}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].id).toBe(acmeConvId);
    expect(body.data[0].user.name).toBe('Ana');
    expect(body.data[0].messageCount).toBe(0);
  });

  it('GET /api/conversations/:id returns 404 for cross-org access', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/conversations/${globexConvId}`,
      headers: { authorization: `Bearer ${acmeToken}` },
    });
    expect(res.statusCode).toBe(404);
  });

  it('POST /api/conversations uses the org default prompt', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/conversations',
      headers: { authorization: `Bearer ${acmeToken}` },
      payload: {},
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.promptId).toBe(acmePromptId);
    expect(body.status).toBe('OPEN');
    expect(body.channel).toBe('WEB');
    expect(body.user.id).toBe(acmeUserId);
  });

  it('POST /api/conversations/:id/rate closes the conversation', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/conversations/${acmeConvId}/rate`,
      headers: { authorization: `Bearer ${acmeToken}` },
      payload: { rating: 5 },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.rating).toBe(5);
    expect(body.status).toBe('CLOSED');
    expect(body.durationSeconds).toBeGreaterThanOrEqual(0);
  });

  it('unauthenticated requests are rejected', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/conversations' });
    expect(res.statusCode).toBe(401);
  });
});
```

- [ ] **Step 2: Run — expect failure**

Run: `DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ai_chat pnpm --filter @ai-chat/backend test -- conversations-routes`
Expected: FAIL — routes not registered.

---

### Task A6: Implement `conversations/routes.ts`

**Files:**
- Create: `backend/src/conversations/routes.ts`
- Modify: `backend/src/server.ts`

- [ ] **Step 1: Write the route file**

Create `backend/src/conversations/routes.ts`:

```ts
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type {
  ConversationDetailResponse,
  CreateConversationRequest,
  Paginated,
  ConversationDTO,
} from '@ai-chat/shared';
import { makeRequireAuth } from '../auth/middleware.js';
import { withOrgContext } from '../tenancy/context.js';
import {
  listConversations,
  getConversationDetail,
  createConversation,
  rateConversation,
} from './service.js';
import type { WsHub } from '../ws/hub.js';

interface Deps {
  prisma: PrismaClient | ReturnType<PrismaClient['$extends']>;
  jwtSecret: string;
  hub: WsHub;
}

const ListQuery = z.object({
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().max(100).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  status: z.enum(['OPEN', 'CLOSED']).optional(),
  minRating: z.coerce.number().int().min(1).max(5).optional(),
  channel: z.enum(['WEB', 'WHATSAPP', 'INSTAGRAM']).optional(),
});

const CreateBody = z.object({
  promptId: z.string().min(1).optional(),
});

const RateBody = z.object({
  rating: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
});

const IdParams = z.object({ id: z.string().min(1) });

export async function registerConversationRoutes(app: FastifyInstance, deps: Deps) {
  const requireAuth = makeRequireAuth(deps.jwtSecret);
  const inOrg = <T>(req: any, fn: () => Promise<T>) => withOrgContext(req.user.orgId, fn);

  app.get('/api/conversations', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_query' });
    return inOrg(req, () => listConversations(deps.prisma, parsed.data)) as Promise<
      Paginated<ConversationDTO>
    >;
  });

  app.get('/api/conversations/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const params = IdParams.safeParse(req.params);
    if (!params.success) return reply.code(400).send({ error: 'invalid_params' });
    const result = await inOrg(req, () =>
      getConversationDetail(deps.prisma, params.data.id),
    );
    if (!result) return reply.code(404).send({ error: 'not_found' });
    return result as ConversationDetailResponse;
  });

  app.post('/api/conversations', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = CreateBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    try {
      const conv = await inOrg(req, () =>
        createConversation(deps.prisma, {
          userId: (req as any).user.sub,
          orgId: (req as any).user.orgId,
          promptId: parsed.data.promptId,
        }),
      );
      deps.hub.publish((req as any).user.orgId, {
        type: 'conversation.created',
        conversation: conv,
      });
      return reply.code(201).send(conv);
    } catch (err: any) {
      if (err?.message === 'no_default_prompt') {
        return reply.code(422).send({ error: 'no_default_prompt' });
      }
      throw err;
    }
  });

  app.post('/api/conversations/:id/rate', { preHandler: [requireAuth] }, async (req, reply) => {
    const params = IdParams.safeParse(req.params);
    if (!params.success) return reply.code(400).send({ error: 'invalid_params' });
    const parsed = RateBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    const updated = await inOrg(req, () =>
      rateConversation(deps.prisma, params.data.id, parsed.data.rating),
    );
    if (!updated) return reply.code(404).send({ error: 'not_found' });
    deps.hub.publish((req as any).user.orgId, {
      type: 'conversation.updated',
      conversation: updated,
    });
    return updated;
  });
}
```

- [ ] **Step 2: Register in `server.ts`**

In `backend/src/server.ts` add the import:

```ts
import { registerConversationRoutes } from './conversations/routes.js';
```

After `registerAnalyticsRoutes(...)`:

```ts
await registerConversationRoutes(app, {
  prisma: scopedPrisma,
  jwtSecret: config.jwtSecret,
  hub,
});
```

- [ ] **Step 3: Run the test**

Run: `DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ai_chat JWT_SECRET=$(printf 'x%.0s' {1..32}) OPENROUTER_API_KEY=fake pnpm --filter @ai-chat/backend test -- conversations-routes`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add backend/src/conversations/routes.ts backend/src/server.ts backend/src/test/conversations-routes.test.ts
git commit -m "feat(api): add /api/conversations list/detail/create/rate"
```

---

### Task A7: Prompts routes

**Files:**
- Create: `backend/src/prompts/service.ts`
- Create: `backend/src/prompts/routes.ts`
- Create: `backend/src/test/prompts-routes.test.ts`
- Modify: `backend/src/server.ts`

- [ ] **Step 1: Write the failing test**

Create `backend/src/test/prompts-routes.test.ts`:

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../server.js';
import { signToken } from '../auth/jwt.js';
import { hasDatabase, resetDb } from './helpers.js';

const d = hasDatabase ? describe : describe.skip;

d('prompt routes', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: PrismaClient;
  let acmeToken: string;

  beforeAll(async () => {
    process.env.JWT_SECRET = 'x'.repeat(32);
    process.env.OPENROUTER_API_KEY = 'sk-or-fake';
    raw = new PrismaClient();
    await resetDb(raw);

    const acme = await raw.organization.create({ data: { name: 'Acme', slug: 'acme' } });
    const globex = await raw.organization.create({ data: { name: 'Globex', slug: 'globex' } });
    await raw.prompt.create({
      data: { orgId: acme.id, name: 'Acme default', systemPrompt: 'a', isDefault: true, isBuiltIn: true },
    });
    await raw.prompt.create({
      data: { orgId: globex.id, name: 'Globex default', systemPrompt: 'g', isDefault: true, isBuiltIn: true },
    });
    const acmeUser = await raw.user.create({
      data: { orgId: acme.id, email: 'a@acme.test', passwordHash: 'x', name: 'Ana' },
    });
    acmeToken = await signToken(
      { sub: acmeUser.id, orgId: acme.id, email: 'a@acme.test', name: 'Ana' },
      process.env.JWT_SECRET!,
    );
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
    await resetDb(raw);
    await raw.$disconnect();
  });

  it('GET /api/prompts returns only the caller org prompts', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/prompts',
      headers: { authorization: `Bearer ${acmeToken}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.prompts).toHaveLength(1);
    expect(body.prompts[0].name).toBe('Acme default');
  });

  it('POST /api/prompts creates a custom prompt', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/prompts',
      headers: { authorization: `Bearer ${acmeToken}` },
      payload: { name: 'Friendly', systemPrompt: 'Be warm.' },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.name).toBe('Friendly');
    expect(body.isBuiltIn).toBe(false);
    expect(body.isDefault).toBe(false);
  });

  it('POST /api/prompts rejects empty name', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/prompts',
      headers: { authorization: `Bearer ${acmeToken}` },
      payload: { name: '', systemPrompt: 'Hi' },
    });
    expect(res.statusCode).toBe(400);
  });
});
```

- [ ] **Step 2: Write the service**

Create `backend/src/prompts/service.ts`:

```ts
import type { PromptDTO } from '@ai-chat/shared';

type ScopedPrisma = any;

function toPromptDTO(row: any): PromptDTO {
  return {
    id: row.id,
    name: row.name,
    systemPrompt: row.systemPrompt,
    isDefault: row.isDefault,
    isBuiltIn: row.isBuiltIn,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listPrompts(prisma: ScopedPrisma): Promise<PromptDTO[]> {
  const rows = await prisma.prompt.findMany({
    orderBy: [{ isDefault: 'desc' }, { isBuiltIn: 'desc' }, { createdAt: 'asc' }],
  });
  return rows.map(toPromptDTO);
}

export async function createPrompt(
  prisma: ScopedPrisma,
  args: { orgId: string; name: string; systemPrompt: string },
): Promise<PromptDTO> {
  const row = await prisma.prompt.create({
    data: {
      orgId: args.orgId,
      name: args.name,
      systemPrompt: args.systemPrompt,
      isDefault: false,
      isBuiltIn: false,
    },
  });
  return toPromptDTO(row);
}
```

- [ ] **Step 3: Write the route file**

Create `backend/src/prompts/routes.ts`:

```ts
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { makeRequireAuth } from '../auth/middleware.js';
import { withOrgContext } from '../tenancy/context.js';
import { listPrompts, createPrompt } from './service.js';

interface Deps {
  prisma: PrismaClient | ReturnType<PrismaClient['$extends']>;
  jwtSecret: string;
}

const CreateBody = z.object({
  name: z.string().trim().min(1).max(80),
  systemPrompt: z.string().min(1).max(4000),
});

export async function registerPromptRoutes(app: FastifyInstance, deps: Deps) {
  const requireAuth = makeRequireAuth(deps.jwtSecret);
  const inOrg = <T>(req: any, fn: () => Promise<T>) => withOrgContext(req.user.orgId, fn);

  app.get('/api/prompts', { preHandler: [requireAuth] }, async (req) =>
    inOrg(req, async () => ({ prompts: await listPrompts(deps.prisma) })),
  );

  app.post('/api/prompts', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = CreateBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    const prompt = await inOrg(req, () =>
      createPrompt(deps.prisma, {
        orgId: (req as any).user.orgId,
        name: parsed.data.name,
        systemPrompt: parsed.data.systemPrompt,
      }),
    );
    return reply.code(201).send(prompt);
  });
}
```

- [ ] **Step 4: Register in `server.ts`**

Add the import and registration call after conversations routes:

```ts
import { registerPromptRoutes } from './prompts/routes.js';
// ...
await registerPromptRoutes(app, { prisma: scopedPrisma, jwtSecret: config.jwtSecret });
```

- [ ] **Step 5: Run the test**

Run: `DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ai_chat JWT_SECRET=$(printf 'x%.0s' {1..32}) OPENROUTER_API_KEY=fake pnpm --filter @ai-chat/backend test -- prompts-routes`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add backend/src/prompts/ backend/src/test/prompts-routes.test.ts backend/src/server.ts
git commit -m "feat(api): add /api/prompts list and create"
```

---

### Task A8: `GET /api/config/ai` route

**Files:**
- Create: `backend/src/config/routes.ts`
- Create: `backend/src/test/config-ai-routes.test.ts`
- Modify: `backend/src/server.ts`

- [ ] **Step 1: Write the failing test**

Create `backend/src/test/config-ai-routes.test.ts`:

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../server.js';
import { signToken } from '../auth/jwt.js';
import { hasDatabase, resetDb } from './helpers.js';

const d = hasDatabase ? describe : describe.skip;

d('GET /api/config/ai', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: PrismaClient;
  let token: string;

  beforeAll(async () => {
    process.env.JWT_SECRET = 'x'.repeat(32);
    process.env.OPENROUTER_API_KEY = 'sk-or-1234567890abcdef';
    process.env.OPENROUTER_MODEL = 'meta-llama/llama-3.2-3b-instruct:free';
    raw = new PrismaClient();
    await resetDb(raw);
    const org = await raw.organization.create({ data: { name: 'Acme', slug: 'acme' } });
    const user = await raw.user.create({
      data: { orgId: org.id, email: 'a@acme.test', passwordHash: 'x', name: 'Ana' },
    });
    token = await signToken(
      { sub: user.id, orgId: org.id, email: 'a@acme.test', name: 'Ana' },
      process.env.JWT_SECRET!,
    );
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
    await resetDb(raw);
    await raw.$disconnect();
  });

  it('returns endpoint, model, and masked key', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/config/ai',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.endpoint).toMatch(/^https?:/);
    expect(body.modelLabel).toBe('meta-llama/llama-3.2-3b-instruct:free');
    expect(body.apiKeyMasked).toMatch(/\*/);
    expect(body.apiKeyMasked).not.toContain('1234567890');
  });

  it('rejects unauthenticated calls', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/config/ai' });
    expect(res.statusCode).toBe(401);
  });
});
```

- [ ] **Step 2: Write the route**

Create `backend/src/config/routes.ts`:

```ts
import type { FastifyInstance } from 'fastify';
import type { ConfigAIResponse } from '@ai-chat/shared';
import { makeRequireAuth } from '../auth/middleware.js';
import type { AppConfig } from '../config.js';

interface Deps {
  config: AppConfig;
  jwtSecret: string;
}

function maskKey(key: string): string {
  if (key.length <= 8) return '****';
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}

export async function registerConfigRoutes(app: FastifyInstance, deps: Deps) {
  const requireAuth = makeRequireAuth(deps.jwtSecret);

  app.get('/api/config/ai', { preHandler: [requireAuth] }, async (): Promise<ConfigAIResponse> => {
    return {
      endpoint: deps.config.openrouter.endpoint,
      modelLabel: deps.config.openrouter.model,
      apiKeyMasked: maskKey(deps.config.openrouter.apiKey),
    };
  });
}
```

- [ ] **Step 3: Register in `server.ts`**

Add import + registration after the prompts registration:

```ts
import { registerConfigRoutes } from './config/routes.js';
// ...
await registerConfigRoutes(app, { config, jwtSecret: config.jwtSecret });
```

- [ ] **Step 4: Run the test**

Run: `DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ai_chat pnpm --filter @ai-chat/backend test -- config-ai-routes`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/config/ backend/src/test/config-ai-routes.test.ts backend/src/server.ts
git commit -m "feat(api): add /api/config/ai with key masking"
```

---

### Task A9: Full backend test run

- [ ] **Step 1: Run every backend test**

Run: `DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ai_chat JWT_SECRET=$(printf 'x%.0s' {1..32}) OPENROUTER_API_KEY=sk-or-fake pnpm --filter @ai-chat/backend test`
Expected: all pass. Fix any regression in existing tests (most likely `ws-chat.test.ts` needing `hub: createWsHub()` in its handcrafted `WsDeps`).

- [ ] **Step 2: Commit fixes if any**

If changes were needed:
```bash
git add -A
git commit -m "fix(backend): pass hub to hand-built WsDeps in tests"
```

---

## Phase B — Frontend shared infrastructure

### Task B1: Install deps and shadcn components

**Files:**
- Modify: `frontend/package.json`
- Create: `frontend/src/components/ui/{table,select,badge,tabs,textarea,dialog,popover,calendar,tooltip,progress}.tsx`

- [ ] **Step 1: Install runtime deps**

Run: `pnpm --filter @ai-chat/frontend add recharts date-fns`
Expected: clean install.

- [ ] **Step 2: Generate shadcn components**

Run from repo root:
```bash
cd frontend && pnpm dlx shadcn@latest add table select badge tabs textarea dialog popover calendar tooltip progress --yes
```
Expected: ten new files under `frontend/src/components/ui/`. shadcn may prompt about overwrite — decline. It may add `react-day-picker` for `calendar`; accept.

- [ ] **Step 3: Typecheck**

Run: `pnpm --filter @ai-chat/frontend exec tsc --noEmit`
Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add frontend/package.json frontend/src/components/ui/ pnpm-lock.yaml
git commit -m "chore(frontend): add recharts, date-fns, and missing shadcn components"
```

---

### Task B2: Extend `api.ts`

**Files:**
- Modify: `frontend/src/lib/api.ts`

- [ ] **Step 1: Extend the client**

Open `frontend/src/lib/api.ts`. Keep existing `request`, `setAuthToken`, `setUnauthorizedHandler`, `ApiError`, and the auth `login`/`me`/`logout` methods. Add imports from `@ai-chat/shared`:

```ts
import type {
  LoginRequest,
  LoginResponse,
  MeResponse,
  ListConversationsQuery,
  ListConversationsResponse,
  ConversationDetailResponse,
  CreateConversationRequest,
  CreateConversationResponse,
  RateConversationRequest,
  RateConversationResponse,
  ListPromptsResponse,
  CreatePromptRequest,
  CreatePromptResponse,
  AnalyticsSummaryResponse,
  AnalyticsVolumeResponse,
  AnalyticsRatingsResponse,
  AnalyticsChannelsResponse,
  AnalyticsWorstPromptsResponse,
  AnalyticsCsatByPromptResponse,
  AnalyticsResolutionRateResponse,
  ConfigAIResponse,
} from '@ai-chat/shared';
```

Replace the existing `export const api = { ... }` object with the full grouped version:

```ts
function qs(query: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}

export const api = {
  login: (body: LoginRequest) => request<LoginResponse>('POST', '/api/auth/login', body),
  me: () => request<MeResponse>('GET', '/api/auth/me'),
  logout: () => request<void>('POST', '/api/auth/logout'),

  conversations: {
    list: (query: ListConversationsQuery) =>
      request<ListConversationsResponse>('GET', `/api/conversations${qs(query as Record<string, unknown>)}`),
    get: (id: string) =>
      request<ConversationDetailResponse>('GET', `/api/conversations/${id}`),
    create: (body: CreateConversationRequest) =>
      request<CreateConversationResponse>('POST', '/api/conversations', body),
    rate: (id: string, body: RateConversationRequest) =>
      request<RateConversationResponse>('POST', `/api/conversations/${id}/rate`, body),
  },

  prompts: {
    list: () => request<ListPromptsResponse>('GET', '/api/prompts'),
    create: (body: CreatePromptRequest) =>
      request<CreatePromptResponse>('POST', '/api/prompts', body),
  },

  analytics: {
    summary: () => request<AnalyticsSummaryResponse>('GET', '/api/analytics/summary'),
    volume: (days = 30) =>
      request<AnalyticsVolumeResponse>('GET', `/api/analytics/volume?days=${days}`),
    ratings: () => request<AnalyticsRatingsResponse>('GET', '/api/analytics/ratings'),
    channels: () => request<AnalyticsChannelsResponse>('GET', '/api/analytics/channels'),
    worstPrompts: () =>
      request<AnalyticsWorstPromptsResponse>('GET', '/api/analytics/worst-prompts'),
    csatByPrompt: () =>
      request<AnalyticsCsatByPromptResponse>('GET', '/api/analytics/csat-by-prompt'),
    resolutionRate: () =>
      request<AnalyticsResolutionRateResponse>('GET', '/api/analytics/resolution-rate'),
  },

  config: {
    ai: () => request<ConfigAIResponse>('GET', '/api/config/ai'),
  },
};
```

- [ ] **Step 2: Typecheck**

Run: `pnpm --filter @ai-chat/frontend exec tsc --noEmit`
Expected: clean.

- [ ] **Step 3: Commit**

```bash
git add frontend/src/lib/api.ts
git commit -m "feat(frontend): extend api client with conversations, prompts, analytics, config"
```

---

### Task B3: Create `queries.ts`, `format.ts`, `global-ws-handlers.tsx`

**Files:**
- Create: `frontend/src/lib/queries.ts`
- Create: `frontend/src/lib/format.ts`
- Create: `frontend/src/lib/global-ws-handlers.tsx`
- Modify: `frontend/src/router.tsx`

- [ ] **Step 1: Create `queries.ts`**

```ts
// frontend/src/lib/queries.ts
import type { ListConversationsQuery } from '@ai-chat/shared';

export const qk = {
  conversations: {
    all: ['conversations'] as const,
    list: (q: ListConversationsQuery) => ['conversations', 'list', q] as const,
    detail: (id: string) => ['conversations', 'detail', id] as const,
  },
  prompts: ['prompts'] as const,
  analytics: {
    summary: ['analytics', 'summary'] as const,
    volume: (days = 30) => ['analytics', 'volume', days] as const,
    ratings: ['analytics', 'ratings'] as const,
    channels: ['analytics', 'channels'] as const,
    worstPrompts: ['analytics', 'worst-prompts'] as const,
    csatByPrompt: ['analytics', 'csat-by-prompt'] as const,
    resolutionRate: ['analytics', 'resolution-rate'] as const,
  },
  configAi: ['config', 'ai'] as const,
} as const;
```

- [ ] **Step 2: Create `format.ts`**

```ts
// frontend/src/lib/format.ts
import { formatDistanceToNow, format } from 'date-fns';
import { es } from 'date-fns/locale';

export function relativeDate(iso: string): string {
  return formatDistanceToNow(new Date(iso), { addSuffix: true, locale: es });
}

export function absoluteDate(iso: string): string {
  return format(new Date(iso), "d 'de' MMM yyyy, HH:mm", { locale: es });
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null) return '—';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m === 0) return `${s}s`;
  return `${m}m ${s}s`;
}

export function formatPercent(p: number): string {
  return `${Math.round(p * 100)}%`;
}

export function formatSeconds(s: number): string {
  return `${s.toFixed(1)}s`;
}
```

- [ ] **Step 3: Create `global-ws-handlers.tsx`**

```tsx
// frontend/src/lib/global-ws-handlers.tsx
import { useQueryClient } from '@tanstack/react-query';
import { useWsSubscription } from './ws-context';
import { qk } from './queries';

export function GlobalWsHandlers() {
  const queryClient = useQueryClient();

  useWsSubscription('conversation.created', () => {
    queryClient.invalidateQueries({ queryKey: qk.conversations.all });
  });

  useWsSubscription('conversation.updated', (msg) => {
    queryClient.invalidateQueries({ queryKey: qk.conversations.all });
    queryClient.setQueryData(qk.conversations.detail(msg.conversation.id), (prev: any) =>
      prev ? { ...prev, conversation: msg.conversation } : prev,
    );
  });

  return null;
}
```

- [ ] **Step 4: Mount inside `ProtectedLayout`**

Open `frontend/src/router.tsx` and add the import:

```tsx
import { GlobalWsHandlers } from './lib/global-ws-handlers';
```

Inside `ProtectedLayout` where it currently renders `<AppShell><Outlet /></AppShell>`, change to:

```tsx
return (
  <AppShell>
    <GlobalWsHandlers />
    <Outlet />
  </AppShell>
);
```

- [ ] **Step 5: Typecheck**

Run: `pnpm --filter @ai-chat/frontend exec tsc --noEmit`
Expected: clean.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/lib/queries.ts frontend/src/lib/format.ts frontend/src/lib/global-ws-handlers.tsx frontend/src/router.tsx
git commit -m "feat(frontend): add query-key factory, formatters, and global ws→cache bridge"
```

---

## Phase C — Pages

> For all page tasks: after type checking, run the dev stack and manually verify the page in a browser before committing. Start the stack with `docker compose up -d` (first time) then `pnpm --filter @ai-chat/frontend dev` (Vite HMR), log in as `analyst@acme.test / password123`, navigate to the page, check the golden path + edge cases (loading, error by killing backend, empty result, etc.) and verify no console warnings.

### Task C1: `/resumen`

**Files:**
- Create: `frontend/src/components/KpiCard.tsx`
- Modify: `frontend/src/pages/Resumen.tsx`

- [ ] **Step 1: Create `KpiCard`**

```tsx
// frontend/src/components/KpiCard.tsx
import type { LucideIcon } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

interface KpiCardProps {
  label: string;
  value: string | number;
  icon: LucideIcon;
  loading?: boolean;
}

export function KpiCard({ label, value, icon: Icon, loading }: KpiCardProps) {
  return (
    <Card>
      <CardContent className="flex items-center justify-between p-6">
        <div className="space-y-1">
          <p className="text-sm text-muted-foreground">{label}</p>
          {loading ? (
            <Skeleton className="h-8 w-16" />
          ) : (
            <p className="text-3xl font-semibold tabular-nums">{value}</p>
          )}
        </div>
        <Icon className="h-8 w-8 text-muted-foreground" />
      </CardContent>
    </Card>
  );
}
```

- [ ] **Step 2: Write `Resumen.tsx`**

```tsx
// frontend/src/pages/Resumen.tsx
import { useQuery } from '@tanstack/react-query';
import { Calendar, CalendarDays, CalendarRange, Star, Timer } from 'lucide-react';
import { api } from '@/lib/api';
import { qk } from '@/lib/queries';
import { formatPercent, formatSeconds } from '@/lib/format';
import { KpiCard } from '@/components/KpiCard';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';

export default function Resumen() {
  const q = useQuery({ queryKey: qk.analytics.summary, queryFn: api.analytics.summary });

  if (q.error) {
    return (
      <Card>
        <CardContent className="flex flex-col items-start gap-2 p-6">
          <p className="text-sm text-destructive">No se pudo cargar el resumen.</p>
          <Button variant="outline" size="sm" onClick={() => q.refetch()}>
            Reintentar
          </Button>
        </CardContent>
      </Card>
    );
  }

  const loading = q.isLoading;
  const data = q.data;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Resumen</h1>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <KpiCard label="Hoy" value={data?.totals.today ?? 0} icon={Calendar} loading={loading} />
        <KpiCard label="Esta semana" value={data?.totals.week ?? 0} icon={CalendarDays} loading={loading} />
        <KpiCard label="Este mes" value={data?.totals.month ?? 0} icon={CalendarRange} loading={loading} />
        <KpiCard
          label="Satisfacción"
          value={data ? formatPercent(data.satisfactionRate) : '—'}
          icon={Star}
          loading={loading}
        />
        <KpiCard
          label="Tiempo prom. respuesta"
          value={data ? formatSeconds(data.avgResponseTimeSeconds) : '—'}
          icon={Timer}
          loading={loading}
        />
      </div>
    </div>
  );
}
```

- [ ] **Step 3: Typecheck + manual verify**

Run: `pnpm --filter @ai-chat/frontend exec tsc --noEmit`
Then start dev server and visit `/resumen`. Confirm: 5 KPI cards render, values match the seed (non-zero month count). Kill backend to see error state. Restart backend, refetch.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/components/KpiCard.tsx frontend/src/pages/Resumen.tsx
git commit -m "feat(frontend): implement /resumen KPI cards"
```

---

### Task C2: `/conversaciones`

**Files:**
- Create: `frontend/src/components/ConversationFilters.tsx`
- Modify: `frontend/src/pages/Conversaciones.tsx`

- [ ] **Step 1: Create `ConversationFilters.tsx`**

```tsx
// frontend/src/components/ConversationFilters.tsx
import { useState } from 'react';
import { format } from 'date-fns';
import { es } from 'date-fns/locale';
import { CalendarIcon, X } from 'lucide-react';
import type { ListConversationsQuery } from '@ai-chat/shared';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';

interface Props {
  value: ListConversationsQuery;
  onChange: (next: ListConversationsQuery) => void;
}

export function ConversationFilters({ value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const fromDate = value.from ? new Date(value.from) : undefined;
  const toDate = value.to ? new Date(value.to) : undefined;

  const update = (patch: Partial<ListConversationsQuery>) => {
    onChange({ ...value, ...patch, page: 1 });
  };
  const hasFilters =
    !!value.from || !!value.to || !!value.status || !!value.channel || !!value.minRating;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm" className="gap-2">
            <CalendarIcon className="h-4 w-4" />
            {fromDate && toDate
              ? `${format(fromDate, 'd MMM', { locale: es })} – ${format(toDate, 'd MMM', { locale: es })}`
              : 'Rango de fechas'}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start">
          <Calendar
            mode="range"
            selected={fromDate && toDate ? { from: fromDate, to: toDate } : undefined}
            onSelect={(range) => {
              update({
                from: range?.from?.toISOString(),
                to: range?.to?.toISOString(),
              });
              if (range?.from && range?.to) setOpen(false);
            }}
            locale={es}
          />
        </PopoverContent>
      </Popover>

      <Select
        value={value.status ?? 'ALL'}
        onValueChange={(v) => update({ status: v === 'ALL' ? undefined : (v as any) })}
      >
        <SelectTrigger className="h-9 w-[140px]">
          <SelectValue placeholder="Estado" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="ALL">Todas</SelectItem>
          <SelectItem value="OPEN">Abiertas</SelectItem>
          <SelectItem value="CLOSED">Cerradas</SelectItem>
        </SelectContent>
      </Select>

      <Select
        value={value.channel ?? 'ALL'}
        onValueChange={(v) => update({ channel: v === 'ALL' ? undefined : (v as any) })}
      >
        <SelectTrigger className="h-9 w-[140px]">
          <SelectValue placeholder="Canal" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="ALL">Todos</SelectItem>
          <SelectItem value="WEB">Web</SelectItem>
          <SelectItem value="WHATSAPP">WhatsApp</SelectItem>
          <SelectItem value="INSTAGRAM">Instagram</SelectItem>
        </SelectContent>
      </Select>

      <Select
        value={value.minRating ? String(value.minRating) : 'ANY'}
        onValueChange={(v) => update({ minRating: v === 'ANY' ? undefined : Number(v) })}
      >
        <SelectTrigger className="h-9 w-[140px]">
          <SelectValue placeholder="Calificación" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="ANY">Cualquiera</SelectItem>
          <SelectItem value="1">≥ 1</SelectItem>
          <SelectItem value="2">≥ 2</SelectItem>
          <SelectItem value="3">≥ 3</SelectItem>
          <SelectItem value="4">≥ 4</SelectItem>
          <SelectItem value="5">= 5</SelectItem>
        </SelectContent>
      </Select>

      {hasFilters && (
        <Button variant="ghost" size="sm" onClick={() => onChange({ page: 1, pageSize: value.pageSize })}>
          <X className="mr-1 h-4 w-4" />
          Limpiar
        </Button>
      )}
    </div>
  );
}
```

- [ ] **Step 2: Write `Conversaciones.tsx`**

```tsx
// frontend/src/pages/Conversaciones.tsx
import { useCallback, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { Plus, Star } from 'lucide-react';
import type { ListConversationsQuery, Channel, ConvStatus } from '@ai-chat/shared';
import { api } from '@/lib/api';
import { qk } from '@/lib/queries';
import { relativeDate, absoluteDate, formatDuration } from '@/lib/format';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { ConversationFilters } from '@/components/ConversationFilters';
import { toast } from 'sonner';

const PAGE_SIZE = 20;

function parseQuery(sp: URLSearchParams): ListConversationsQuery {
  const num = (k: string) => {
    const v = sp.get(k);
    return v ? Number(v) : undefined;
  };
  return {
    page: num('page') ?? 1,
    pageSize: PAGE_SIZE,
    from: sp.get('from') ?? undefined,
    to: sp.get('to') ?? undefined,
    status: (sp.get('status') as ConvStatus) ?? undefined,
    channel: (sp.get('channel') as Channel) ?? undefined,
    minRating: num('minRating'),
  };
}

function buildSearch(q: ListConversationsQuery): URLSearchParams {
  const sp = new URLSearchParams();
  if (q.page && q.page > 1) sp.set('page', String(q.page));
  if (q.from) sp.set('from', q.from);
  if (q.to) sp.set('to', q.to);
  if (q.status) sp.set('status', q.status);
  if (q.channel) sp.set('channel', q.channel);
  if (q.minRating) sp.set('minRating', String(q.minRating));
  return sp;
}

const channelLabel: Record<Channel, string> = {
  WEB: 'Web',
  WHATSAPP: 'WhatsApp',
  INSTAGRAM: 'Instagram',
};

export default function Conversaciones() {
  const [sp, setSp] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const query = useMemo(() => parseQuery(sp), [sp]);

  const setQuery = useCallback(
    (next: ListConversationsQuery) => {
      setSp(buildSearch(next));
    },
    [setSp],
  );

  const listQ = useQuery({
    queryKey: qk.conversations.list(query),
    queryFn: () => api.conversations.list(query),
    placeholderData: keepPreviousData,
  });

  const createM = useMutation({
    mutationFn: () => api.conversations.create({}),
    onSuccess: (conv) => {
      queryClient.invalidateQueries({ queryKey: qk.conversations.all });
      navigate(`/conversaciones/${conv.id}`);
    },
    onError: () => toast.error('No se pudo crear la conversación'),
  });

  const totalPages = listQ.data ? Math.max(1, Math.ceil(listQ.data.total / PAGE_SIZE)) : 1;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Conversaciones</h1>
        <Button size="sm" onClick={() => createM.mutate()} disabled={createM.isPending}>
          <Plus className="mr-1 h-4 w-4" />
          Nuevo chat
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Filtros</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <ConversationFilters value={query} onChange={setQuery} />

          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Fecha</TableHead>
                  <TableHead>Usuario</TableHead>
                  <TableHead>Canal</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead className="text-right">Mensajes</TableHead>
                  <TableHead>Calificación</TableHead>
                  <TableHead>Duración</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {listQ.isLoading ? (
                  Array.from({ length: 5 }).map((_, i) => (
                    <TableRow key={i}>
                      {Array.from({ length: 7 }).map((__, j) => (
                        <TableCell key={j}>
                          <Skeleton className="h-4 w-20" />
                        </TableCell>
                      ))}
                    </TableRow>
                  ))
                ) : listQ.error ? (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center text-sm text-destructive">
                      Error al cargar conversaciones.{' '}
                      <Button variant="link" size="sm" onClick={() => listQ.refetch()}>
                        Reintentar
                      </Button>
                    </TableCell>
                  </TableRow>
                ) : listQ.data && listQ.data.data.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center text-sm text-muted-foreground">
                      No hay conversaciones que coincidan con los filtros.
                    </TableCell>
                  </TableRow>
                ) : (
                  listQ.data?.data.map((c) => (
                    <TableRow
                      key={c.id}
                      className="cursor-pointer"
                      onClick={() => navigate(`/conversaciones/${c.id}`)}
                    >
                      <TableCell>
                        <TooltipProvider>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span>{relativeDate(c.startedAt)}</span>
                            </TooltipTrigger>
                            <TooltipContent>{absoluteDate(c.startedAt)}</TooltipContent>
                          </Tooltip>
                        </TooltipProvider>
                      </TableCell>
                      <TableCell>{c.user.name}</TableCell>
                      <TableCell>
                        <Badge variant="outline">{channelLabel[c.channel]}</Badge>
                      </TableCell>
                      <TableCell>
                        <Badge variant={c.status === 'OPEN' ? 'default' : 'secondary'}>
                          {c.status === 'OPEN' ? 'Abierta' : 'Cerrada'}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{c.messageCount}</TableCell>
                      <TableCell>
                        {c.rating ? (
                          <span className="inline-flex items-center gap-0.5">
                            {Array.from({ length: 5 }).map((_, i) => (
                              <Star
                                key={i}
                                className={`h-3.5 w-3.5 ${i < (c.rating ?? 0) ? 'fill-yellow-400 text-yellow-400' : 'text-muted-foreground/30'}`}
                              />
                            ))}
                          </span>
                        ) : (
                          '—'
                        )}
                      </TableCell>
                      <TableCell>{formatDuration(c.durationSeconds)}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>

          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>
              Página {query.page ?? 1} de {totalPages}
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={(query.page ?? 1) <= 1}
                onClick={() => setQuery({ ...query, page: (query.page ?? 1) - 1 })}
              >
                Anterior
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={(query.page ?? 1) >= totalPages}
                onClick={() => setQuery({ ...query, page: (query.page ?? 1) + 1 })}
              >
                Siguiente
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
```

- [ ] **Step 3: Typecheck + manual verify**

Run: `pnpm --filter @ai-chat/frontend exec tsc --noEmit`
Start dev server. Visit `/conversaciones`. Verify: table renders seed conversations (Acme user sees only Acme rows), status filter narrows results, date range filter works, pagination moves through pages, row click navigates to detail, "Nuevo chat" creates a row and navigates. Reload mid-filter — URL params restore state.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/components/ConversationFilters.tsx frontend/src/pages/Conversaciones.tsx
git commit -m "feat(frontend): implement /conversaciones list with filters and pagination"
```

---

### Task C3: `/conversaciones/:id` (ChatDetail)

**Files:**
- Create: `frontend/src/components/StarRating.tsx`
- Create: `frontend/src/components/ChatComposer.tsx`
- Modify: `frontend/src/pages/ChatDetail.tsx`

- [ ] **Step 1: Create `StarRating.tsx`**

```tsx
// frontend/src/components/StarRating.tsx
import { Star } from 'lucide-react';
import { cn } from '@/lib/utils';

interface Props {
  value: number | null;
  onChange?: (rating: 1 | 2 | 3 | 4 | 5) => void;
  disabled?: boolean;
}

export function StarRating({ value, onChange, disabled }: Props) {
  const readOnly = !onChange || disabled;
  return (
    <div className="flex items-center gap-0.5">
      {([1, 2, 3, 4, 5] as const).map((n) => (
        <button
          key={n}
          type="button"
          disabled={readOnly}
          onClick={() => onChange?.(n)}
          className={cn(
            'rounded p-0.5 transition',
            readOnly ? 'cursor-default' : 'cursor-pointer hover:scale-110',
          )}
          aria-label={`${n} estrella${n > 1 ? 's' : ''}`}
        >
          <Star
            className={cn(
              'h-5 w-5',
              value != null && n <= value
                ? 'fill-yellow-400 text-yellow-400'
                : 'text-muted-foreground/30',
            )}
          />
        </button>
      ))}
    </div>
  );
}
```

- [ ] **Step 2: Create `ChatComposer.tsx`**

```tsx
// frontend/src/components/ChatComposer.tsx
import { useState, type KeyboardEvent } from 'react';
import { Send } from 'lucide-react';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';

interface Props {
  disabled: boolean;
  onSend: (content: string) => void;
}

export function ChatComposer({ disabled, onSend }: Props) {
  const [value, setValue] = useState('');

  const submit = () => {
    const trimmed = value.trim();
    if (!trimmed || disabled) return;
    onSend(trimmed);
    setValue('');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div className="flex items-end gap-2 border-t bg-background p-4">
      <Textarea
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Escribe un mensaje..."
        disabled={disabled}
        rows={2}
        className="min-h-[60px] resize-none"
      />
      <Button onClick={submit} disabled={disabled || !value.trim()}>
        <Send className="mr-1 h-4 w-4" />
        Enviar
      </Button>
    </div>
  );
}
```

- [ ] **Step 3: Write `ChatDetail.tsx`**

```tsx
// frontend/src/pages/ChatDetail.tsx
import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { MessageDTO } from '@ai-chat/shared';
import { api } from '@/lib/api';
import { qk } from '@/lib/queries';
import { useWsSend, useWsSubscription } from '@/lib/ws-context';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { StarRating } from '@/components/StarRating';
import { ChatComposer } from '@/components/ChatComposer';
import { relativeDate } from '@/lib/format';
import { cn } from '@/lib/utils';

export default function ChatDetail() {
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const sendWs = useWsSend();

  const detailQ = useQuery({
    queryKey: qk.conversations.detail(id),
    queryFn: () => api.conversations.get(id),
    enabled: !!id,
  });
  const promptsQ = useQuery({ queryKey: qk.prompts, queryFn: api.prompts.list });

  const [persisted, setPersisted] = useState<MessageDTO[]>([]);
  const [streamingContent, setStreamingContent] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Seed persisted from REST query.
  // NOTE: if the user hard-reloads mid-stream, the in-flight assistant turn is
  // lost client-side — the server only persists on chat.done. The user can
  // re-send to retry. This is acceptable for the demo.
  useEffect(() => {
    if (detailQ.data) setPersisted(detailQ.data.messages);
  }, [detailQ.data]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [persisted.length, streamingContent]);

  useWsSubscription('chat.chunk', (msg) => {
    if (msg.conversationId !== id) return;
    setStreamingContent((prev) => (prev ?? '') + msg.delta);
  });

  useWsSubscription('chat.done', (msg) => {
    if (msg.conversationId !== id) return;
    setStreamingContent((prev) => {
      if (prev == null) return null;
      setPersisted((curr) => [
        ...curr,
        {
          id: msg.messageId,
          conversationId: id,
          role: 'ASSISTANT',
          content: prev,
          promptSnapshot: null,
          createdAt: new Date().toISOString(),
          tokenCount: msg.usage?.tokens ?? null,
          latencyMs: msg.usage?.latencyMs ?? null,
        },
      ]);
      return null;
    });
  });

  useWsSubscription('chat.error', (msg) => {
    if (msg.conversationId !== id) return;
    setStreamingContent(null);
    toast.error(`Error en el chat: ${msg.error}`);
    queryClient.invalidateQueries({ queryKey: qk.conversations.detail(id) });
  });

  const rateM = useMutation({
    mutationFn: (rating: 1 | 2 | 3 | 4 | 5) => api.conversations.rate(id, { rating }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: qk.conversations.detail(id) });
      queryClient.invalidateQueries({ queryKey: qk.conversations.all });
      toast.success('Conversación calificada');
    },
    onError: () => toast.error('No se pudo calificar'),
  });

  const conversation = detailQ.data?.conversation;
  const activePrompt = useMemo(() => {
    if (!conversation) return null;
    return promptsQ.data?.prompts.find((p) => p.id === conversation.promptId);
  }, [conversation, promptsQ.data]);

  const handleSend = (content: string) => {
    if (!id || !conversation) return;
    const optimistic: MessageDTO = {
      id: `local-${crypto.randomUUID()}`,
      conversationId: id,
      role: 'USER',
      content,
      promptSnapshot: null,
      createdAt: new Date().toISOString(),
      tokenCount: null,
      latencyMs: null,
    };
    setPersisted((curr) => [...curr, optimistic]);
    setStreamingContent('');
    sendWs({ type: 'chat.send', conversationId: id, content });
  };

  if (detailQ.isLoading) {
    return (
      <Card>
        <CardContent className="space-y-3 p-6">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-3/4" />
          ))}
        </CardContent>
      </Card>
    );
  }

  if (detailQ.error || !conversation) {
    return (
      <Card>
        <CardContent className="p-6 text-sm text-destructive">
          No se pudo cargar la conversación.
        </CardContent>
      </Card>
    );
  }

  const closed = conversation.status === 'CLOSED';
  const composerDisabled = closed || streamingContent !== null;

  return (
    <div className="flex h-[calc(100vh-8rem)] flex-col gap-4">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4 space-y-0">
          <div className="space-y-1">
            <h1 className="text-lg font-semibold">
              {activePrompt?.name ?? 'Prompt eliminado'}
            </h1>
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Badge variant="outline">{conversation.channel}</Badge>
              <Badge variant={closed ? 'secondary' : 'default'}>
                {closed ? 'Cerrada' : 'Abierta'}
              </Badge>
              <span>Inició {relativeDate(conversation.startedAt)}</span>
            </div>
          </div>
          <StarRating
            value={conversation.rating}
            disabled={closed || streamingContent !== null}
            onChange={closed ? undefined : (rating) => rateM.mutate(rating)}
          />
        </CardHeader>
      </Card>

      <Card className="flex flex-1 flex-col overflow-hidden">
        <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto p-4">
          {persisted.map((m) => (
            <MessageBubble key={m.id} message={m} />
          ))}
          {streamingContent !== null && (
            <MessageBubble
              message={{
                id: 'streaming',
                conversationId: id,
                role: 'ASSISTANT',
                content: streamingContent + '▋',
                promptSnapshot: null,
                createdAt: new Date().toISOString(),
                tokenCount: null,
                latencyMs: null,
              }}
            />
          )}
        </div>
        {!closed && <ChatComposer disabled={composerDisabled} onSend={handleSend} />}
      </Card>
    </div>
  );
}

function MessageBubble({ message }: { message: MessageDTO }) {
  const isUser = message.role === 'USER';
  return (
    <div className={cn('flex', isUser ? 'justify-end' : 'justify-start')}>
      <div
        className={cn(
          'max-w-[75%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap',
          isUser ? 'bg-primary text-primary-foreground' : 'bg-muted',
        )}
      >
        {message.content}
      </div>
    </div>
  );
}
```

- [ ] **Step 4: Typecheck + manual verify (the streaming golden path)**

Run: `pnpm --filter @ai-chat/frontend exec tsc --noEmit`
Start the full stack with `docker compose up -d` and log in. Open an `OPEN` seeded conversation. Verify: history renders, star rating is clickable, type "hola" + Enter, user bubble appears immediately, assistant bubble starts empty and fills with streaming tokens (watch `▋` at the end), then finalizes on `chat.done`. Send another message. Rate the conversation — composer disappears, stars fill read-only. Open a `CLOSED` conversation from the list — no composer, read-only rating displayed. Kill the backend mid-stream, verify the error toast + invalidation resets state.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/components/StarRating.tsx frontend/src/components/ChatComposer.tsx frontend/src/pages/ChatDetail.tsx
git commit -m "feat(frontend): implement /conversaciones/:id with live streaming"
```

---

### Task C4: `/analytics`

**Files:**
- Modify: `frontend/src/pages/Analytics.tsx`
- Modify: `frontend/src/styles/globals.css` (only if chart CSS vars are missing)

- [ ] **Step 1: Ensure chart CSS variables**

Open `frontend/src/styles/globals.css`. If `--chart-1` is not already defined under `:root` or `.dark`, add the shadcn default palette (values are from the shadcn new-york preset):

```css
:root {
  --chart-1: 12 76% 61%;
  --chart-2: 173 58% 39%;
  --chart-3: 197 37% 24%;
  --chart-4: 43 74% 66%;
  --chart-5: 27 87% 67%;
}
.dark {
  --chart-1: 220 70% 50%;
  --chart-2: 160 60% 45%;
  --chart-3: 30 80% 55%;
  --chart-4: 280 65% 60%;
  --chart-5: 340 75% 55%;
}
```

If they already exist, skip this step.

- [ ] **Step 2: Write `Analytics.tsx`**

```tsx
// frontend/src/pages/Analytics.tsx
import { useQuery } from '@tanstack/react-query';
import { format } from 'date-fns';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip as RTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { Channel } from '@ai-chat/shared';
import { api } from '@/lib/api';
import { qk } from '@/lib/queries';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

const CHART_COLORS = [
  'hsl(var(--chart-1))',
  'hsl(var(--chart-2))',
  'hsl(var(--chart-3))',
  'hsl(var(--chart-4))',
  'hsl(var(--chart-5))',
];

const channelLabel: Record<Channel, string> = {
  WEB: 'Web',
  WHATSAPP: 'WhatsApp',
  INSTAGRAM: 'Instagram',
};

function ChartCard({
  title,
  description,
  isLoading,
  error,
  children,
}: {
  title: string;
  description?: string;
  isLoading: boolean;
  error: boolean;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        {description && <p className="text-xs text-muted-foreground">{description}</p>}
      </CardHeader>
      <CardContent className="h-[260px]">
        {isLoading ? (
          <Skeleton className="h-full w-full" />
        ) : error ? (
          <div className="flex h-full items-center justify-center text-sm text-destructive">
            Error al cargar
          </div>
        ) : (
          children
        )}
      </CardContent>
    </Card>
  );
}

export default function Analytics() {
  const volumeQ = useQuery({ queryKey: qk.analytics.volume(30), queryFn: () => api.analytics.volume(30) });
  const channelsQ = useQuery({ queryKey: qk.analytics.channels, queryFn: api.analytics.channels });
  const ratingsQ = useQuery({ queryKey: qk.analytics.ratings, queryFn: api.analytics.ratings });
  const csatQ = useQuery({ queryKey: qk.analytics.csatByPrompt, queryFn: api.analytics.csatByPrompt });
  const resQ = useQuery({ queryKey: qk.analytics.resolutionRate, queryFn: api.analytics.resolutionRate });
  const worstQ = useQuery({ queryKey: qk.analytics.worstPrompts, queryFn: api.analytics.worstPrompts });

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Analytics</h1>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard
          title="Volumen por día"
          description="Últimos 30 días"
          isLoading={volumeQ.isLoading}
          error={!!volumeQ.error}
        >
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={volumeQ.data ?? []}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.3} />
              <XAxis
                dataKey="date"
                tickFormatter={(v) => format(new Date(v), 'd/M')}
                tick={{ fontSize: 11 }}
              />
              <YAxis tick={{ fontSize: 11 }} />
              <RTooltip
                labelFormatter={(v) => format(new Date(v), 'd MMM')}
              />
              <Area
                type="monotone"
                dataKey="count"
                stroke={CHART_COLORS[0]}
                fill={CHART_COLORS[0]}
                fillOpacity={0.3}
              />
            </AreaChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title="Distribución por canal"
          isLoading={channelsQ.isLoading}
          error={!!channelsQ.error}
        >
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={(channelsQ.data ?? []).map((d) => ({
                  name: channelLabel[d.channel],
                  value: d.count,
                }))}
                dataKey="value"
                nameKey="name"
                outerRadius={80}
                label
              >
                {(channelsQ.data ?? []).map((_, i) => (
                  <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                ))}
              </Pie>
              <RTooltip />
            </PieChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title="Distribución de calificaciones"
          isLoading={ratingsQ.isLoading}
          error={!!ratingsQ.error}
        >
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={ratingsQ.data ?? []}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.3} />
              <XAxis dataKey="rating" tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} />
              <RTooltip />
              <Bar dataKey="count" fill={CHART_COLORS[1]} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title="CSAT por prompt"
          isLoading={csatQ.isLoading}
          error={!!csatQ.error}
        >
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={csatQ.data ?? []} layout="vertical">
              <CartesianGrid strokeDasharray="3 3" horizontal={false} opacity={0.3} />
              <XAxis type="number" domain={[0, 5]} tick={{ fontSize: 11 }} />
              <YAxis
                type="category"
                dataKey="promptName"
                width={120}
                tick={{ fontSize: 11 }}
              />
              <RTooltip />
              <Bar dataKey="avgRating" fill={CHART_COLORS[2]} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Tasa de resolución</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {resQ.isLoading ? (
              <Skeleton className="h-16 w-full" />
            ) : resQ.error ? (
              <p className="text-sm text-destructive">Error al cargar</p>
            ) : resQ.data ? (
              <>
                <p className="text-4xl font-semibold tabular-nums">
                  {Math.round(resQ.data.resolutionRate * 100)}%
                </p>
                <Progress value={resQ.data.resolutionRate * 100} />
                <p className="text-xs text-muted-foreground">
                  {resQ.data.closed} cerradas de {resQ.data.total} totales
                </p>
              </>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Prompts peor calificados</CardTitle>
          </CardHeader>
          <CardContent>
            {worstQ.isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : worstQ.error ? (
              <p className="text-sm text-destructive">Error al cargar</p>
            ) : (worstQ.data ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">Sin datos todavía.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Prompt</TableHead>
                    <TableHead className="text-right">Calif. promedio</TableHead>
                    <TableHead className="text-right">Usos</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(worstQ.data ?? []).map((p, i) => (
                    <TableRow key={i}>
                      <TableCell className="max-w-[240px] truncate text-xs">
                        {p.promptSnapshot}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        {p.avgRating.toFixed(2)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{p.uses}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
```

- [ ] **Step 3: Typecheck + manual verify**

Run: `pnpm --filter @ai-chat/frontend exec tsc --noEmit`
Visit `/analytics`. All six cards populate from the seeded data: volume area chart has shape across ~30 days, pie chart shows 3 channels, ratings bar chart has shape, CSAT by prompt lists prompts, resolution rate is a percent, worst prompts table shows 5 rows. No console warnings about Recharts `ResponsiveContainer` or legend keys.

- [ ] **Step 4: Commit**

```bash
git add frontend/src/pages/Analytics.tsx frontend/src/styles/globals.css
git commit -m "feat(frontend): implement /analytics charts with recharts"
```

---

### Task C5: `/configuracion`

**Files:**
- Create: `frontend/src/components/PromptCard.tsx`
- Modify: `frontend/src/pages/Configuracion.tsx`

- [ ] **Step 1: Create `PromptCard.tsx`**

```tsx
// frontend/src/components/PromptCard.tsx
import { useState } from 'react';
import type { PromptDTO } from '@ai-chat/shared';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export function PromptCard({ prompt }: { prompt: PromptDTO }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Card className="flex flex-col">
        <CardHeader className="space-y-2">
          <div className="flex items-start justify-between gap-2">
            <CardTitle className="text-base">{prompt.name}</CardTitle>
            <div className="flex flex-wrap gap-1">
              {prompt.isDefault && <Badge>Por defecto</Badge>}
              {prompt.isBuiltIn && <Badge variant="secondary">Incorporado</Badge>}
            </div>
          </div>
        </CardHeader>
        <CardContent className="flex flex-1 flex-col justify-between gap-3">
          <p className="line-clamp-3 text-xs text-muted-foreground">{prompt.systemPrompt}</p>
          <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
            Ver completo
          </Button>
        </CardContent>
      </Card>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{prompt.name}</DialogTitle>
          </DialogHeader>
          <pre className="max-h-[60vh] overflow-y-auto whitespace-pre-wrap rounded bg-muted p-3 text-xs">
            {prompt.systemPrompt}
          </pre>
        </DialogContent>
      </Dialog>
    </>
  );
}
```

- [ ] **Step 2: Write `Configuracion.tsx`**

```tsx
// frontend/src/pages/Configuracion.tsx
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { qk } from '@/lib/queries';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { PromptCard } from '@/components/PromptCard';

const FormSchema = z.object({
  name: z.string().trim().min(1, 'Requerido').max(80),
  systemPrompt: z.string().min(1, 'Requerido').max(4000),
});
type FormValues = z.infer<typeof FormSchema>;

export default function Configuracion() {
  const queryClient = useQueryClient();
  const promptsQ = useQuery({ queryKey: qk.prompts, queryFn: api.prompts.list });
  const aiQ = useQuery({ queryKey: qk.configAi, queryFn: api.config.ai });

  const [dialogOpen, setDialogOpen] = useState(false);
  const form = useForm<FormValues>({
    resolver: zodResolver(FormSchema),
    defaultValues: { name: '', systemPrompt: '' },
  });

  const createM = useMutation({
    mutationFn: (body: FormValues) => api.prompts.create(body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: qk.prompts });
      toast.success('Prompt creado');
      setDialogOpen(false);
      form.reset();
    },
    onError: () => toast.error('No se pudo crear el prompt'),
  });

  const copy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    toast.success('Copiado al portapapeles');
  };

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Configuración</h1>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <CardTitle className="text-base">Prompts disponibles</CardTitle>
          <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
            <DialogTrigger asChild>
              <Button size="sm">
                <Plus className="mr-1 h-4 w-4" />
                Nuevo prompt
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Nuevo prompt</DialogTitle>
              </DialogHeader>
              <form
                onSubmit={form.handleSubmit((v) => createM.mutate(v))}
                className="space-y-4"
              >
                <div className="space-y-2">
                  <Label htmlFor="prompt-name">Nombre</Label>
                  <Input id="prompt-name" {...form.register('name')} />
                  {form.formState.errors.name && (
                    <p className="text-xs text-destructive">{form.formState.errors.name.message}</p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="prompt-system">Prompt del sistema</Label>
                  <Textarea
                    id="prompt-system"
                    rows={8}
                    {...form.register('systemPrompt')}
                  />
                  {form.formState.errors.systemPrompt && (
                    <p className="text-xs text-destructive">
                      {form.formState.errors.systemPrompt.message}
                    </p>
                  )}
                </div>
                <DialogFooter>
                  <Button type="button" variant="ghost" onClick={() => setDialogOpen(false)}>
                    Cancelar
                  </Button>
                  <Button type="submit" disabled={createM.isPending}>
                    Crear
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        </CardHeader>
        <CardContent>
          {promptsQ.isLoading ? (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-40 w-full" />
              ))}
            </div>
          ) : promptsQ.error ? (
            <p className="text-sm text-destructive">No se pudieron cargar los prompts.</p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {promptsQ.data?.prompts.map((p) => <PromptCard key={p.id} prompt={p} />)}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Configuración IA</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {aiQ.isLoading ? (
            <Skeleton className="h-20 w-full" />
          ) : aiQ.error ? (
            <p className="text-sm text-destructive">No se pudo cargar la configuración.</p>
          ) : aiQ.data ? (
            <dl className="space-y-3 text-sm">
              <div className="flex items-start justify-between gap-4">
                <dt className="text-muted-foreground">Endpoint</dt>
                <dd className="flex items-center gap-2 font-mono text-xs">
                  <span>{aiQ.data.endpoint}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 w-6 p-0"
                    onClick={() => copy(aiQ.data!.endpoint)}
                  >
                    <Copy className="h-3 w-3" />
                  </Button>
                </dd>
              </div>
              <div className="flex items-start justify-between gap-4">
                <dt className="text-muted-foreground">Modelo</dt>
                <dd className="font-mono text-xs">{aiQ.data.modelLabel}</dd>
              </div>
              <div className="flex items-start justify-between gap-4">
                <dt className="text-muted-foreground">API key</dt>
                <dd className="font-mono text-xs">{aiQ.data.apiKeyMasked}</dd>
              </div>
            </dl>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
```

- [ ] **Step 3: Typecheck + manual verify**

Run: `pnpm --filter @ai-chat/frontend exec tsc --noEmit`
Visit `/configuracion`. Verify: 4 seeded prompts render as cards with correct badges (one has "Por defecto", all have "Incorporado"). "Ver completo" opens a dialog with the full system prompt. "Nuevo prompt" opens the form, validation shows on empty submit, valid submit creates and the new prompt appears in the grid. AI config section shows endpoint (with working copy button), model, and masked key (`sk-o...xxxx` shape, no raw key visible).

- [ ] **Step 4: Commit**

```bash
git add frontend/src/components/PromptCard.tsx frontend/src/pages/Configuracion.tsx
git commit -m "feat(frontend): implement /configuracion prompts and AI config"
```

---

### Task C6: End-to-end smoke test

- [ ] **Step 1: Run full backend test suite**

Run: `DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ai_chat JWT_SECRET=$(printf 'x%.0s' {1..32}) OPENROUTER_API_KEY=sk-or-fake pnpm --filter @ai-chat/backend test`
Expected: all green.

- [ ] **Step 2: Frontend typecheck + lint**

Run: `pnpm --filter @ai-chat/frontend exec tsc --noEmit && pnpm --filter @ai-chat/frontend lint`
Expected: clean. Fix any lint issues (usually unused imports) inline.

- [ ] **Step 3: Manual golden path in browser**

`docker compose up -d` then `pnpm --filter @ai-chat/frontend dev`.

Walk through as `analyst@acme.test` (password `password123`):
1. Lands on `/resumen` — 5 KPI cards populated.
2. `/conversaciones` — table shows Acme-only conversations with filters working, pagination working.
3. Apply filters via URL: `/conversaciones?status=OPEN` — URL survives reload.
4. Click "Nuevo chat" → lands on an empty `/conversaciones/:id` with default prompt in header.
5. Send "hola" → watch stream, see assistant reply fully render with `▋` cursor during streaming.
6. Rate 5 stars → composer disappears, stars fill read-only, back to `/conversaciones` shows the conversation as CLOSED with rating 5.
7. `/analytics` — all 6 charts populated.
8. `/configuracion` — 4 prompts, "Nuevo prompt" creates, AI config shows masked key.
9. Log out and log in as `analyst@globex.test` — verify none of the Acme data leaks through.

Check the browser devtools console during all of this. No warnings.

- [ ] **Step 4: Final commit**

If the smoke test surfaced any bugs, fix them with small commits. When everything is green:

```bash
git log --oneline develop..HEAD
```

Review the commit series for the sub-project. Before merging or pushing, stop and ask the user to confirm.

---

## Out of Scope (Reminder)

- Prompt deletion, editing, default-switching.
- Conversation deletion, search, export.
- Analytics date-range controls.
- WS connectivity banner.
- User / org CRUD, signup.
- Observability dashboards, CI, infrastructure (sub-projects 6 + 7).
