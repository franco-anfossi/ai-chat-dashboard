# Frontend Feature Views Design — AI Chat Dashboard

**Date:** 2026-04-10
**Sub-project:** 5 of 7 (Frontend feature views)
**Status:** Design approved, awaiting implementation plan

---

## 1. Context

This spec covers sub-project 5 of the AI Chat Dashboard technical test. Sub-projects 1–4 are merged to `develop`:

- **1 — Foundation:** monorepo, Prisma schema + tenancy extension, auth endpoints, WS handshake, seed data.
- **2 — Chat streaming:** WebSocket `chat.send` handler with OpenRouter streaming and `chat.start` / `chat.chunk` / `chat.done` / `chat.error` messages.
- **3 — REST analytics:** `/api/analytics/*` endpoints (summary, volume, ratings, channels, worst-prompts, csat-by-prompt, resolution-rate).
- **4 — Frontend shell:** auth context, protected router, app shell, WS context with `useWs` / `useWsSend` / `useWsSubscription` hooks.

Sub-project 5 implements the five protected pages the shell already routes to: `/resumen`, `/conversaciones`, `/conversaciones/:id`, `/analytics`, `/configuracion`. All page files exist as stubs in `frontend/src/pages/`.

**Scope boundary:**
- **In:** five feature pages end-to-end, narrowly-scoped backend additions for conversation CRUD / prompts CRUD / `GET /api/config/ai`, API client extensions, TanStack Query key factory, global WS-to-cache bridge, chart library + date library + additional shadcn components.
- **Out:** observability dashboards, CI, infrastructure (sub-projects 6 + 7), prompt deletion, prompt default-switching, prompt editing, user/org CRUD, full-text search, export.

**Missing infrastructure discovered during audit:**
- Backend: `/api/conversations/*`, `/api/prompts/*`, `/api/config/ai` are not implemented. Shared types exist for all of them. This sub-project adds the minimum handlers needed to unblock the UI.
- Frontend deps: `recharts` and `date-fns` are not installed. Several shadcn components are missing (`table`, `select`, `badge`, `tabs`, `textarea`, `dialog`, `popover`, `calendar`, `tooltip`).
- `ConversationDTO` in `@ai-chat/shared/domain.ts` is missing `user: { id, name }` and `messageCount: number`, both of which the list table needs. These fields are added as required (additive change, no existing consumer broken).

## 2. Backend Additions

Four new route files. No existing handlers change. All routes under `/api`, all require JWT auth, all auto-scope through the Prisma tenancy extension.

### `backend/src/conversations/routes.ts`

| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET | `/api/conversations` | `ListConversationsQuery` (zod-parsed) | `Paginated<ConversationDTO>` |
| POST | `/api/conversations` | `CreateConversationRequest { promptId? }` | `ConversationDTO` |
| GET | `/api/conversations/:id` | — | `ConversationDetailResponse` |
| POST | `/api/conversations/:id/rate` | `RateConversationRequest { rating: 1..5 }` | `ConversationDTO` |

- **List:** sorted by `startedAt DESC`. Applies filter predicates from the query. Includes `user: { select: { id, name } }` and `_count: { select: { messages: true } }` in the Prisma query and maps to `ConversationDTO`. Default `page = 1`, `pageSize = 20`, max `pageSize = 100`.
- **Create:** `promptId` defaults to the org's `isDefault` prompt; if the default is missing (shouldn't happen post-seed), 422 with a clear message. `channel: 'WEB'`, `status: 'OPEN'`. Publishes `conversation.created` via the hub.
- **Detail:** `conversation` + ordered `messages[]`. 404 if not found (the tenancy extension causes cross-org lookups to return null).
- **Rate:** atomic transaction sets `rating`, `status: 'CLOSED'`, `closedAt: now`, `durationSeconds: now - startedAt`. 422 if already rated or already closed. Publishes `conversation.updated`.

### `backend/src/prompts/routes.ts`

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/api/prompts` | — | `ListPromptsResponse` |
| POST | `/api/prompts` | `CreatePromptRequest { name, systemPrompt }` | `PromptDTO` |

- **List:** all prompts for the org, sorted `isDefault DESC, isBuiltIn DESC, createdAt ASC`.
- **Create:** `isBuiltIn: false`, `isDefault: false`. Name required, trimmed, 1–80 chars. `systemPrompt` 1–4000 chars.

`DELETE /api/prompts/:id` and `PATCH /api/prompts/:id/default` are intentionally **not** implemented — the UI does not expose either feature in this sub-project.

### `backend/src/config/routes.ts`

| Method | Path | Response |
|---|---|---|
| GET | `/api/config/ai` | `ConfigAIResponse { endpoint, modelLabel, apiKeyMasked }` |

- Reads from the existing validated `config` module. `endpoint` is the OpenRouter base URL, `modelLabel` is `OPENROUTER_MODEL`, `apiKeyMasked` = first `sk-` prefix if present + `...` + last 4 chars (or `****` if shorter than 8 chars). Never returns the raw key.

### Plugin registration

All three route files register as Fastify plugins under the `/api` prefix in `backend/src/server.ts`, next to the existing analytics/auth registrations.

### Tests

One integration test file per new route file in `backend/test/` following the existing vitest setup that seeds a real Postgres via the compose stack on host port 5433.

- **`conversations.test.ts`:** mints a JWT for Org A, verifies list / detail / create / rate golden paths and cross-org isolation (Org A token must not see any Org B conversation by id or in the list). Filter predicates each get a single-assertion check.
- **`prompts.test.ts`:** list returns seeded built-ins, create produces a new non-builtin, cross-org isolation.
- **`config.test.ts`:** key masking, 401 without token.

## 3. Shared Types Additions

**`shared/src/domain.ts` — `ConversationDTO`** gains two required fields:

```ts
export interface ConversationDTO {
  // ...existing fields
  user: { id: string; name: string };
  messageCount: number;
}
```

Both are populated by the backend on all existing and new endpoints that return a `ConversationDTO`. The integration-test seed already satisfies these (every conversation has a user, message count derives from the join).

No other shared-type changes.

## 4. Frontend Shared Infrastructure

### Dependencies to add

`pnpm --filter @ai-chat/frontend add`:

- `recharts` — charts on `/analytics`
- `date-fns` — date formatting + range picker helpers

shadcn components to generate (`pnpm dlx shadcn@latest add ...`):

- `table`, `select`, `badge`, `tabs`, `textarea`, `dialog`, `popover`, `calendar`, `tooltip`, `progress`

### `frontend/src/lib/api.ts` (extension)

Existing auth methods stay untouched. New resource groups added to the exported `api` object:

```ts
api.conversations = {
  list(query: ListConversationsQuery): Promise<Paginated<ConversationDTO>>;
  get(id: string): Promise<ConversationDetailResponse>;
  create(body: CreateConversationRequest): Promise<ConversationDTO>;
  rate(id: string, body: RateConversationRequest): Promise<ConversationDTO>;
};
api.prompts = {
  list(): Promise<ListPromptsResponse>;
  create(body: CreatePromptRequest): Promise<PromptDTO>;
};
api.analytics = {
  summary(): Promise<AnalyticsSummaryResponse>;
  volume(days?: number): Promise<AnalyticsVolumeResponse>;
  ratings(): Promise<AnalyticsRatingsResponse>;
  channels(): Promise<AnalyticsChannelsResponse>;
  worstPrompts(): Promise<AnalyticsWorstPromptsResponse>;
  csatByPrompt(): Promise<AnalyticsCsatByPromptResponse>;
  resolutionRate(): Promise<AnalyticsResolutionRateResponse>;
};
api.config = { ai(): Promise<ConfigAIResponse> };
```

All types imported from `@ai-chat/shared`. Zero local duplicates. Reuses the existing `setAuthToken`, `ApiError`, and 401-triggered-logout plumbing.

### `frontend/src/lib/queries.ts` (new)

TanStack Query key factory centralizing all keys so WS handlers can invalidate without string matching:

```ts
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
};
```

### `frontend/src/lib/global-ws-handlers.tsx` (new)

A component rendered once inside `ProtectedLayout`. Subscribes to `conversation.created` and `conversation.updated`, calls:

- `queryClient.invalidateQueries({ queryKey: qk.conversations.all })` — re-fetches list.
- For `conversation.updated`: also `queryClient.setQueryData(qk.conversations.detail(msg.conversation.id), ...)` when cache has it, to avoid a flicker.

This is the bridge between live WS events and TanStack Query cache. It keeps reconciliation logic out of every individual page.

## 5. /resumen — Resumen

Single `useQuery(qk.analytics.summary, api.analytics.summary)`.

**Layout:** responsive grid of KPI cards.

- **Hoy** — `totals.today`, lucide `Calendar` icon.
- **Esta semana** — `totals.week`, lucide `CalendarDays` icon.
- **Este mes** — `totals.month`, lucide `CalendarRange` icon.
- **Satisfacción** — `satisfactionRate` as a percent, lucide `Star` icon.
- **Tiempo promedio de respuesta** — `avgResponseTimeSeconds` formatted as `X.Xs`, lucide `Timer` icon.

Each card: shadcn `Card` + muted label + big number + icon.

**States:**
- Loading: five `Skeleton` placeholders matching the card layout.
- Error: inline `Card` with an error message and a "Reintentar" button calling `refetch()`.
- Zero state: still renders cards — `0` is a valid value.

## 6. /analytics — Analytics

Six parallel queries (`summary` reused, plus volume, channels, ratings, worst-prompts, csat-by-prompt, resolution-rate). Each chart card independently shows its own loading / error / empty state.

**Layout:** responsive grid.

| Card | Chart type | Data |
|---|---|---|
| Volumen por día | Recharts `AreaChart`, smooth curve, muted fill | 30-day volume |
| Distribución por canal | Recharts `PieChart`, legend below | channels |
| Distribución de calificaciones | Recharts `BarChart`, 5 bars with percent labels | ratings |
| CSAT por prompt | Horizontal Recharts `BarChart` | csat-by-prompt |
| Tasa de resolución | Big stat number + shadcn `Progress` bar | resolution-rate |
| Prompts peor calificados | shadcn `Table` (5 rows: snapshot truncated, avg rating, uses) | worst-prompts |

**Chart theming:** uses shadcn's recharts recipe with CSS variables `--chart-1..--chart-5`. Any missing variables are added to `frontend/src/styles/globals.css`.

**No global date-range selector.** `/api/analytics/volume` accepts `?days` but the UI hardcodes 30. YAGNI.

**"Worst prompts" renders as a table, not a chart**, because 5 rows of text+number read better that way.

## 7. /conversaciones — Conversaciones

**Layout:** single `Card` with a filter toolbar on top and a table below.

### Filter toolbar

- **Date range** — shadcn `Popover` + `Calendar` (range mode). Produces `from`/`to` ISO strings. Default: empty.
- **Status** — `Select`: `Todas | Abiertas | Cerradas`.
- **Channel** — `Select`: `Todos | Web | WhatsApp | Instagram`.
- **Min rating** — `Select`: `Cualquiera | ≥1 | ≥2 | ≥3 | ≥4 | =5`.
- **"Limpiar filtros"** ghost button, visible only when at least one filter is active.
- **"Nuevo chat"** button, right-aligned. Calls `api.conversations.create({})`, invalidates `qk.conversations.all`, navigates to `/conversaciones/:id` of the returned conversation.

Filters live in `useSearchParams` so reloads / back / forward preserve state. Changing any filter resets `page` to 1.

### Table

shadcn `Table` with columns:

| Column | Source | Render |
|---|---|---|
| Fecha | `startedAt` | relative (date-fns `formatDistanceToNow`) + `Tooltip` with absolute |
| Usuario | `user.name` | shadcn `Avatar` initials + name |
| Canal | `channel` | colored `Badge` |
| Estado | `status` | colored `Badge` |
| Mensajes | `messageCount` | number |
| Rating | `rating` | 5 star glyphs filled to rating, `—` if null |
| Duración | `durationSeconds` | `XmYs` humanized if closed, `—` if open |

Row click navigates to `/conversaciones/:id`.

### Query + pagination

```ts
useQuery({
  queryKey: qk.conversations.list(query),
  queryFn: () => api.conversations.list(query),
  placeholderData: keepPreviousData,
});
```

Footer: "Página X de Y" + Prev/Next buttons. `pageSize = 20` fixed. No page-size selector.

**States:**
- Loading: skeleton rows.
- Error: inline error with retry.
- Empty: "No hay conversaciones que coincidan con los filtros."

## 8. /conversaciones/:id — ChatDetail

The streaming-heavy page.

### State model

```ts
type RenderMessage =
  | { kind: 'persisted'; message: MessageDTO }
  | { kind: 'streaming'; content: string };

// Component state
const [persisted, setPersisted] = useState<MessageDTO[]>([]);
const [streamingContent, setStreamingContent] = useState<string | null>(null);
```

The render list is `[...persisted, streamingContent !== null && { kind: 'streaming', content: streamingContent }]`.

### Lifecycle

1. **Mount:** `useQuery(qk.conversations.detail(id), () => api.conversations.get(id))`. On success, `setPersisted(messages)` via `useEffect`.
2. **User sends:**
   - Append an optimistic `MessageDTO`-shaped user message with a temp id (`local-<uuid>`).
   - `setStreamingContent('')`.
   - `useWsSend()({ type: 'chat.send', conversationId: id, content })`.
3. **`chat.start`:** no-op visually. Used only as an acknowledgement.
4. **`chat.chunk`:** filter `msg.conversationId === id`; `setStreamingContent(prev => (prev ?? '') + msg.delta)`.
5. **`chat.done`:** push a new `MessageDTO` (role `ASSISTANT`, content = final `streamingContent`, `id = msg.messageId`, `createdAt: now`, `tokenCount` / `latencyMs` from `msg.usage` if present). Clear `streamingContent`.
6. **`chat.error`:** clear `streamingContent`, toast the error via `sonner`, and invalidate `qk.conversations.detail(id)` to re-fetch server truth (the server persisted the user message per sub-project 2's handler; re-fetching replaces the local optimistic copy with the real one).
7. **Unmount mid-stream:** subscription auto-cleans up. The global WS stays open. The local streaming state is lost; the final persisted message will appear on the next mount via the query.

### Refresh reconciliation

On hard reload mid-stream, the in-flight assistant turn is lost client-side because the server only persists on `chat.done`. The user can re-send if no response appears. This tradeoff is acceptable for the demo and noted in a code comment at the effect.

### UI layout

- **Header `Card`** — prompt name, channel `Badge`, status `Badge`, started-at relative, star-rating control.
- **Message list** — ChatGPT-style scrollable area. User right-aligned, assistant left-aligned, avatars, muted timestamps, content in `prose` typography. Auto-scroll to bottom on new content.
- **Streaming indicator** — animated block cursor `▋` appended to `streamingContent` while it is non-null.
- **Composer** — `Textarea` + "Enviar" button. Enter sends, Shift+Enter inserts newline. Disabled when `streamingContent !== null` OR `conversation.status === 'CLOSED'`. Hidden entirely when closed.
- **Rating control** — 5 clickable stars in the header. Only enabled when `status === 'OPEN'` and no stream in flight. Tooltip: "Calificar y cerrar conversación". On click, calls `api.conversations.rate(id, { rating })` via a `useMutation` that invalidates `qk.conversations.detail(id)` and `qk.conversations.all`. Closed conversations render stars read-only, filled to the persisted rating.

### Active prompt lookup

Separate `useQuery(qk.prompts, api.prompts.list)` (cached across the session). Look up `conversation.promptId → prompt.name`. If the prompt was deleted (edge case — not currently possible since deletion is out of scope, but defensive), fall back to "Prompt eliminado".

## 9. /configuracion — Configuración

Two stacked `Card`s.

### Card 1 — "Prompts disponibles"

- `useQuery(qk.prompts, api.prompts.list)`.
- Responsive grid of mini-cards per prompt. Each shows:
  - `name`
  - `Incorporado` badge if `isBuiltIn`
  - `Por defecto` badge if `isDefault`
  - 3-line fade-truncated preview of `systemPrompt`
  - "Ver completo" button opening a shadcn `Dialog` with the full text
- Top-right: "Nuevo prompt" button opening a `Dialog` with a `react-hook-form` + zod form:
  - `name`: trimmed, 1–80 chars
  - `systemPrompt`: 1–4000 chars (`Textarea`)
  - Submit calls `api.prompts.create`, invalidates `qk.prompts`, closes dialog, toasts success.

**No editing, no deleting, no default-switching.** Out of scope for this sub-project.

### Card 2 — "Configuración IA"

- `useQuery(qk.configAi, api.config.ai)`.
- Three labeled rows:
  - `Endpoint` — value + copy button (lucide `Copy` + `navigator.clipboard.writeText`, toast on success).
  - `Modelo` — value only.
  - `API key` — masked value only.
- Loading / error states mirror other pages.

## 10. Shared UI States

All feature pages follow the same conventions:

- **Loading:** shadcn `Skeleton` placeholders matching the final layout.
- **Error:** inline error card with a short message and a "Reintentar" button that calls the query's `refetch()`.
- **Empty:** domain-appropriate copy, no error styling.

All user-initiated failures (mutations, sends, rate) surface via the existing `sonner` toast.

## 11. Testing Strategy

- **Backend:** integration tests per new route file (section 2). Vitest + real Postgres on host port 5433. Cross-org isolation tests for `conversations` and `prompts` are required.
- **Frontend:** each feature page gets a golden-path integration test using vitest + React Testing Library, mocking `api` at the module boundary and `useWsSubscription` / `useWsSend` via a test harness that replays canned `ServerMsg` sequences. ChatDetail gets extra tests for optimistic send + `chat.chunk` accumulation + `chat.error` rollback.
- **Manual browser verification:** after each page lands, run `pnpm dev` (docker compose up), log in as `analyst@acme.test / password123`, and click through the golden path + edge cases for that page. Check the browser console for warnings. Type checking and vitest do not verify feature correctness — manual verification is required before marking a page done.

## 12. Implementation Order

1. Backend: `conversations` routes + tests.
2. Backend: `prompts` routes + tests.
3. Backend: `config/ai` route + tests.
4. Shared: `ConversationDTO` additions + backend mapper updates + rebuild shared package.
5. Frontend: install deps, add shadcn components, extend `api.ts`, add `queries.ts`, add `global-ws-handlers.tsx` and mount in `ProtectedLayout`.
6. Frontend: `/resumen`.
7. Frontend: `/conversaciones` list.
8. Frontend: `/conversaciones/:id` ChatDetail (the streaming one).
9. Frontend: `/analytics`.
10. Frontend: `/configuracion`.
11. Final browser smoke test of all five pages end-to-end.

Each step is a small Conventional Commit. No Co-Authored-By trailer per project convention.

## 13. Out of Scope

- Prompt editing, deletion, default-switching.
- Conversation deletion, search, export, bulk actions.
- Analytics date-range controls.
- `ws_active_connections` connectivity banner (status exists on `useWs()`, no UI consumer in this sub-project).
- User / org CRUD. No signup.
- Observability dashboards, CI, infrastructure.

## 14. Open Questions

None. All decisions locked.

## 15. Next Step

Invoke the `writing-plans` skill to convert this design into a step-by-step implementation plan with explicit checkpoints.
