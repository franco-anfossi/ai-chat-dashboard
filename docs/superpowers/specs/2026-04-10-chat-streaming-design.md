# Chat Streaming Design — AI Chat Dashboard

**Date:** 2026-04-10
**Sub-project:** 2 of 7 (Chat Streaming via OpenRouter)
**Status:** Design approved, awaiting implementation plan
**Depends on:** Sub-project 1 (Foundation) — merged

---

## 1. Context

Foundation (sub-project 1) delivered the authenticated `/ws` endpoint, the Prisma tenancy extension backed by `AsyncLocalStorage`, the zod-validated `OPENROUTER_*` config, the seed data, and the pinned shared WS protocol (`chat.start`, `chat.chunk`, `chat.done`, `chat.error`).

This spec covers **sub-project 2**: accept a `chat.send` from the client on the existing WS connection, call OpenRouter with the conversation's prompt and message history, stream tokens back as `chat.chunk` messages, persist the completed assistant message with its usage metadata, and handle errors cleanly. Multi-tenancy must flow through `withOrgContext` — no cross-org leaks, verified by an integration test.

**In scope:**
- OpenRouter streaming client (`backend/src/ai/openrouter.ts`) + reusable SSE parser (`backend/src/ai/sse.ts`).
- WS chat handler (`backend/src/ws/chat-handler.ts`) wired into the existing `/ws` route.
- Conversation/message service helpers for the handler's DB access (`backend/src/conversations/service.ts`).
- `ai_api_request_duration_seconds` histogram (first custom Prometheus metric) and the `ws_active_connections` gauge (deferred from Foundation).
- Unit tests for the SSE parser, OpenRouter client, and chat handler; integration tests for the end-to-end WS chat flow including cross-org rejection and mid-stream abort.

**Out of scope (deferred):**
- Conversation CRUD REST routes (sub-project 3).
- Analytics queries (sub-project 3).
- Frontend chat UI (sub-projects 4/5).
- Additional Prometheus metrics and Grafana dashboards (sub-project 6).
- Prompt/personality CRUD (Foundation seeds built-in prompts; CRUD lands in sub-project 3).

## 2. Constraints inherited from Foundation

These are non-negotiable and must NOT be changed by this sub-project:

- **Shared WS protocol** (`shared/src/ws-protocol.ts`) is pinned. Implement against `chat.start`, `chat.chunk { delta }`, `chat.done { usage? }`, `chat.error { error }` as-is.
- **Tenancy chokepoint** is the Prisma extension in `backend/src/tenancy/extension.ts`. Every DB call from the chat handler runs inside `withOrgContext(user.orgId, ...)`.
- **`findUnique` is banned** on tenant-scoped models by the extension — use `findFirst`.
- **`Message.orgId` is denormalized** — every insert must set it explicitly.
- **JWT payload** is already attached to the socket in `ws/server.ts` (`(socket as any).user`). The handler reads `orgId` from it.
- **Config fields** already exist: `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `OPENROUTER_ENDPOINT`.

## 3. Architecture

```
backend/src/
├── ai/
│   ├── openrouter.ts        # streamChatCompletion(params, signal) → AsyncIterable<Delta>
│   └── sse.ts               # parseSseStream(ReadableStream) → AsyncIterable<SseEvent>
├── conversations/
│   └── service.ts           # loadConversationForChat, persistUserMessage, persistAssistantMessage
├── metrics/
│   └── ai.ts                # ai_api_request_duration_seconds histogram + ws_active_connections gauge
├── ws/
│   ├── server.ts            # upgraded: dispatches chat.send, wires metrics gauge, injects deps
│   └── chat-handler.ts      # handleChatSend(socket, user, msg, deps)
└── test/
    ├── sse-parser.test.ts
    ├── openrouter-client.test.ts
    ├── chat-handler.test.ts          # fake stream, unit-level
    └── ws-chat.test.ts                # integration: real WS + DB + fake OpenRouter
```

### Unit boundaries

**`ai/sse.ts`** — pure async generator. Given a `ReadableStream<Uint8Array>`, yields `{ event?: string, data: string }` frames. No OpenRouter knowledge. Knows only SSE line framing: `data: …`, blank-line separators, multi-line `data:` concatenation, `[DONE]` sentinel passthrough. Unit tested against canned byte inputs.

**`ai/openrouter.ts`** — thin streaming client. Exports:
```ts
export interface StreamChatParams {
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
}
export interface StreamDelta {
  kind: 'delta';
  content: string;
}
export interface StreamUsage {
  kind: 'usage';
  tokens: number;
}
export type StreamEvent = StreamDelta | StreamUsage;

export function makeOpenRouterClient(deps: {
  apiKey: string;
  endpoint: string;
  fetchImpl?: typeof fetch;
}): (params: StreamChatParams, signal: AbortSignal) => AsyncIterable<StreamEvent>;
```
Wraps `fetch(endpoint, { method: 'POST', headers, body: JSON.stringify({ ...params, stream: true }), signal })`, feeds the response body through `parseSseStream`, decodes each frame as `{ choices: [{ delta: { content } }], usage? }`, yields `StreamDelta` per non-empty content, yields a single `StreamUsage` if the final frame includes `usage.total_tokens`. Terminates on `[DONE]`. Translates HTTP errors into typed exceptions (see §5).

**`conversations/service.ts`** — all Prisma access for the chat handler. Three functions, each assumes it runs inside `withOrgContext`:
```ts
loadConversationForChat(prisma, conversationId): Promise<LoadedConversation | null>
// returns { id, prompt: { systemPrompt }, messages: [{role, content}] ordered asc }

persistUserMessage(prisma, args: {
  conversationId, orgId, content, promptSnapshot
}): Promise<{ id: string }>

persistAssistantMessage(prisma, args: {
  id, conversationId, orgId, content, tokenCount, latencyMs
}): Promise<void>
```
`persistAssistantMessage` accepts a preallocated id so the handler can emit `chat.start { messageId }` before the row exists. Id is generated with `crypto.randomUUID()` (or `@paralleldrive/cuid2` if already in the tree — check during implementation and match Foundation's choice; the schema uses Prisma `@default(cuid())` so `cuid2` is the match).

**`ws/chat-handler.ts`** — orchestrates one `chat.send`. Signature:
```ts
export interface ChatHandlerDeps {
  prisma: ExtendedPrismaClient;
  streamChatCompletion: (p: StreamChatParams, s: AbortSignal) => AsyncIterable<StreamEvent>;
  model: string;
  inflight: Map<string, AbortController>; // shared across the WS server
  metrics: { observeAiRequestDuration(seconds: number, outcome: 'success' | 'error'): void };
}
export async function handleChatSend(
  send: (msg: ServerMsg) => void,
  user: JwtPayload,
  msg: Extract<ClientMsg, { type: 'chat.send' }>,
  deps: ChatHandlerDeps,
): Promise<void>;
```
Runs the full flow inside one `withOrgContext(user.orgId, ...)` call. Always emits exactly one terminal message per invocation: `chat.done` or `chat.error`.

**`ws/server.ts` changes** — minimal:
- Accept new deps: `streamChatCompletion`, `prisma`, `model`, `metrics`.
- On `connection`, increment `ws_active_connections`; on `close`, decrement.
- Add a process-scoped `inflight: Map<string, AbortController>` (one per server instance, keyed by `conversationId`).
- In the message handler's `chat.send` branch, call `handleChatSend`.
- On socket `close`, any in-flight abort controller owned by this socket is aborted (handler tracks ownership).

**`metrics/ai.ts`** — creates and exports:
- `ai_api_request_duration_seconds` (Histogram, labels: `outcome` = `success|error`, sensible buckets e.g. `[0.1, 0.25, 0.5, 1, 2, 5, 10, 20]`).
- `ws_active_connections` (Gauge, no labels).

Both registered against `fastify-metrics`' default Prometheus registry so `/metrics` picks them up automatically.

## 4. Data flow — one `chat.send`

```
client: { type: 'chat.send', conversationId, content }
        │
        ▼
ws/server.ts  ──► chat-handler.handleChatSend(send, user, msg, deps)
        │
        ▼
withOrgContext(user.orgId, async () => {
  1. conversation = loadConversationForChat(prisma, conversationId)
     └─ null?  → send chat.error "not_found"; return
  2. if inflight.has(conversationId) → send chat.error "busy"; return
  3. abort = new AbortController(); inflight.set(conversationId, abort)
  4. try {
       userMsg = persistUserMessage({ conversationId, orgId, content, promptSnapshot: conversation.prompt.systemPrompt })
       assistantId = generateId()
       send(chat.start { conversationId, messageId: assistantId })
       buffer = ''; totalTokens = 0; startedAt = performance.now()
       messagesForLlm = [
         { role: 'system', content: conversation.prompt.systemPrompt },
         ...conversation.messages.map(toOpenAiFormat),
         { role: 'user', content }
       ]
       for await (event of deps.streamChatCompletion({ model, messages: messagesForLlm }, abort.signal)) {
         if (event.kind === 'delta') {
           buffer += event.content
           send(chat.chunk { conversationId, messageId: assistantId, delta: event.content })
         } else if (event.kind === 'usage') {
           totalTokens = event.tokens
         }
       }
       latencyMs = Math.round(performance.now() - startedAt)
       persistAssistantMessage({ id: assistantId, conversationId, orgId, content: buffer, tokenCount: totalTokens || null, latencyMs })
       send(chat.done { conversationId, messageId: assistantId, usage: { tokens: totalTokens, latencyMs } })
       metrics.observeAiRequestDuration(latencyMs / 1000, 'success')
     } catch (err) {
       metrics.observeAiRequestDuration((performance.now() - startedAt) / 1000, 'error')
       if (err.name === 'AbortError') {
         // client disconnected or explicit abort — no terminal message (socket gone)
         return
       }
       send(chat.error { conversationId, error: categorize(err) })
     } finally {
       inflight.delete(conversationId)
     }
})
```

**Preallocated `messageId`:** the assistant message id is generated up front and stamped on `chat.start`, every `chat.chunk`, and `chat.done`. The DB row is only written on `chat.done`. This matches the pinned protocol (`chat.start { messageId }`) without needing a separate "optimistic row" write path.

**Ordering:** the handler is single-awaited end-to-end per call. Because `inflight` rejects a second `chat.send` for the same conversation, two sends can never interleave chunks or races on the row write.

## 5. Error model

All thrown errors convert to a `chat.error { conversationId, error: <category> }` message on the wire. Internally we log the full error with cause; we never send provider error strings to the client. Categories:

| Category | Trigger |
|---|---|
| `not_found` | Conversation id not visible to this org (tenancy extension filtered it out) |
| `busy` | An earlier `chat.send` is still streaming for this conversation |
| `rate_limited` | OpenRouter returned HTTP 429 |
| `unauthorized_upstream` | OpenRouter returned HTTP 401/403 (misconfigured key — logged as ERROR) |
| `upstream_unavailable` | OpenRouter returned HTTP 5xx or network error |
| `timeout` | Stream exceeded `STREAM_TIMEOUT_MS` (default 60_000) with no new data |
| `internal` | Anything else (logged with stack) |

**Typed exceptions** in `ai/openrouter.ts`:
```ts
class OpenRouterHttpError extends Error { constructor(public status: number, public body: string) }
class OpenRouterTimeoutError extends Error {}
```
The chat handler maps these to categories; unknown errors fall through to `internal`.

**Abort semantics:**
- Client disconnects → WS `close` event fires → server calls `abort.abort()` for any in-flight controllers owned by that socket → fetch rejects with `AbortError` → handler logs warn, **does not persist** an assistant row, **does not send** anything (the socket is gone). Inflight map is cleared in `finally`.
- Explicit timeout → same path but with a distinct error surfaced to the client (`timeout` category) and still no assistant row.

**User message persistence on error:** the user's `Message` row IS persisted (step 4 above runs before the stream starts). This matches user expectation: their prompt is a real intent and should appear in the history on reload even if the assistant failed. Only the assistant row is conditional on success.

## 6. Multi-tenancy guarantees

- `ws/server.ts` already validates the JWT on upgrade and attaches `user` to the socket with `orgId`.
- `handleChatSend` calls `withOrgContext(user.orgId, ...)` as its first action. Every subsequent Prisma call — `loadConversationForChat`, `persistUserMessage`, `persistAssistantMessage` — runs inside that context.
- `loadConversationForChat` uses `prisma.conversation.findFirst({ where: { id } })`, so the extension injects `WHERE orgId = <ctx>`. A conversation id from another org silently returns `null`, which collapses to `chat.error "not_found"`. No code path leaks the assistant row or streaming to a wrong-org socket.
- `persistUserMessage` / `persistAssistantMessage` pass `orgId` explicitly at the schema level; the denormalized column is set to `user.orgId`, which is the same org the Prisma extension enforces on reads.
- **Test contract:** an integration test seeds Org A and Org B with one conversation each, opens a WS for Org A's user, sends `chat.send` targeting Org B's conversation id, asserts `chat.error "not_found"` and zero messages written for Org B's conversation.

## 7. Testing strategy

### Unit — `test/sse-parser.test.ts`
- Single-line data frames → one event.
- Multi-line `data:` concatenation (newline joining) → one event with combined data.
- Multiple frames separated by blank lines → multiple events.
- `data: [DONE]` → yields a sentinel (or closes the iterator — implementation-defined; test whichever).
- Chunked boundary where a single frame is split across two stream reads → still yields one event.
- Empty `data: ` ignored.

### Unit — `test/openrouter-client.test.ts`
- `fetchImpl` injected as a stub returning a `Response` whose body is a `ReadableStream` built from a canned SSE string.
- Happy path: 3 deltas + `[DONE]` → yields 3 `{kind:'delta'}` events.
- Usage frame with `usage.total_tokens` → yields one `{kind:'usage'}` at end.
- HTTP 429 → throws `OpenRouterHttpError` with `status: 429`.
- HTTP 500 → throws `OpenRouterHttpError` with `status: 500`.
- Abort during iteration → rejects with `AbortError`.
- Malformed JSON in a `data:` frame → skipped (logged) without crashing the stream.

### Unit — `test/chat-handler.test.ts`
- Fake `streamChatCompletion` returning an async generator with scripted events.
- No DB: use a mock prisma object that records calls. (Or a lightweight in-memory fake — pick whichever lands more cleanly during implementation.)
- Happy path: emits `chat.start`, three `chat.chunk` with correct deltas, `chat.done` with buffered content and usage; asserts `persistAssistantMessage` called exactly once with the full buffer.
- Error path: fake throws `OpenRouterHttpError(429)` → emits `chat.error "rate_limited"`, `persistAssistantMessage` NOT called.
- Abort path: fake yields two deltas then throws `AbortError` → no terminal send, no assistant row.
- Busy path: `inflight` prepopulated with the conversationId → emits `chat.error "busy"` immediately, no DB calls.
- Missing conversation: mock returns null → emits `chat.error "not_found"`.

### Integration — `test/ws-chat.test.ts` (DB-gated via `hasDatabase`)
Uses a real Fastify instance, real Prisma client, real WebSocket client, and an injected **fake** `streamChatCompletion`. No actual OpenRouter calls in CI.
- **Happy path:** seed Org A + user + prompt + conversation. Open WS, send `chat.send`. Assert message sequence (`chat.start → chat.chunk × N → chat.done`). Assert `Message` row exists with `role=ASSISTANT`, `tokenCount`, `latencyMs`, correct `conversationId` and `orgId`. Assert user `Message` row also exists with the expected `promptSnapshot`.
- **Cross-org:** seed Org A and Org B. Connect as Org A's user, send `chat.send` with Org B's conversation id. Assert `chat.error "not_found"`. Assert no new messages in Org B's conversation. Assert no new messages in Org A either.
- **Provider failure:** fake throws `OpenRouterHttpError(500)`. Assert `chat.error "upstream_unavailable"`. Assert user message persisted (step 4 runs before stream), no assistant message.
- **Mid-stream abort:** fake yields two deltas, then the test closes the client socket. Assert no assistant row was written. Assert in-flight map is empty afterwards.
- **Busy:** send two `chat.send` back-to-back on the same conversation from the same socket; fake is slow on the first. Assert second gets `chat.error "busy"`.

### Non-goals for testing
- No live OpenRouter call in CI. We may add a manual smoke-test script (`pnpm smoke:openrouter`) that makes one real request for developer sanity-checking.
- No load/perf testing.
- No frontend — nothing frontend-facing exists yet.

## 8. Dependency wiring

`buildApp()` in `backend/src/server.ts` currently constructs:
- `rawPrisma` (unextended)
- `fastifyMetrics`
- auth routes
- `registerWsServer(app, { jwtSecret: config.jwtSecret })`

Changes:
1. Import `makeOpenRouterClient` from `ai/openrouter.ts`.
2. Import the extended `prisma` from `db.ts` (the existing file already exports it with the tenancy extension applied). The chat handler uses the extended client; auth routes keep using `rawPrisma` for user lookup because `User` is tenant-scoped and login runs before any org context exists — we need to audit this during implementation but it's likely already correct in Foundation.
3. Create the metrics hooks via `metrics/ai.ts`.
4. Construct the real client: `const streamChatCompletion = makeOpenRouterClient({ apiKey: config.openrouter.apiKey, endpoint: config.openrouter.endpoint })`.
5. Pass new deps into `registerWsServer`: `{ jwtSecret, prisma, streamChatCompletion, model: config.openrouter.model, metrics }`.

**Tests override `streamChatCompletion`.** The integration test imports `buildApp` with an env override and wires its own fake by exporting a test seam — either accept `buildApp(overrides?)` or export the deps wiring as a separate function `buildDeps()`. Decide during implementation; prefer the minimal change that doesn't leak test concerns into prod paths.

## 9. Commits plan

Conventional Commits, small units, no Co-Authored-By trailer:

1. `feat(backend): add SSE line parser for streaming responses`
2. `test(backend): cover SSE parser edge cases`
3. `feat(backend): add OpenRouter streaming client`
4. `test(backend): cover OpenRouter client happy path and errors`
5. `feat(backend): add conversation service helpers for chat handler`
6. `feat(backend): add ai and ws prometheus metrics`
7. `feat(backend): add ws chat-handler with streaming and error model`
8. `test(backend): unit tests for chat-handler with fake stream`
9. `feat(backend): wire chat-handler into ws server`
10. `test(backend): integration test for ws chat streaming`
11. `test(backend): integration test for cross-org chat rejection`
12. `test(backend): integration test for mid-stream abort and busy reject`

(Order may shift during implementation; intent is many small commits.)

## 10. Risks & open points

**Extended vs raw Prisma in the handler.** The handler needs the extended client so tenancy fires. The existing `db.ts` exports the extended client already — verify during implementation it's imported in `server.ts` (today `server.ts` uses `rawPrisma`; that's fine for auth but chat handler needs the extended one).

**`findFirst` on `Conversation` with `include`:** the extension scopes the top-level `findFirst` by `orgId`, but nested `include: { prompt, messages }` reads are NOT re-scoped by the extension (see the comment in `tenancy/extension.ts`). This is fine because messages and prompts share the parent's orgId by schema FK, but worth a one-line comment in `loadConversationForChat` to make the invariant explicit for future readers.

**Test fake injection seam.** Need to choose between (a) `buildApp({ streamChatCompletion })` override param, (b) `buildDeps()` exported helper, or (c) module-level singleton swap. Prefer (a) — smallest blast radius, no test code in prod paths beyond one optional arg. Lock this in during implementation.

**`fastify-metrics` registry sharing.** Foundation already calls `fastifyMetrics.register(..., { clearRegisterOnInit: true })` to survive multiple `buildApp()` calls in tests. The new histograms/gauges must register **after** `fastifyMetrics` so the clear doesn't wipe them. Simple: create them inside `buildApp`, not at module top-level.

**OpenRouter usage frame format.** OpenRouter includes `usage` only on the final frame when `stream_options: { include_usage: true }` is passed. Need to set that in the request body. Verify during implementation that the free-tier model in config actually honors it; fall back to `tokenCount: null` if not.

## 11. Next step

Invoke `writing-plans` to convert this design into a step-by-step implementation plan with explicit checkpoints.
