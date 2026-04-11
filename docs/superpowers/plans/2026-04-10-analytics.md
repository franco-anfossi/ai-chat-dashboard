# Analytics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement seven tenant-scoped REST endpoints under `/api/analytics` that back the dashboard's summary, volume, ratings, channels, worst-prompts, CSAT-by-prompt, and resolution-rate views, using the pinned DTOs in `@ai-chat/shared`.

**Architecture:** Pure query functions in `analytics/queries.ts` take a scoped `PrismaClient` and return DTOs; `analytics/routes.ts` is a Fastify plugin that wraps each handler in `withOrgContext`. Raw SQL (`$queryRaw`) is used for `date_trunc` grouping and joins that Prisma's query builder can't express — each raw query reads `orgId` from async context and passes it as `$1`, with a companion test that asserts it throws outside an org context.

**Tech Stack:** Fastify 5, Prisma 6 client extensions, Postgres 16, Vitest 3, zod 4, TypeScript 5.7.

**Spec:** `docs/superpowers/specs/2026-04-10-analytics-design.md`

**Prereq:** Docker Postgres must be running on host port 5433 with the foundation schema migrated. Before starting, confirm with:
```bash
DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ai_chat pnpm --filter @ai-chat/backend exec prisma migrate status
```
Expected: "Database schema is up to date!"

All commands in this plan assume `DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ai_chat` is exported (or passed inline). Set it once per shell:
```bash
export DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ai_chat
export JWT_SECRET=$(printf 'x%.0s' {1..32})
export OPENROUTER_API_KEY=sk-or-fake
```

---

## File Structure

**Create:**
- `backend/src/analytics/queries.ts` — seven pure async query functions, one per endpoint
- `backend/src/analytics/routes.ts` — Fastify plugin registering the seven GET routes
- `backend/src/analytics/time.ts` — UTC boundary helpers (pure, no DB) for `today`/`week`/`month`
- `backend/src/test/analytics-time.test.ts` — unit test for time boundaries (no DB)
- `backend/src/test/analytics-queries.test.ts` — real-DB query function tests
- `backend/src/test/analytics-routes.test.ts` — HTTP integration tests via `app.inject`
- `backend/src/test/analytics-raw-scoping.test.ts` — guard test: raw queries throw without org context
- `backend/prisma/migrations/<timestamp>_add_analytics_indexes/migration.sql`

**Modify:**
- `backend/prisma/schema.prisma` — add `@@index([orgId, channel])` on `Conversation`
- `backend/src/db.ts` — export `buildScopedPrisma()` factory
- `backend/src/server.ts` — build scoped client and pass to analytics route registrar
- `backend/src/test/tenancy-isolation.test.ts` — extend with analytics endpoint leak checks

---

## Task 1: Add the `(orgId, channel)` index via Prisma migration

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/<timestamp>_add_analytics_indexes/migration.sql` (generated)

- [ ] **Step 1: Edit the Prisma schema**

Open `backend/prisma/schema.prisma`, locate the `Conversation` model, and add one line to the `@@index` block at the end of the model:

```prisma
model Conversation {
  // ...existing fields unchanged...
  @@index([orgId, startedAt(sort: Desc)])
  @@index([orgId, status])
  @@index([orgId, rating])
  @@index([orgId, userId])
  @@index([orgId, promptId])
  @@index([orgId, channel])
}
```

- [ ] **Step 2: Generate and apply the migration**

Run:
```bash
cd backend && pnpm exec prisma migrate dev --name add_analytics_indexes
```

Expected: new migration directory `backend/prisma/migrations/<timestamp>_add_analytics_indexes/` with a `migration.sql` containing `CREATE INDEX "Conversation_orgId_channel_idx" ON "Conversation"("orgId", "channel")`. Prisma client is regenerated.

- [ ] **Step 3: Verify the index applied**

Run:
```bash
cd backend && pnpm exec prisma migrate status
```
Expected: "Database schema is up to date!"

- [ ] **Step 4: Commit**

```bash
git add backend/prisma/schema.prisma backend/prisma/migrations
git commit -m "feat(analytics): add Conversation(orgId, channel) index"
```

---

## Task 2: Add `buildScopedPrisma()` factory in `db.ts`

**Files:**
- Modify: `backend/src/db.ts`

The current `db.ts` exports a single module-level singleton. Analytics routes need a scoped client that `server.ts` owns and closes on shutdown, so we add a factory alongside.

- [ ] **Step 1: Replace the contents of `backend/src/db.ts`**

```ts
import { PrismaClient } from '@prisma/client';
import { buildTenancyExtension } from './tenancy/extension.js';

export function buildRawPrisma(): PrismaClient {
  return new PrismaClient({ log: ['warn', 'error'] });
}

export function buildScopedPrisma(raw: PrismaClient) {
  return raw.$extends(buildTenancyExtension() as any);
}

export type ScopedPrisma = ReturnType<typeof buildScopedPrisma>;
```

- [ ] **Step 2: Type-check**

Run:
```bash
cd backend && pnpm lint
```
Expected: no errors. `db.ts` has no other importers yet in this branch (the singleton `prisma` export was unused by non-test files), so type-check should pass. If anything imports the old singleton, the lint fails — update that file to use the factory.

- [ ] **Step 3: Commit**

```bash
git add backend/src/db.ts
git commit -m "feat(analytics): add buildScopedPrisma factory"
```

---

## Task 3: Time boundary helpers (pure, no DB)

**Files:**
- Create: `backend/src/analytics/time.ts`
- Create: `backend/src/test/analytics-time.test.ts`

These compute the UTC calendar boundaries used by `summary.totals`: start-of-today, start-of-ISO-week (Monday 00:00Z), start-of-month.

- [ ] **Step 1: Write the failing test**

Create `backend/src/test/analytics-time.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { startOfUtcDay, startOfUtcIsoWeek, startOfUtcMonth } from '../analytics/time.js';

describe('analytics time boundaries', () => {
  // Wed 2026-04-08 13:45:12 UTC
  const ref = new Date(Date.UTC(2026, 3, 8, 13, 45, 12));

  it('startOfUtcDay returns 00:00Z of the same day', () => {
    expect(startOfUtcDay(ref).toISOString()).toBe('2026-04-08T00:00:00.000Z');
  });

  it('startOfUtcIsoWeek returns Monday 00:00Z of the current ISO week', () => {
    // 2026-04-08 is a Wednesday -> Monday 2026-04-06
    expect(startOfUtcIsoWeek(ref).toISOString()).toBe('2026-04-06T00:00:00.000Z');
  });

  it('startOfUtcIsoWeek on a Sunday rolls back 6 days', () => {
    // 2026-04-12 is a Sunday -> Monday 2026-04-06
    const sun = new Date(Date.UTC(2026, 3, 12, 9, 0, 0));
    expect(startOfUtcIsoWeek(sun).toISOString()).toBe('2026-04-06T00:00:00.000Z');
  });

  it('startOfUtcIsoWeek on a Monday stays put at 00:00Z', () => {
    const mon = new Date(Date.UTC(2026, 3, 6, 23, 59, 0));
    expect(startOfUtcIsoWeek(mon).toISOString()).toBe('2026-04-06T00:00:00.000Z');
  });

  it('startOfUtcMonth returns day-1 00:00Z of the same month', () => {
    expect(startOfUtcMonth(ref).toISOString()).toBe('2026-04-01T00:00:00.000Z');
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run:
```bash
cd backend && pnpm test -- analytics-time
```
Expected: FAIL — `Cannot find module '../analytics/time.js'`.

- [ ] **Step 3: Implement `backend/src/analytics/time.ts`**

```ts
export function startOfUtcDay(ref: Date = new Date()): Date {
  return new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), ref.getUTCDate()));
}

export function startOfUtcIsoWeek(ref: Date = new Date()): Date {
  const day = startOfUtcDay(ref);
  // JS getUTCDay: 0=Sun..6=Sat. ISO: Monday=1, so offset Sun back 6 and others back (dow-1).
  const dow = day.getUTCDay();
  const offset = dow === 0 ? 6 : dow - 1;
  day.setUTCDate(day.getUTCDate() - offset);
  return day;
}

export function startOfUtcMonth(ref: Date = new Date()): Date {
  return new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), 1));
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run:
```bash
cd backend && pnpm test -- analytics-time
```
Expected: PASS, 5/5.

- [ ] **Step 5: Commit**

```bash
git add backend/src/analytics/time.ts backend/src/test/analytics-time.test.ts
git commit -m "feat(analytics): add UTC calendar boundary helpers"
```

---

## Task 4: `getSummary()` query function

**Files:**
- Create: `backend/src/analytics/queries.ts`
- Create: `backend/src/test/analytics-queries.test.ts`

This task also scaffolds the shared test fixture used by subsequent query tests. The fixture seeds one org (Acme) with deterministic data: known dates, ratings, channels, and assistant latencies. Each subsequent task adds `describe` blocks for its query.

- [ ] **Step 1: Write the failing test**

Create `backend/src/test/analytics-queries.test.ts`:

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildScopedPrisma } from '../db.js';
import { withOrgContext } from '../tenancy/context.js';
import { hasDatabase, resetDb } from './helpers.js';
import { getSummary } from '../analytics/queries.js';

const d = hasDatabase ? describe : describe.skip;

d('analytics queries', () => {
  let raw: PrismaClient;
  let scoped: ReturnType<typeof buildScopedPrisma>;
  let acmeId = '';
  let promptId = '';
  let userId = '';

  // Freeze "now" to Wed 2026-04-08 12:00 UTC for deterministic date math.
  // The fixture uses fixed dates relative to this instant, not Date.now(),
  // so the tests don't drift as the clock moves.
  const NOW = new Date(Date.UTC(2026, 3, 8, 12, 0, 0));

  beforeAll(async () => {
    raw = new PrismaClient();
    scoped = buildScopedPrisma(raw);
    await resetDb(raw);

    const acme = await raw.organization.create({ data: { name: 'Acme', slug: 'acme' } });
    acmeId = acme.id;

    const prompt = await raw.prompt.create({
      data: { orgId: acmeId, name: 'Pro', systemPrompt: 'hi', isDefault: true, isBuiltIn: true },
    });
    promptId = prompt.id;

    const user = await raw.user.create({
      data: { orgId: acmeId, email: 'a@acme.test', passwordHash: 'x', name: 'Alice' },
    });
    userId = user.id;

    // 5 conversations: 1 today, 2 this week (incl today), 4 this month, 5 all-time.
    // Ratings: [5, 4, 3, 1, null].
    // Channels: [WEB, WEB, WHATSAPP, INSTAGRAM, WEB]
    const convs = [
      { offsetMs: 2 * 3600_000, rating: 5, channel: 'WEB' as const, closed: true },          // today -2h
      { offsetMs: 2 * 86400_000, rating: 4, channel: 'WEB' as const, closed: true },         // 2 days ago
      { offsetMs: 5 * 86400_000, rating: 3, channel: 'WHATSAPP' as const, closed: true },    // 5 days ago
      { offsetMs: 10 * 86400_000, rating: 1, channel: 'INSTAGRAM' as const, closed: true },  // 10 days ago
      { offsetMs: 20 * 86400_000, rating: null, channel: 'WEB' as const, closed: false },    // 20 days ago, OPEN
    ];

    for (const c of convs) {
      const startedAt = new Date(NOW.getTime() - c.offsetMs);
      const conv = await raw.conversation.create({
        data: {
          orgId: acmeId,
          userId,
          promptId,
          channel: c.channel,
          status: c.closed ? 'CLOSED' : 'OPEN',
          rating: c.rating,
          startedAt,
          closedAt: c.closed ? new Date(startedAt.getTime() + 120_000) : null,
          durationSeconds: c.closed ? 120 : null,
        },
      });
      // One USER message (with snapshot) + one ASSISTANT message (with latency) for closed convos.
      await raw.message.create({
        data: {
          conversationId: conv.id,
          orgId: acmeId,
          role: 'USER',
          content: 'hi',
          promptSnapshot: 'snap-pro',
          createdAt: startedAt,
        },
      });
      if (c.closed) {
        await raw.message.create({
          data: {
            conversationId: conv.id,
            orgId: acmeId,
            role: 'ASSISTANT',
            content: 'hello',
            latencyMs: 1000,
            tokenCount: 10,
            createdAt: new Date(startedAt.getTime() + 60_000),
          },
        });
      }
    }
  });

  afterAll(async () => {
    await scoped.$disconnect();
    await resetDb(raw);
    await raw.$disconnect();
  });

  describe('getSummary', () => {
    it('returns totals, satisfactionRate, and avgResponseTimeSeconds', async () => {
      const result = await withOrgContext(acmeId, () => getSummary(scoped, NOW));

      // today: 1 (the today -2h conv), week: 2 (today + 2 days ago, both after Mon 2026-04-06),
      // month: 4 (today, 2d, 5d, 10d — all within April 2026 since 20d ago is 2026-03-19).
      expect(result.totals).toEqual({ today: 1, week: 2, month: 4 });

      // satisfaction: ratings 4 and 5 of (5,4,3,1) = 2/4 = 0.5
      expect(result.satisfactionRate).toBeCloseTo(0.5, 5);

      // avg latency: all 4 assistant messages are 1000ms = 1.0 seconds
      expect(result.avgResponseTimeSeconds).toBeCloseTo(1.0, 5);
    });

    it('returns zeros when org has no conversations', async () => {
      const empty = await raw.organization.create({ data: { name: 'Empty', slug: 'empty' } });
      const result = await withOrgContext(empty.id, () => getSummary(scoped, NOW));
      expect(result.totals).toEqual({ today: 0, week: 0, month: 0 });
      expect(result.satisfactionRate).toBe(0);
      expect(result.avgResponseTimeSeconds).toBe(0);
      await raw.organization.delete({ where: { id: empty.id } });
    });
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run:
```bash
cd backend && pnpm test -- analytics-queries
```
Expected: FAIL — `Cannot find module '../analytics/queries.js'`.

- [ ] **Step 3: Implement `getSummary` in `backend/src/analytics/queries.ts`**

Create the file with:

```ts
import type { PrismaClient } from '@prisma/client';
import type {
  AnalyticsSummaryResponse,
} from '@ai-chat/shared';
import { startOfUtcDay, startOfUtcIsoWeek, startOfUtcMonth } from './time.js';

type AnyPrisma = PrismaClient | ReturnType<PrismaClient['$extends']>;

export async function getSummary(
  prisma: AnyPrisma,
  now: Date = new Date(),
): Promise<AnalyticsSummaryResponse> {
  const today = startOfUtcDay(now);
  const week = startOfUtcIsoWeek(now);
  const month = startOfUtcMonth(now);

  const [todayCount, weekCount, monthCount, ratedCount, satCount, latencyAgg] = await Promise.all([
    (prisma as any).conversation.count({ where: { startedAt: { gte: today } } }),
    (prisma as any).conversation.count({ where: { startedAt: { gte: week } } }),
    (prisma as any).conversation.count({ where: { startedAt: { gte: month } } }),
    (prisma as any).conversation.count({ where: { rating: { not: null } } }),
    (prisma as any).conversation.count({ where: { rating: { gte: 4 } } }),
    (prisma as any).message.aggregate({
      _avg: { latencyMs: true },
      where: { role: 'ASSISTANT', latencyMs: { not: null } },
    }),
  ]);

  const satisfactionRate = ratedCount === 0 ? 0 : satCount / ratedCount;
  const avgMs = latencyAgg._avg.latencyMs ?? 0;

  return {
    totals: { today: todayCount, week: weekCount, month: monthCount },
    satisfactionRate,
    avgResponseTimeSeconds: avgMs / 1000,
  };
}
```

Note: the `AnyPrisma` type + `as any` casts in query calls are an intentional pragmatic shortcut — Prisma's extended-client generic is unwieldy, and the scoped client is structurally identical at the call sites we use. The tenancy extension still enforces org scoping at runtime.

- [ ] **Step 4: Run the test to verify it passes**

Run:
```bash
cd backend && pnpm test -- analytics-queries
```
Expected: PASS, `getSummary` block green.

- [ ] **Step 5: Commit**

```bash
git add backend/src/analytics/queries.ts backend/src/test/analytics-queries.test.ts
git commit -m "feat(analytics): implement getSummary query"
```

---

## Task 5: `getVolume()` query function

**Files:**
- Modify: `backend/src/analytics/queries.ts`
- Modify: `backend/src/test/analytics-queries.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `analytics-queries.test.ts` inside the outer `d(...)` block, after the `getSummary` describe:

```ts
  describe('getVolume', () => {
    it('returns 30 days ending today with zero-fill', async () => {
      const result = await withOrgContext(acmeId, () => getVolume(scoped, 30, NOW));
      expect(result).toHaveLength(30);
      // Each entry is { date: 'YYYY-MM-DD', count: number }
      for (const row of result) {
        expect(row.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(typeof row.count).toBe('number');
      }
      // Last entry is today
      expect(result[result.length - 1]!.date).toBe('2026-04-08');
      // Fixture has 1 conv "today" and 1 "2 days ago"
      const today = result.find((r) => r.date === '2026-04-08')!;
      const twoDaysAgo = result.find((r) => r.date === '2026-04-06')!;
      expect(today.count).toBe(1);
      expect(twoDaysAgo.count).toBe(1);
      // A day with no conversations
      const empty = result.find((r) => r.date === '2026-04-07')!;
      expect(empty.count).toBe(0);
    });

    it('honors a custom days window', async () => {
      const result = await withOrgContext(acmeId, () => getVolume(scoped, 7, NOW));
      expect(result).toHaveLength(7);
    });
  });
```

Add the import at the top of the test file:
```ts
import { getSummary, getVolume } from '../analytics/queries.js';
```
(Replace the existing `getSummary` import.)

- [ ] **Step 2: Run it to verify it fails**

Run:
```bash
cd backend && pnpm test -- analytics-queries
```
Expected: FAIL — `getVolume` not exported.

- [ ] **Step 3: Implement `getVolume`**

Append to `backend/src/analytics/queries.ts`:

```ts
import type { AnalyticsVolumeResponse } from '@ai-chat/shared';
import { getCurrentOrgId } from '../tenancy/context.js';
import { Prisma } from '@prisma/client';
import { startOfUtcDay } from './time.js';

// Raw SQL bypasses the tenancy extension, so we must read orgId explicitly
// and pass it as a parameter. This is the only place in analytics where
// tenant scoping is manual — it is covered by analytics-raw-scoping.test.ts.
export async function getVolume(
  prisma: AnyPrisma,
  days: number,
  now: Date = new Date(),
): Promise<AnalyticsVolumeResponse> {
  const orgId = getCurrentOrgId();
  if (!orgId) throw new Error('Missing org context for getVolume');

  const end = startOfUtcDay(now);
  const start = new Date(end.getTime() - (days - 1) * 86400_000);

  const rows = await (prisma as any).$queryRaw<Array<{ day: Date; count: bigint }>>`
    SELECT date_trunc('day', "startedAt") AS day,
           COUNT(*)::bigint AS count
    FROM "Conversation"
    WHERE "orgId" = ${orgId}
      AND "startedAt" >= ${start}
    GROUP BY 1
    ORDER BY 1
  `;

  const byDate = new Map<string, number>();
  for (const row of rows) {
    const iso = new Date(row.day).toISOString().slice(0, 10);
    byDate.set(iso, Number(row.count));
  }

  const out: AnalyticsVolumeResponse = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(start.getTime() + i * 86400_000);
    const iso = d.toISOString().slice(0, 10);
    out.push({ date: iso, count: byDate.get(iso) ?? 0 });
  }
  return out;
}
```

Move the top-of-file imports around so `Prisma`, `getCurrentOrgId`, `AnalyticsVolumeResponse`, and `AnyPrisma` are all imported once at the top — do not duplicate imports.

- [ ] **Step 4: Run the test to verify it passes**

Run:
```bash
cd backend && pnpm test -- analytics-queries
```
Expected: PASS, `getVolume` green.

- [ ] **Step 5: Commit**

```bash
git add backend/src/analytics/queries.ts backend/src/test/analytics-queries.test.ts
git commit -m "feat(analytics): implement getVolume query with zero-fill"
```

---

## Task 6: `getRatings()` and `getChannels()` query functions

**Files:**
- Modify: `backend/src/analytics/queries.ts`
- Modify: `backend/src/test/analytics-queries.test.ts`

Both use Prisma's `groupBy` and share the same zero-fill post-processing pattern.

- [ ] **Step 1: Write the failing tests**

Append to `analytics-queries.test.ts`:

```ts
  describe('getRatings', () => {
    it('returns five rows 1..5 with counts and percents summing to 100', async () => {
      const result = await withOrgContext(acmeId, () => getRatings(scoped));
      expect(result).toHaveLength(5);
      expect(result.map((r) => r.rating)).toEqual([1, 2, 3, 4, 5]);
      // Fixture: ratings [5, 4, 3, 1] (null excluded)
      const counts = Object.fromEntries(result.map((r) => [r.rating, r.count]));
      expect(counts).toEqual({ 1: 1, 2: 0, 3: 1, 4: 1, 5: 1 });
      const sum = result.reduce((s, r) => s + r.percent, 0);
      expect(sum).toBeCloseTo(100, 5);
    });
  });

  describe('getChannels', () => {
    it('returns three rows with counts and percents summing to 100', async () => {
      const result = await withOrgContext(acmeId, () => getChannels(scoped));
      expect(result).toHaveLength(3);
      const counts = Object.fromEntries(result.map((r) => [r.channel, r.count]));
      // Fixture: WEB×3, WHATSAPP×1, INSTAGRAM×1
      expect(counts).toEqual({ WEB: 3, WHATSAPP: 1, INSTAGRAM: 1 });
      const sum = result.reduce((s, r) => s + r.percent, 0);
      expect(sum).toBeCloseTo(100, 5);
    });
  });
```

Update the import to include the new functions:
```ts
import { getSummary, getVolume, getRatings, getChannels } from '../analytics/queries.js';
```

- [ ] **Step 2: Run it to verify it fails**

Run:
```bash
cd backend && pnpm test -- analytics-queries
```
Expected: FAIL — `getRatings` / `getChannels` not exported.

- [ ] **Step 3: Implement both functions**

Append to `backend/src/analytics/queries.ts`:

```ts
import type {
  AnalyticsRatingsResponse,
  AnalyticsChannelsResponse,
  Channel,
} from '@ai-chat/shared';

export async function getRatings(prisma: AnyPrisma): Promise<AnalyticsRatingsResponse> {
  const groups = await (prisma as any).conversation.groupBy({
    by: ['rating'],
    where: { rating: { not: null } },
    _count: { _all: true },
  });

  const byRating = new Map<number, number>();
  let total = 0;
  for (const g of groups as Array<{ rating: number | null; _count: { _all: number } }>) {
    if (g.rating == null) continue;
    byRating.set(g.rating, g._count._all);
    total += g._count._all;
  }

  return [1, 2, 3, 4, 5].map((rating) => {
    const count = byRating.get(rating) ?? 0;
    return { rating, count, percent: total === 0 ? 0 : (count / total) * 100 };
  });
}

const CHANNELS: Channel[] = ['WEB', 'WHATSAPP', 'INSTAGRAM'];

export async function getChannels(prisma: AnyPrisma): Promise<AnalyticsChannelsResponse> {
  const groups = await (prisma as any).conversation.groupBy({
    by: ['channel'],
    _count: { _all: true },
  });

  const byChannel = new Map<Channel, number>();
  let total = 0;
  for (const g of groups as Array<{ channel: Channel; _count: { _all: number } }>) {
    byChannel.set(g.channel, g._count._all);
    total += g._count._all;
  }

  return CHANNELS.map((channel) => {
    const count = byChannel.get(channel) ?? 0;
    return { channel, count, percent: total === 0 ? 0 : (count / total) * 100 };
  });
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run:
```bash
cd backend && pnpm test -- analytics-queries
```
Expected: PASS, all previous green.

- [ ] **Step 5: Commit**

```bash
git add backend/src/analytics/queries.ts backend/src/test/analytics-queries.test.ts
git commit -m "feat(analytics): implement getRatings and getChannels queries"
```

---

## Task 7: `getWorstPrompts()` query function

**Files:**
- Modify: `backend/src/analytics/queries.ts`
- Modify: `backend/src/test/analytics-queries.test.ts`

Raw SQL with join + `HAVING COUNT(DISTINCT c.id) >= 2`. Our fixture has only one conversation per rating per prompt_snapshot, so the default fixture returns zero rows. We need to extend the fixture for this test: a describe block that seeds a few more `Message` rows sharing one snapshot text.

- [ ] **Step 1: Write the failing test**

Append to `analytics-queries.test.ts`:

```ts
  describe('getWorstPrompts', () => {
    let extraConvIds: string[] = [];

    beforeAll(async () => {
      // Add 3 conversations sharing promptSnapshot "snap-bad" with low ratings
      // so the HAVING uses >= 2 floor is satisfied.
      const snaps: Array<{ rating: number; snap: string }> = [
        { rating: 1, snap: 'snap-bad' },
        { rating: 2, snap: 'snap-bad' },
        { rating: 2, snap: 'snap-bad' },
      ];
      for (const s of snaps) {
        const conv = await raw.conversation.create({
          data: {
            orgId: acmeId,
            userId,
            promptId,
            channel: 'WEB',
            status: 'CLOSED',
            rating: s.rating,
            startedAt: new Date(NOW.getTime() - 3 * 86400_000),
            closedAt: new Date(NOW.getTime() - 3 * 86400_000 + 60_000),
            durationSeconds: 60,
          },
        });
        await raw.message.create({
          data: {
            conversationId: conv.id,
            orgId: acmeId,
            role: 'USER',
            content: 'bad',
            promptSnapshot: s.snap,
            createdAt: new Date(NOW.getTime() - 3 * 86400_000),
          },
        });
        extraConvIds.push(conv.id);
      }
    });

    afterAll(async () => {
      await raw.message.deleteMany({ where: { conversationId: { in: extraConvIds } } });
      await raw.conversation.deleteMany({ where: { id: { in: extraConvIds } } });
    });

    it('returns worst prompts sorted ascending by avgRating, filtering by uses >= 2', async () => {
      const result = await withOrgContext(acmeId, () => getWorstPrompts(scoped));
      // "snap-bad" has 3 uses with ratings (1, 2, 2) -> avg 1.67
      // "snap-pro" has 4 uses with ratings (5, 4, 3, 1) -> avg 3.25
      expect(result.length).toBeGreaterThanOrEqual(2);
      expect(result[0]!.promptSnapshot).toBe('snap-bad');
      expect(result[0]!.avgRating).toBeCloseTo(5 / 3, 2);
      expect(result[0]!.uses).toBe(3);
    });

    it('truncates promptSnapshot to 120 chars', async () => {
      const longSnap = 'L'.repeat(300);
      const longConvs = await Promise.all([
        raw.conversation.create({
          data: {
            orgId: acmeId, userId, promptId, channel: 'WEB', status: 'CLOSED', rating: 1,
            startedAt: new Date(NOW.getTime() - 4 * 86400_000),
            closedAt: new Date(NOW.getTime() - 4 * 86400_000 + 1),
            durationSeconds: 1,
          },
        }),
        raw.conversation.create({
          data: {
            orgId: acmeId, userId, promptId, channel: 'WEB', status: 'CLOSED', rating: 1,
            startedAt: new Date(NOW.getTime() - 4 * 86400_000),
            closedAt: new Date(NOW.getTime() - 4 * 86400_000 + 1),
            durationSeconds: 1,
          },
        }),
      ]);
      for (const c of longConvs) {
        await raw.message.create({
          data: {
            conversationId: c.id, orgId: acmeId, role: 'USER', content: 'x',
            promptSnapshot: longSnap,
            createdAt: new Date(NOW.getTime() - 4 * 86400_000),
          },
        });
      }
      try {
        const result = await withOrgContext(acmeId, () => getWorstPrompts(scoped));
        const longRow = result.find((r) => r.promptSnapshot.startsWith('LLL'));
        expect(longRow).toBeDefined();
        expect(longRow!.promptSnapshot.length).toBe(120);
      } finally {
        await raw.message.deleteMany({ where: { conversationId: { in: longConvs.map((c) => c.id) } } });
        await raw.conversation.deleteMany({ where: { id: { in: longConvs.map((c) => c.id) } } });
      }
    });
  });
```

Add `getWorstPrompts` to the import line.

- [ ] **Step 2: Run it to verify it fails**

Run:
```bash
cd backend && pnpm test -- analytics-queries
```
Expected: FAIL — `getWorstPrompts` not exported.

- [ ] **Step 3: Implement `getWorstPrompts`**

Append to `backend/src/analytics/queries.ts`:

```ts
import type { AnalyticsWorstPromptsResponse } from '@ai-chat/shared';

const SNAPSHOT_MAX_CHARS = 120;

export async function getWorstPrompts(
  prisma: AnyPrisma,
): Promise<AnalyticsWorstPromptsResponse> {
  const orgId = getCurrentOrgId();
  if (!orgId) throw new Error('Missing org context for getWorstPrompts');

  const rows = await (prisma as any).$queryRaw<
    Array<{ promptSnapshot: string; avgRating: number; uses: bigint }>
  >`
    SELECT m."promptSnapshot" AS "promptSnapshot",
           AVG(c."rating")::float AS "avgRating",
           COUNT(DISTINCT c.id)::bigint AS uses
    FROM "Message" m
    JOIN "Conversation" c ON c.id = m."conversationId"
    WHERE m."orgId" = ${orgId}
      AND m.role::text = 'USER'
      AND m."promptSnapshot" IS NOT NULL
      AND c.rating IS NOT NULL
    GROUP BY m."promptSnapshot"
    HAVING COUNT(DISTINCT c.id) >= 2
    ORDER BY AVG(c."rating") ASC, COUNT(DISTINCT c.id) DESC
    LIMIT 5
  `;

  return rows.map((r) => ({
    promptSnapshot: r.promptSnapshot.slice(0, SNAPSHOT_MAX_CHARS),
    avgRating: r.avgRating,
    uses: Number(r.uses),
  }));
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run:
```bash
cd backend && pnpm test -- analytics-queries
```
Expected: PASS, all green.

- [ ] **Step 5: Commit**

```bash
git add backend/src/analytics/queries.ts backend/src/test/analytics-queries.test.ts
git commit -m "feat(analytics): implement getWorstPrompts query"
```

---

## Task 8: `getCsatByPrompt()` and `getResolutionRate()` query functions

**Files:**
- Modify: `backend/src/analytics/queries.ts`
- Modify: `backend/src/test/analytics-queries.test.ts`

- [ ] **Step 1: Write the failing tests**

Append to `analytics-queries.test.ts`:

```ts
  describe('getCsatByPrompt', () => {
    it('returns one row per prompt, ordered by avgRating desc', async () => {
      const result = await withOrgContext(acmeId, () => getCsatByPrompt(scoped));
      expect(result.length).toBeGreaterThanOrEqual(1);
      // Our single prompt is referenced by all fixture conversations
      const pro = result.find((r) => r.promptId === promptId);
      expect(pro).toBeDefined();
      expect(pro!.promptName).toBe('Pro');
      expect(pro!.totalConversations).toBeGreaterThanOrEqual(5);
      expect(pro!.ratedConversations).toBeGreaterThanOrEqual(4);
      expect(pro!.avgRating).toBeGreaterThan(0);
    });

    it('includes zero-use prompts with avgRating 0', async () => {
      const extra = await raw.prompt.create({
        data: { orgId: acmeId, name: 'Unused', systemPrompt: 'x', isBuiltIn: false },
      });
      try {
        const result = await withOrgContext(acmeId, () => getCsatByPrompt(scoped));
        const row = result.find((r) => r.promptId === extra.id);
        expect(row).toBeDefined();
        expect(row!.totalConversations).toBe(0);
        expect(row!.ratedConversations).toBe(0);
        expect(row!.avgRating).toBe(0);
      } finally {
        await raw.prompt.delete({ where: { id: extra.id } });
      }
    });
  });

  describe('getResolutionRate', () => {
    it('returns total, closed, open, resolutionRate for the fixture', async () => {
      const result = await withOrgContext(acmeId, () => getResolutionRate(scoped));
      expect(result.total).toBeGreaterThanOrEqual(5);
      expect(result.closed + result.open).toBe(result.total);
      expect(result.resolutionRate).toBeCloseTo(result.closed / result.total, 5);
    });

    it('returns zero rate on an empty org', async () => {
      const empty = await raw.organization.create({ data: { name: 'E2', slug: 'e2' } });
      try {
        const result = await withOrgContext(empty.id, () => getResolutionRate(scoped));
        expect(result).toEqual({ total: 0, closed: 0, open: 0, resolutionRate: 0 });
      } finally {
        await raw.organization.delete({ where: { id: empty.id } });
      }
    });
  });
```

Add both names to the import line.

- [ ] **Step 2: Run it to verify it fails**

Run:
```bash
cd backend && pnpm test -- analytics-queries
```
Expected: FAIL — not exported.

- [ ] **Step 3: Implement both functions**

Append to `backend/src/analytics/queries.ts`:

```ts
import type {
  AnalyticsCsatByPromptResponse,
  AnalyticsResolutionRateResponse,
} from '@ai-chat/shared';

export async function getCsatByPrompt(
  prisma: AnyPrisma,
): Promise<AnalyticsCsatByPromptResponse> {
  const orgId = getCurrentOrgId();
  if (!orgId) throw new Error('Missing org context for getCsatByPrompt');

  const rows = await (prisma as any).$queryRaw<
    Array<{
      promptId: string;
      promptName: string;
      avgRating: number;
      ratedConversations: bigint;
      totalConversations: bigint;
    }>
  >`
    SELECT p.id AS "promptId",
           p.name AS "promptName",
           COALESCE(AVG(c.rating) FILTER (WHERE c.rating IS NOT NULL), 0)::float AS "avgRating",
           COUNT(*) FILTER (WHERE c.rating IS NOT NULL)::bigint AS "ratedConversations",
           COUNT(c.id)::bigint AS "totalConversations"
    FROM "Prompt" p
    LEFT JOIN "Conversation" c ON c."promptId" = p.id AND c."orgId" = ${orgId}
    WHERE p."orgId" = ${orgId}
    GROUP BY p.id, p.name
    ORDER BY "avgRating" DESC, "ratedConversations" DESC
  `;

  return rows.map((r) => ({
    promptId: r.promptId,
    promptName: r.promptName,
    avgRating: r.avgRating,
    ratedConversations: Number(r.ratedConversations),
    totalConversations: Number(r.totalConversations),
  }));
}

export async function getResolutionRate(
  prisma: AnyPrisma,
): Promise<AnalyticsResolutionRateResponse> {
  const [total, closed] = await Promise.all([
    (prisma as any).conversation.count({}),
    (prisma as any).conversation.count({ where: { status: 'CLOSED' } }),
  ]);
  const open = total - closed;
  const resolutionRate = total === 0 ? 0 : closed / total;
  return { total, closed, open, resolutionRate };
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run:
```bash
cd backend && pnpm test -- analytics-queries
```
Expected: PASS, all seven query functions green.

- [ ] **Step 5: Commit**

```bash
git add backend/src/analytics/queries.ts backend/src/test/analytics-queries.test.ts
git commit -m "feat(analytics): implement getCsatByPrompt and getResolutionRate queries"
```

---

## Task 9: Raw-SQL scoping guard test

**Files:**
- Create: `backend/src/test/analytics-raw-scoping.test.ts`

This test does NOT require a database. It calls the three raw-SQL functions without an active org context and asserts they throw before touching the DB.

- [ ] **Step 1: Write the test**

Create `backend/src/test/analytics-raw-scoping.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { getVolume, getWorstPrompts, getCsatByPrompt } from '../analytics/queries.js';

// Dummy Prisma stub — we never reach the $queryRaw call because the guard throws first.
const stub = {
  $queryRaw: () => { throw new Error('should not be called'); },
} as any;

describe('analytics raw-SQL scoping guard', () => {
  it('getVolume throws without org context', async () => {
    await expect(getVolume(stub, 30, new Date())).rejects.toThrow(/org context/);
  });

  it('getWorstPrompts throws without org context', async () => {
    await expect(getWorstPrompts(stub)).rejects.toThrow(/org context/);
  });

  it('getCsatByPrompt throws without org context', async () => {
    await expect(getCsatByPrompt(stub)).rejects.toThrow(/org context/);
  });
});
```

- [ ] **Step 2: Run it**

Run:
```bash
cd backend && pnpm test -- analytics-raw-scoping
```
Expected: PASS, 3/3. The guards were already written in tasks 5/7/8; this test codifies them.

- [ ] **Step 3: Commit**

```bash
git add backend/src/test/analytics-raw-scoping.test.ts
git commit -m "test(analytics): guard raw-SQL queries require org context"
```

---

## Task 10: `/api/analytics/*` routes + HTTP integration test

**Files:**
- Create: `backend/src/analytics/routes.ts`
- Create: `backend/src/test/analytics-routes.test.ts`
- Modify: `backend/src/server.ts`

- [ ] **Step 1: Write the failing test**

Create `backend/src/test/analytics-routes.test.ts`:

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../server.js';
import { hashPassword } from '../auth/password.js';
import { hasDatabase, resetDb } from './helpers.js';

const d = hasDatabase ? describe : describe.skip;

d('analytics routes', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: PrismaClient;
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
    const prompt = await raw.prompt.create({
      data: { orgId: org.id, name: 'Pro', systemPrompt: 'p', isDefault: true, isBuiltIn: true },
    });
    const user = await raw.user.findFirstOrThrow({ where: { orgId: org.id } });
    await raw.conversation.create({
      data: { orgId: org.id, userId: user.id, promptId: prompt.id, channel: 'WEB', status: 'CLOSED', rating: 5 },
    });

    app = await buildApp();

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

  const endpoints: Array<[string, (body: any) => void]> = [
    ['/api/analytics/summary', (b) => {
      expect(b).toHaveProperty('totals.today');
      expect(b).toHaveProperty('satisfactionRate');
      expect(b).toHaveProperty('avgResponseTimeSeconds');
    }],
    ['/api/analytics/volume', (b) => {
      expect(Array.isArray(b)).toBe(true);
      expect(b.length).toBe(30);
    }],
    ['/api/analytics/volume?days=7', (b) => {
      expect(b.length).toBe(7);
    }],
    ['/api/analytics/ratings', (b) => {
      expect(b).toHaveLength(5);
    }],
    ['/api/analytics/channels', (b) => {
      expect(b).toHaveLength(3);
    }],
    ['/api/analytics/worst-prompts', (b) => {
      expect(Array.isArray(b)).toBe(true);
    }],
    ['/api/analytics/csat-by-prompt', (b) => {
      expect(Array.isArray(b)).toBe(true);
      expect(b.length).toBeGreaterThanOrEqual(1);
    }],
    ['/api/analytics/resolution-rate', (b) => {
      expect(b).toHaveProperty('total');
      expect(b).toHaveProperty('closed');
      expect(b).toHaveProperty('open');
      expect(b).toHaveProperty('resolutionRate');
    }],
  ];

  for (const [url, assert] of endpoints) {
    it(`GET ${url} returns 200 with the correct shape`, async () => {
      const res = await app.inject({
        method: 'GET', url,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      assert(res.json());
    });

    it(`GET ${url} returns 401 without a token`, async () => {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(401);
    });
  }

  it('GET /api/analytics/volume returns 400 on invalid days', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/analytics/volume?days=abc',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(400);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run:
```bash
cd backend && pnpm test -- analytics-routes
```
Expected: FAIL — routes don't exist yet. Tests return 404.

- [ ] **Step 3: Create `backend/src/analytics/routes.ts`**

```ts
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { makeRequireAuth } from '../auth/middleware.js';
import { withOrgContext } from '../tenancy/context.js';
import {
  getSummary,
  getVolume,
  getRatings,
  getChannels,
  getWorstPrompts,
  getCsatByPrompt,
  getResolutionRate,
} from './queries.js';

interface Deps {
  prisma: PrismaClient | ReturnType<PrismaClient['$extends']>;
  jwtSecret: string;
}

const VolumeQuery = z.object({
  days: z.coerce.number().int().positive().max(365).default(30),
});

export async function registerAnalyticsRoutes(app: FastifyInstance, deps: Deps) {
  const requireAuth = makeRequireAuth(deps.jwtSecret);
  const inOrg = <T>(req: any, fn: () => Promise<T>) => withOrgContext(req.user.orgId, fn);

  app.get('/api/analytics/summary', { preHandler: [requireAuth] }, async (req) =>
    inOrg(req, () => getSummary(deps.prisma)),
  );

  app.get('/api/analytics/volume', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = VolumeQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_query' });
    return inOrg(req, () => getVolume(deps.prisma, parsed.data.days));
  });

  app.get('/api/analytics/ratings', { preHandler: [requireAuth] }, async (req) =>
    inOrg(req, () => getRatings(deps.prisma)),
  );

  app.get('/api/analytics/channels', { preHandler: [requireAuth] }, async (req) =>
    inOrg(req, () => getChannels(deps.prisma)),
  );

  app.get('/api/analytics/worst-prompts', { preHandler: [requireAuth] }, async (req) =>
    inOrg(req, () => getWorstPrompts(deps.prisma)),
  );

  app.get('/api/analytics/csat-by-prompt', { preHandler: [requireAuth] }, async (req) =>
    inOrg(req, () => getCsatByPrompt(deps.prisma)),
  );

  app.get('/api/analytics/resolution-rate', { preHandler: [requireAuth] }, async (req) =>
    inOrg(req, () => getResolutionRate(deps.prisma)),
  );
}
```

- [ ] **Step 4: Wire routes in `backend/src/server.ts`**

Modify `backend/src/server.ts` — add the import and build a scoped client alongside the raw one:

```ts
import Fastify from 'fastify';
import fastifyMetrics from 'fastify-metrics';
import { loadConfig } from './config.js';
import { registerAuthRoutes } from './auth/routes.js';
import { registerWsServer } from './ws/server.js';
import { registerAnalyticsRoutes } from './analytics/routes.js';
import { buildRawPrisma, buildScopedPrisma } from './db.js';

export async function buildApp() {
  const config = loadConfig();
  const rawPrisma = buildRawPrisma();
  const scopedPrisma = buildScopedPrisma(rawPrisma);

  const app = Fastify({ logger: { level: config.logLevel } });

  await app.register(fastifyMetrics, { endpoint: '/metrics', clearRegisterOnInit: true });

  app.get('/health', async () => ({ status: 'ok' }));

  await registerAuthRoutes(app, { prisma: rawPrisma, jwtSecret: config.jwtSecret });
  await registerAnalyticsRoutes(app, { prisma: scopedPrisma, jwtSecret: config.jwtSecret });
  await registerWsServer(app, { jwtSecret: config.jwtSecret });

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

Note: the scoped client shares the raw client's connection pool via `$extends`, so disconnecting the raw client closes everything.

- [ ] **Step 5: Run the routes test**

Run:
```bash
cd backend && pnpm test -- analytics-routes
```
Expected: PASS. 17 assertions (8 endpoints × 2 + the 400 case).

- [ ] **Step 6: Run the whole backend test suite to check for regressions**

Run:
```bash
cd backend && pnpm test
```
Expected: PASS, all existing tests plus analytics still green.

- [ ] **Step 7: Commit**

```bash
git add backend/src/analytics/routes.ts backend/src/server.ts backend/src/test/analytics-routes.test.ts
git commit -m "feat(analytics): register REST routes and wire scoped prisma"
```

---

## Task 11: Extend tenancy isolation test with analytics endpoints

**Files:**
- Modify: `backend/src/test/tenancy-isolation.test.ts`

Add assertions that an Acme-scoped client hitting analytics query functions sees only Acme's data.

- [ ] **Step 1: Write the failing assertions**

Open `backend/src/test/tenancy-isolation.test.ts` and append a new `it` block before the final closing of the `d(...)` block. First, update the `beforeAll` to add a second conversation for Globex with a different rating/channel so the leak check has something to catch. (The existing fixture already has one conv per org.)

Add imports at the top:
```ts
import {
  getRatings,
  getChannels,
  getResolutionRate,
  getCsatByPrompt,
  getWorstPrompts,
  getVolume,
  getSummary,
} from '../analytics/queries.js';
```

Append this test:

```ts
  it('analytics queries only return Acme data when scoped to Acme', async () => {
    // Make Acme and Globex meaningfully different: Acme has rating=5 WEB, Globex has rating=1 WHATSAPP.
    await raw.conversation.updateMany({
      where: { orgId: acmeId },
      data: { rating: 5, status: 'CLOSED', channel: 'WEB' },
    });
    await raw.conversation.updateMany({
      where: { orgId: globexId },
      data: { rating: 1, status: 'CLOSED', channel: 'WHATSAPP' },
    });

    await withOrgContext(acmeId, async () => {
      const summary = await getSummary(scoped);
      expect(summary.totals.month).toBe(1);
      expect(summary.satisfactionRate).toBe(1); // only the 5-star Acme conv counts

      const ratings = await getRatings(scoped);
      expect(ratings.find((r) => r.rating === 5)!.count).toBe(1);
      expect(ratings.find((r) => r.rating === 1)!.count).toBe(0); // Globex's 1-star must not leak

      const channels = await getChannels(scoped);
      expect(channels.find((c) => c.channel === 'WEB')!.count).toBe(1);
      expect(channels.find((c) => c.channel === 'WHATSAPP')!.count).toBe(0);

      const volume = await getVolume(scoped, 30);
      const total = volume.reduce((s, r) => s + r.count, 0);
      expect(total).toBe(1);

      const resolution = await getResolutionRate(scoped);
      expect(resolution.total).toBe(1);

      const csat = await getCsatByPrompt(scoped);
      expect(csat).toHaveLength(1); // only Acme's prompt
      expect(csat[0]!.promptName).toBe('acme prompt');

      const worst = await getWorstPrompts(scoped);
      // fixture doesn't satisfy HAVING uses>=2, so expected to be empty —
      // the important thing is that it runs scoped without leaking Globex rows.
      expect(Array.isArray(worst)).toBe(true);
    });
  });
```

- [ ] **Step 2: Run the test**

Run:
```bash
cd backend && pnpm test -- tenancy-isolation
```
Expected: PASS. If any analytics query leaks Globex data, this fails.

- [ ] **Step 3: Commit**

```bash
git add backend/src/test/tenancy-isolation.test.ts
git commit -m "test(analytics): extend tenancy isolation with analytics query assertions"
```

---

## Task 12: Final verification — full backend test suite + type-check

**Files:** none

- [ ] **Step 1: Run the full test suite**

Run:
```bash
cd backend && pnpm test
```
Expected: all tests PASS — foundation's auth, tenancy, WS, config, password, JWT tests plus all analytics tests from this plan.

- [ ] **Step 2: Run the type-checker**

Run:
```bash
cd backend && pnpm lint
```
Expected: no TypeScript errors.

- [ ] **Step 3: Smoke-test one endpoint against real HTTP**

Run:
```bash
cd backend && pnpm dev &
sleep 3
TOKEN=$(curl -s -X POST http://localhost:8080/api/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"analyst@acme.test","password":"password123"}' | node -e 'process.stdin.on("data",d=>console.log(JSON.parse(d).token))')
curl -s http://localhost:8080/api/analytics/summary -H "authorization: Bearer $TOKEN"
kill %1
```
Expected: JSON response with `totals`, `satisfactionRate`, `avgResponseTimeSeconds`. (If Docker Postgres isn't seeded, run `pnpm db:seed` first.)

- [ ] **Step 4: Push the branch**

Pause and confirm with the user before pushing or opening a PR — per user instruction, never push without explicit confirmation.

---

## Self-Review Notes

- **Spec coverage:** All seven endpoints from spec §2 are covered by Tasks 4-8 and Task 10. Index migration covers spec §5. Validation and error handling (spec §6) are in Task 10 (zod parsing, 400 on bad query) and inside each query function (zero-safe division). All four test files from spec §7 are created: `analytics-queries.test.ts` (Task 4+), `analytics-routes.test.ts` (Task 10), extension of `tenancy-isolation.test.ts` (Task 11), `analytics-raw-scoping.test.ts` (Task 9).
- **No placeholders:** every step has exact code or exact commands.
- **Type consistency:** `AnyPrisma`, `getCurrentOrgId`, DTO imports defined once at the top of `queries.ts` and reused. Route handler shape (`{ prisma, jwtSecret }` deps) matches `server.ts` wiring in Task 10.
- **Commits:** 11 commits, all Conventional, no co-author trailer.
