## Analytics Queries Design — AI Chat Dashboard

**Date:** 2026-04-10
**Sub-project:** 3 of 7 (Analytics REST endpoints)
**Depends on:** Foundation (sub-project 1, merged)

---

## 1. Context

Foundation pinned the Prisma schema, the tenancy extension, seed data for two orgs, and the analytics response DTOs in `shared/src/api-types.ts`. This sub-project implements the REST endpoints that back the dashboard's analytics views: conversation volume over time, rating distribution, channel mix, worst-performing prompts, CSAT by prompt, resolution rate, and the summary KPI block.

The DTOs are pinned contracts — this sub-project consumes them unchanged.

**Audience:** Customer Success / Operations Analyst viewing dashboards. Numbers must be readable in a single glance, with no missing buckets on histograms or pie charts.

**Scope boundary for this sub-project:**
- In: seven analytics GET endpoints, a scoped Prisma client helper, one index migration, query + route + tenancy isolation tests.
- Out: frontend consumption, caching, date-range filters beyond `?days=` on volume, per-user slicing, CSV export.

## 2. Endpoint Inventory

All under `/api/analytics`, all require `Authorization: Bearer`, all scoped by the Prisma tenancy extension (or by explicit `orgId` parameter on raw SQL calls).

| Method | Path | Response DTO |
|---|---|---|
| GET | `/summary` | `AnalyticsSummaryResponse` |
| GET | `/volume?days=N` | `AnalyticsVolumeResponse` |
| GET | `/ratings` | `AnalyticsRatingsResponse` |
| GET | `/channels` | `AnalyticsChannelsResponse` |
| GET | `/worst-prompts` | `AnalyticsWorstPromptsResponse` |
| GET | `/csat-by-prompt` | `AnalyticsCsatByPromptResponse` |
| GET | `/resolution-rate` | `AnalyticsResolutionRateResponse` |

## 3. Architecture

Three files under `backend/src/analytics/`:

- **`queries.ts`** — pure async functions, one per endpoint. Each takes a scoped `PrismaClient` and returns its DTO. No Fastify imports. Post-processing (gap-filling, percent normalization, bucket zero-fill) lives here alongside the query.
- **`routes.ts`** — Fastify plugin registering seven GET routes, running `requireAuth`, wrapping each handler in `withOrgContext(req.user.orgId, ...)`, and delegating to `queries.ts`.
- **`service.ts`** — only created if post-processing grows beyond inline helpers. Likely unnecessary.

### Scoped Prisma client

`backend/src/db.ts` gains a `buildScopedPrisma()` factory that returns `new PrismaClient(...).$extends(buildTenancyExtension())`. `server.ts` is updated to build both the raw client (for auth login) and the scoped client (for tenant-owned routes) and pass each to the appropriate registrar.

### Raw SQL boundary

`date_trunc('day', ...)` grouping and multi-table aggregations are awkward in Prisma's query builder, so `volume` and `worst-prompts` (and `csat-by-prompt`) use `$queryRaw`. Because `$queryRaw` bypasses the tenancy extension, each raw query:

1. Reads `orgId` via `getCurrentOrgId()` at the top of the function and throws if missing.
2. Passes `orgId` as a parameterized placeholder (`$1`), never interpolated.
3. Has a companion unit test that calls it without org context and asserts it throws.

This is the only place in the codebase where tenant scoping is manual. It gets a comment on every function.

### Typing at the raw-SQL boundary

Each `$queryRaw` return row is typed with a generic annotation matching the shared DTO row shape. For defensive typing against schema drift, the result is validated once with a small zod parser at the edge (raw queries only — builder calls are already typed by Prisma). Parse failure throws 500.

## 4. Per-Endpoint Queries

### 4.1 `GET /api/analytics/summary`

Response: `{ totals: {today, week, month}, satisfactionRate, avgResponseTimeSeconds }`.

- **`totals`** — three `prisma.conversation.count({ where: { startedAt: { gte: boundary } } })` calls in parallel. Boundaries computed in JS at call time:
  - `today` = UTC midnight (current day, 00:00Z)
  - `week` = UTC Monday 00:00Z of current ISO week
  - `month` = UTC first-of-month 00:00Z
- **`satisfactionRate`** — two counts in parallel: `count(rating >= 4)` and `count(rating IS NOT NULL)`. Return `count4plus / countRated`, or `0` when denominator is 0. Rating ∈ {1..5}, so "≥4" ≡ "4 or 5 stars".
- **`avgResponseTimeSeconds`** — `prisma.message.aggregate({ _avg: { latencyMs }, where: { role: 'ASSISTANT', latencyMs: { not: null } } })`. Divide by 1000. Return `0` when no assistant messages.

Timezone for `today/week/month`: **UTC, calendar boundaries**. Matches analyst mental model ("this week's volume"). Documented in README as a known tradeoff (Chile-based analysts see "today" flip at 21:00 local).

### 4.2 `GET /api/analytics/volume?days=N`

Response: `Array<{ date: 'YYYY-MM-DD', count: number }>`, default `days=30`, capped at 365.

```sql
SELECT date_trunc('day', "startedAt")::date AS day,
       COUNT(*)::int AS count
FROM "Conversation"
WHERE "orgId" = $1
  AND "startedAt" >= $2
GROUP BY 1
ORDER BY 1
```

Post-processing in `queries.ts`: iterate from `now - days` to `now`, fill zero-count days that the SQL didn't return, so the chart has no gaps. Date serialized as `YYYY-MM-DD` string (ISO date without time) for stable JSON.

Query validation: `days` parsed with zod as positive int, max 365. Bad input → 400.

### 4.3 `GET /api/analytics/ratings`

Response: `Array<{ rating: 1..5, count, percent }>` — always five rows.

- `prisma.conversation.groupBy({ by: ['rating'], where: { rating: { not: null } }, _count: { _all: true } })`.
- Post-processing: fill missing rating buckets 1–5 with `count: 0`, compute `percent = count / total * 100` where `total` is the sum of non-null ratings. Return sorted ascending by rating.
- Returns all five rows with `count: 0, percent: 0` if there are no rated conversations.

### 4.4 `GET /api/analytics/channels`

Response: `Array<{ channel, count, percent }>` — always three rows (WEB, WHATSAPP, INSTAGRAM).

- `prisma.conversation.groupBy({ by: ['channel'], _count: { _all: true } })`.
- Post-processing: fill missing enum values with zero, compute percent over the total.

### 4.5 `GET /api/analytics/worst-prompts`

Response: top 5 promptSnapshot texts sorted by worst avg rating.

```sql
SELECT m."promptSnapshot",
       AVG(c."rating")::float AS "avgRating",
       COUNT(DISTINCT c.id)::int AS uses
FROM "Message" m
JOIN "Conversation" c ON c.id = m."conversationId"
WHERE m."orgId" = $1
  AND m.role = 'USER'
  AND m."promptSnapshot" IS NOT NULL
  AND c.rating IS NOT NULL
GROUP BY m."promptSnapshot"
HAVING COUNT(DISTINCT c.id) >= 2
ORDER BY "avgRating" ASC, uses DESC
LIMIT 5
```

- `HAVING COUNT(DISTINCT c.id) >= 2` — a single 1-star conversation must not dominate the "worst" list. Two is arbitrary but defensible as a minimum sample.
- Service truncates `promptSnapshot` to first 120 characters in the response — full text would blow up the JSON.
- Uses `promptSnapshot` (not `promptId`) so deleting or renaming a prompt doesn't retroactively corrupt history — this is the reason `promptSnapshot` exists in the schema.

### 4.6 `GET /api/analytics/csat-by-prompt`

Response: one row per live prompt, including zero-use prompts, sorted by avgRating descending.

```sql
SELECT p.id AS "promptId",
       p.name AS "promptName",
       COALESCE(AVG(c.rating) FILTER (WHERE c.rating IS NOT NULL), 0)::float AS "avgRating",
       COUNT(*) FILTER (WHERE c.rating IS NOT NULL)::int AS "ratedConversations",
       COUNT(c.id)::int AS "totalConversations"
FROM "Prompt" p
LEFT JOIN "Conversation" c ON c."promptId" = p.id AND c."orgId" = $1
WHERE p."orgId" = $1
GROUP BY p.id, p.name
ORDER BY "avgRating" DESC, "ratedConversations" DESC
```

This complements worst-prompts: worst-prompts is a retroactive audit (grouping by the text of the system prompt as captured at message time), csat-by-prompt is the current-state view (grouping by the live Prompt row).

### 4.7 `GET /api/analytics/resolution-rate`

Response: `{ total, closed, open, resolutionRate }`.

- Two `prisma.conversation.count` calls in parallel: `total` (no filter) and `closed` (`status: 'CLOSED'`).
- `open = total - closed`, `resolutionRate = closed / total` (or `0` when `total === 0`).

## 5. Index Changes

One new index, in a new migration named `add_analytics_indexes`:

```prisma
model Conversation {
  // ...existing fields...
  @@index([orgId, channel])
}
```

Rationale: the channels groupBy benefits from an index on `(orgId, channel)` — without it, Postgres scans the org partition and hash-aggregates. Seed data is small enough it doesn't matter, but the index is cheap and makes intent clear.

Everything else is already covered by foundation's indexes:
- `(orgId, startedAt DESC)` — serves volume, summary.totals.
- `(orgId, rating)` — serves ratings, summary.satisfactionRate.
- `(orgId, promptId)` — serves csat-by-prompt.
- `Message (orgId, role)` — serves summary.avgResponseTimeSeconds.
- `Message (conversationId, createdAt)` — serves the worst-prompts join.

No speculative indexes.

## 6. Validation & Error Handling

- Route query params parsed with zod (`days` on `/volume`). Invalid → 400 with `{error: 'invalid_query'}`.
- Raw SQL results validated once by zod parsers at the edge. Parse failure → 500 (unexpected schema drift).
- Division-by-zero cases (`satisfactionRate`, `resolutionRate`, `percent` on empty datasets) return `0`, never `NaN` or `null`.
- All endpoints return 200 with zero-filled DTOs when the org has no data, never 404. The frontend renders empty states, not errors.

## 7. Testing Strategy

Four test files, all Vitest, all reusing `backend/src/test/helpers.ts`:

### 7.1 `analytics-queries.test.ts` (unit-ish, real DB)
- Seeds a single Acme org with deterministic fixture data: 10 conversations across known dates, known channel distribution, known rating distribution, known assistant latencies.
- Calls each query function directly (not through HTTP) within `withOrgContext(acmeId, ...)`.
- Asserts exact numeric outputs. This is the regression harness — if someone breaks a query, this fails loudly.

### 7.2 `analytics-routes.test.ts` (integration)
- Boots `buildApp()`, logs in as Acme's analyst, hits each `/api/analytics/*` route.
- Asserts status 200 and structural shape (top-level keys, array-ness). Leaves numeric assertions to the queries test.

### 7.3 Extension to `tenancy-isolation.test.ts`
- Seeds Acme + Globex with disjoint data.
- Mints an Acme JWT, hits every analytics endpoint.
- Asserts no Globex data bleeds through: volume has only Acme dates, ratings sum matches Acme's rated count, channels sum matches Acme's totals, csat-by-prompt and worst-prompts reference only Acme's prompts.
- This is the load-bearing test for the sub-project — the whole point of multi-tenancy is that it cannot leak.

### 7.4 Raw-SQL scoping guard
- Unit test (no DB required) that calls `volume()`, `worstPrompts()`, `csatByPrompt()` without an active org context and asserts they throw.
- Guards against future regressions where a new raw query forgets to check `getCurrentOrgId()`.

## 8. Deliverables

- `backend/src/analytics/queries.ts`, `routes.ts`
- `backend/src/db.ts` with `buildScopedPrisma()` helper
- `backend/src/server.ts` updated to register analytics routes with the scoped client
- `backend/prisma/migrations/<ts>_add_analytics_indexes/migration.sql`
- `backend/src/test/analytics-queries.test.ts`
- `backend/src/test/analytics-routes.test.ts`
- `backend/src/test/tenancy-isolation.test.ts` extended with analytics assertions
- `backend/src/test/analytics-raw-scoping.test.ts`

All committed as small, conventional commits on `feature/analytics`.

## 9. Out of Scope

- Caching, materialized views, query result memoization (dataset is tiny)
- Date-range filters on endpoints other than `/volume`
- Per-user or per-conversation analytics
- CSV / Excel export
- Frontend consumption (sub-project 5)
- Prometheus custom metrics for analytics query latency (sub-project 6)

## 10. Open Questions

None. Semantics locked: calendar-boundary UTC for summary totals; 120-char snapshot truncation in worst-prompts; `HAVING uses >= 2` floor in worst-prompts; zero-filled empty buckets on ratings/channels/volume.

## 11. Next Step

Invoke `superpowers:writing-plans` to convert this design into a step-by-step implementation plan.
