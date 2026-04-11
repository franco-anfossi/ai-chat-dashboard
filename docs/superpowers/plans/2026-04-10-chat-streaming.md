# Chat Streaming Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Accept `chat.send` over the authenticated WS, stream OpenRouter tokens back as `chat.chunk` messages, persist the completed assistant message with usage metadata, and cover the flow end-to-end including cross-org rejection and mid-stream abort.

**Architecture:** A thin SSE parser feeds an OpenRouter streaming client that emits typed `{delta|usage}` events. The WS chat handler orchestrates one `chat.send` inside `withOrgContext(user.orgId, ...)`: load the conversation through the tenancy extension, persist the user message, stream tokens (emitting `chat.start` → `chat.chunk × N` → `chat.done`), persist the assistant message on success. All OpenRouter failures collapse to a categorized `chat.error`. Tests inject a fake `streamChatCompletion` — no live provider calls in CI.

**Tech Stack:** Node 24, TypeScript 5.7, Fastify 5, `@fastify/websocket`, Prisma 6 (with tenancy extension), `prom-client` (already transitive via `fastify-metrics`), Vitest 3, `ws` client for integration tests.

**Spec:** `docs/superpowers/specs/2026-04-10-chat-streaming-design.md`

---

## File Structure

**New files:**
- `backend/src/ai/sse.ts` — Pure SSE line-framing parser. Async generator over a `ReadableStream<Uint8Array>`, yields `{data: string}` frames.
- `backend/src/ai/openrouter.ts` — OpenRouter streaming client factory. Wraps `fetch` + the SSE parser, yields `{kind: 'delta'|'usage', ...}` events. Throws typed errors.
- `backend/src/conversations/service.ts` — Three DB helpers the chat handler calls. Assumes `withOrgContext` is active.
- `backend/src/metrics/ai.ts` — Registers `ai_api_request_duration_seconds` histogram and `ws_active_connections` gauge against the default prom-client registry; returns hook functions.
- `backend/src/ws/chat-handler.ts` — Orchestrates one `chat.send`. Pure of Fastify/socket specifics — takes a `send` function and deps.
- `backend/src/test/sse-parser.test.ts`
- `backend/src/test/openrouter-client.test.ts`
- `backend/src/test/chat-handler.test.ts`
- `backend/src/test/ws-chat.test.ts`

**Modified files:**
- `backend/src/ws/server.ts` — Accept new deps (`prisma`, `streamChatCompletion`, `model`, `metrics`), dispatch `chat.send`, manage in-flight map, increment/decrement `ws_active_connections`, abort in-flight streams on socket close.
- `backend/src/server.ts` — Extended Prisma client for the WS, wire real OpenRouter client, build metrics, accept an optional `overrides` argument for tests.
- `shared/src/ws-protocol.ts` — **NOT modified**. Pinned by Foundation.

---

## Task 1: SSE line parser (sse.ts)

Pure async generator with no OpenRouter/HTTP coupling. Handles: single-line `data:`, multi-line `data:` (concatenated with `\n`), blank-line frame boundaries, `[DONE]` sentinel, and chunk boundaries that split a frame across reads.

**Files:**
- Create: `backend/src/ai/sse.ts`
- Test: `backend/src/test/sse-parser.test.ts`

- [ ] **Step 1.1: Write the failing test**

```ts
// backend/src/test/sse-parser.test.ts
import { describe, expect, it } from 'vitest';
import { parseSseStream, type SseEvent } from '../ai/sse.js';

function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<SseEvent[]> {
  const out: SseEvent[] = [];
  for await (const ev of parseSseStream(stream)) out.push(ev);
  return out;
}

describe('parseSseStream', () => {
  it('yields one event per simple data frame', async () => {
    const events = await collect(streamOf('data: hello\n\n'));
    expect(events).toEqual([{ data: 'hello' }]);
  });

  it('yields multiple events separated by blank lines', async () => {
    const events = await collect(streamOf('data: a\n\ndata: b\n\ndata: c\n\n'));
    expect(events).toEqual([{ data: 'a' }, { data: 'b' }, { data: 'c' }]);
  });

  it('joins multi-line data frames with newline', async () => {
    const events = await collect(streamOf('data: line1\ndata: line2\n\n'));
    expect(events).toEqual([{ data: 'line1\nline2' }]);
  });

  it('reassembles frames split across chunk boundaries', async () => {
    const events = await collect(streamOf('data: par', 'tial\n', '\ndata: next\n\n'));
    expect(events).toEqual([{ data: 'partial' }, { data: 'next' }]);
  });

  it('emits [DONE] as a frame (caller decides terminator behavior)', async () => {
    const events = await collect(streamOf('data: hi\n\ndata: [DONE]\n\n'));
    expect(events).toEqual([{ data: 'hi' }, { data: '[DONE]' }]);
  });

  it('ignores comment lines and other field types', async () => {
    const events = await collect(streamOf(': heartbeat\n\nevent: ping\ndata: ok\n\n'));
    expect(events).toEqual([{ data: 'ok' }]);
  });

  it('emits trailing frame without final blank line on stream close', async () => {
    const events = await collect(streamOf('data: trailing'));
    expect(events).toEqual([{ data: 'trailing' }]);
  });
});
```

- [ ] **Step 1.2: Run test to verify it fails**

Run: `cd backend && pnpm test src/test/sse-parser.test.ts`
Expected: FAIL — `Cannot find module '../ai/sse.js'`.

- [ ] **Step 1.3: Implement `backend/src/ai/sse.ts`**

```ts
// backend/src/ai/sse.ts

export interface SseEvent {
  data: string;
}

/**
 * Parse an SSE byte stream into frames. Handles multi-line `data:` concatenation,
 * chunk-boundary splits, blank-line frame termination, and trailing data on close.
 * Ignores comment lines and non-`data:` fields — we don't need `event:` or `id:`.
 */
export async function* parseSseStream(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<SseEvent, void, unknown> {
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  let buffer = '';
  let dataLines: string[] = [];

  const flush = (): SseEvent | null => {
    if (dataLines.length === 0) return null;
    const data = dataLines.join('\n');
    dataLines = [];
    return { data };
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIdx: number;
      while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
        const rawLine = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

        if (line === '') {
          const ev = flush();
          if (ev) yield ev;
          continue;
        }
        if (line.startsWith(':')) continue; // comment
        if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).replace(/^ /, ''));
          continue;
        }
        // Other fields (event:, id:, retry:) ignored.
      }
    }

    // Flush any residue in the buffer (trailing line without newline) as a data line.
    if (buffer.length > 0) {
      const line = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).replace(/^ /, ''));
      }
      buffer = '';
    }

    const trailing = flush();
    if (trailing) yield trailing;
  } finally {
    reader.releaseLock();
  }
}
```

- [ ] **Step 1.4: Run tests and verify pass**

Run: `cd backend && pnpm test src/test/sse-parser.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 1.5: Commit**

```bash
git add backend/src/ai/sse.ts backend/src/test/sse-parser.test.ts
git commit -m "feat(backend): add SSE line parser for streaming responses"
```

---

## Task 2: OpenRouter streaming client (openrouter.ts)

Wraps `fetch` + the SSE parser. Translates HTTP errors into typed exceptions and OpenRouter JSON frames into typed events.

**Files:**
- Create: `backend/src/ai/openrouter.ts`
- Test: `backend/src/test/openrouter-client.test.ts`

- [ ] **Step 2.1: Write the failing tests**

```ts
// backend/src/test/openrouter-client.test.ts
import { describe, expect, it, vi } from 'vitest';
import {
  makeOpenRouterClient,
  OpenRouterHttpError,
  type StreamEvent,
} from '../ai/openrouter.js';

function fakeFetchReturning(sseBody: string, status = 200): typeof fetch {
  return vi.fn(async () => {
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(enc.encode(sseBody));
        ctrl.close();
      },
    });
    return new Response(stream, {
      status,
      headers: { 'content-type': 'text/event-stream' },
    });
  }) as unknown as typeof fetch;
}

function fakeFetchThatErrors(status: number, body: string): typeof fetch {
  return vi.fn(async () => new Response(body, { status })) as unknown as typeof fetch;
}

async function collect(iter: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const e of iter) out.push(e);
  return out;
}

const DEPS_BASE = {
  apiKey: 'sk-or-test',
  endpoint: 'https://openrouter.test/api/v1/chat/completions',
};

const PARAMS = {
  model: 'meta-llama/test:free',
  messages: [{ role: 'user' as const, content: 'hi' }],
};

describe('makeOpenRouterClient', () => {
  it('yields deltas for each content chunk and a final usage event', async () => {
    const body =
      'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"!"}}]}\n\n' +
      'data: {"choices":[{"delta":{}}],"usage":{"total_tokens":42}}\n\n' +
      'data: [DONE]\n\n';
    const client = makeOpenRouterClient({ ...DEPS_BASE, fetchImpl: fakeFetchReturning(body) });
    const events = await collect(client(PARAMS, new AbortController().signal));
    expect(events).toEqual([
      { kind: 'delta', content: 'Hel' },
      { kind: 'delta', content: 'lo' },
      { kind: 'delta', content: '!' },
      { kind: 'usage', tokens: 42 },
    ]);
  });

  it('skips frames with empty content', async () => {
    const body =
      'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n' +
      'data: [DONE]\n\n';
    const client = makeOpenRouterClient({ ...DEPS_BASE, fetchImpl: fakeFetchReturning(body) });
    const events = await collect(client(PARAMS, new AbortController().signal));
    expect(events).toEqual([{ kind: 'delta', content: 'ok' }]);
  });

  it('skips malformed JSON frames without crashing the stream', async () => {
    const body =
      'data: {not json}\n\n' +
      'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n' +
      'data: [DONE]\n\n';
    const client = makeOpenRouterClient({ ...DEPS_BASE, fetchImpl: fakeFetchReturning(body) });
    const events = await collect(client(PARAMS, new AbortController().signal));
    expect(events).toEqual([{ kind: 'delta', content: 'ok' }]);
  });

  it('throws OpenRouterHttpError on HTTP 429', async () => {
    const client = makeOpenRouterClient({
      ...DEPS_BASE,
      fetchImpl: fakeFetchThatErrors(429, '{"error":"rate limited"}'),
    });
    await expect(collect(client(PARAMS, new AbortController().signal))).rejects.toMatchObject({
      name: 'OpenRouterHttpError',
      status: 429,
    });
  });

  it('throws OpenRouterHttpError on HTTP 500', async () => {
    const client = makeOpenRouterClient({
      ...DEPS_BASE,
      fetchImpl: fakeFetchThatErrors(500, 'boom'),
    });
    const err = await collect(client(PARAMS, new AbortController().signal)).catch((e) => e);
    expect(err).toBeInstanceOf(OpenRouterHttpError);
    expect(err.status).toBe(500);
  });

  it('sends Authorization, model, stream:true, and stream_options usage flag', async () => {
    const fetchSpy = vi.fn(async () => {
      const enc = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(enc.encode('data: [DONE]\n\n'));
          c.close();
        },
      });
      return new Response(stream, { status: 200 });
    }) as unknown as typeof fetch;

    const client = makeOpenRouterClient({ ...DEPS_BASE, fetchImpl: fetchSpy });
    await collect(client(PARAMS, new AbortController().signal));

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = (fetchSpy as any).mock.calls[0];
    expect(url).toBe(DEPS_BASE.endpoint);
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-or-test');
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({
      model: 'meta-llama/test:free',
      stream: true,
      stream_options: { include_usage: true },
      messages: [{ role: 'user', content: 'hi' }],
    });
  });

  it('rejects with AbortError when the signal is aborted mid-stream', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(async (_url: any, init: any) => {
      // Simulate fetch respecting the signal: throw if already aborted, else
      // return a stream that errors when signal aborts.
      if (init.signal?.aborted) {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      }
      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          init.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            ctrl.error(err);
          });
        },
      });
      return new Response(stream, { status: 200 });
    }) as unknown as typeof fetch;

    const client = makeOpenRouterClient({ ...DEPS_BASE, fetchImpl });
    const iter = client(PARAMS, controller.signal)[Symbol.asyncIterator]();
    const pending = iter.next();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});
```

- [ ] **Step 2.2: Run tests to verify they fail**

Run: `cd backend && pnpm test src/test/openrouter-client.test.ts`
Expected: FAIL — `Cannot find module '../ai/openrouter.js'`.

- [ ] **Step 2.3: Implement `backend/src/ai/openrouter.ts`**

```ts
// backend/src/ai/openrouter.ts
import { parseSseStream } from './sse.js';

export interface StreamChatParams {
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
}

export type StreamEvent =
  | { kind: 'delta'; content: string }
  | { kind: 'usage'; tokens: number };

export class OpenRouterHttpError extends Error {
  constructor(public readonly status: number, public readonly body: string) {
    super(`OpenRouter HTTP ${status}`);
    this.name = 'OpenRouterHttpError';
  }
}

export interface OpenRouterDeps {
  apiKey: string;
  endpoint: string;
  fetchImpl?: typeof fetch;
}

export type StreamChatCompletion = (
  params: StreamChatParams,
  signal: AbortSignal,
) => AsyncIterable<StreamEvent>;

export function makeOpenRouterClient(deps: OpenRouterDeps): StreamChatCompletion {
  const fetchImpl = deps.fetchImpl ?? fetch;

  return function streamChatCompletion(params, signal) {
    return {
      [Symbol.asyncIterator]() {
        return run(params, signal);
      },
    };
  };

  async function* run(
    params: StreamChatParams,
    signal: AbortSignal,
  ): AsyncGenerator<StreamEvent, void, unknown> {
    const res = await fetchImpl(deps.endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        Authorization: `Bearer ${deps.apiKey}`,
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({
        model: params.model,
        messages: params.messages,
        stream: true,
        stream_options: { include_usage: true },
      }),
      signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new OpenRouterHttpError(res.status, body);
    }
    if (!res.body) {
      throw new OpenRouterHttpError(res.status, 'missing response body');
    }

    for await (const frame of parseSseStream(res.body)) {
      if (frame.data === '[DONE]') return;
      let parsed: any;
      try {
        parsed = JSON.parse(frame.data);
      } catch {
        continue; // skip malformed frame
      }
      const content: string | undefined = parsed?.choices?.[0]?.delta?.content;
      if (typeof content === 'string' && content.length > 0) {
        yield { kind: 'delta', content };
      }
      const tokens: number | undefined = parsed?.usage?.total_tokens;
      if (typeof tokens === 'number') {
        yield { kind: 'usage', tokens };
      }
    }
  }
}
```

- [ ] **Step 2.4: Run tests and verify pass**

Run: `cd backend && pnpm test src/test/openrouter-client.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 2.5: Commit**

```bash
git add backend/src/ai/openrouter.ts backend/src/test/openrouter-client.test.ts
git commit -m "feat(backend): add OpenRouter streaming client"
```

---

## Task 3: Conversation service helpers

Three Prisma helpers the chat handler calls. All assume `withOrgContext` is active. `loadConversationForChat` uses `findFirst` (extension injects `orgId`), includes the active prompt and ordered messages.

**Files:**
- Create: `backend/src/conversations/service.ts`

No dedicated unit tests — these are thin Prisma wrappers exercised by the chat-handler unit tests (via a mock prisma) and the integration tests (against a real DB).

- [ ] **Step 3.1: Implement `backend/src/conversations/service.ts`**

```ts
// backend/src/conversations/service.ts
import type { MsgRole } from '@prisma/client';

/**
 * Tenant-scoped Prisma handle. We type this as `any` to avoid coupling to
 * the exact extended-client type; all calls here must run inside withOrgContext
 * so the tenancy extension injects orgId on reads.
 */
export type ScopedPrisma = any;

export interface LoadedMessage {
  role: MsgRole;
  content: string;
}

export interface LoadedConversation {
  id: string;
  promptSystemPrompt: string;
  messages: LoadedMessage[];
}

/**
 * Load a conversation the active org is allowed to see, plus its prompt text
 * and message history ordered oldest → newest.
 *
 * Tenancy note: the top-level findFirst is scoped by the extension. Nested
 * include reads (prompt, messages) are NOT re-scoped, but correctness holds
 * because every child row shares the parent's orgId by schema FK.
 */
export async function loadConversationForChat(
  prisma: ScopedPrisma,
  conversationId: string,
): Promise<LoadedConversation | null> {
  const row = await prisma.conversation.findFirst({
    where: { id: conversationId },
    include: {
      prompt: true,
      messages: { orderBy: { createdAt: 'asc' } },
    },
  });
  if (!row) return null;
  return {
    id: row.id,
    promptSystemPrompt: row.prompt.systemPrompt,
    messages: row.messages.map((m: any) => ({ role: m.role, content: m.content })),
  };
}

export interface PersistUserMessageArgs {
  conversationId: string;
  orgId: string;
  content: string;
  promptSnapshot: string;
}

export async function persistUserMessage(
  prisma: ScopedPrisma,
  args: PersistUserMessageArgs,
): Promise<{ id: string }> {
  const row = await prisma.message.create({
    data: {
      conversationId: args.conversationId,
      orgId: args.orgId,
      role: 'USER',
      content: args.content,
      promptSnapshot: args.promptSnapshot,
    },
    select: { id: true },
  });
  return { id: row.id };
}

export interface PersistAssistantMessageArgs {
  id: string;
  conversationId: string;
  orgId: string;
  content: string;
  tokenCount: number | null;
  latencyMs: number;
}

export async function persistAssistantMessage(
  prisma: ScopedPrisma,
  args: PersistAssistantMessageArgs,
): Promise<void> {
  await prisma.message.create({
    data: {
      id: args.id,
      conversationId: args.conversationId,
      orgId: args.orgId,
      role: 'ASSISTANT',
      content: args.content,
      tokenCount: args.tokenCount,
      latencyMs: args.latencyMs,
    },
  });
}
```

- [ ] **Step 3.2: Verify it typechecks**

Run: `cd backend && pnpm lint`
Expected: PASS (no TS errors).

- [ ] **Step 3.3: Commit**

```bash
git add backend/src/conversations/service.ts
git commit -m "feat(backend): add conversation service helpers for chat handler"
```

---

## Task 4: AI metrics

Register one histogram and one gauge against `prom-client`'s default registry. `fastify-metrics` already exposes that registry on `/metrics`, so the new series show up automatically.

**Files:**
- Create: `backend/src/metrics/ai.ts`

- [ ] **Step 4.1: Implement `backend/src/metrics/ai.ts`**

```ts
// backend/src/metrics/ai.ts
import { Histogram, Gauge, register } from 'prom-client';

export interface AiMetrics {
  observeAiRequestDuration(seconds: number, outcome: 'success' | 'error'): void;
  wsConnectionsInc(): void;
  wsConnectionsDec(): void;
}

/**
 * Build metrics hooks against the default prom-client registry. Call this
 * inside buildApp(), AFTER fastify-metrics has registered, so its
 * clearRegisterOnInit pass does not wipe these series.
 *
 * Idempotent: if called twice (e.g. buildApp in tests), reuses the existing
 * series from the registry instead of throwing.
 */
export function buildAiMetrics(): AiMetrics {
  const histName = 'ai_api_request_duration_seconds';
  const gaugeName = 'ws_active_connections';

  const histogram =
    (register.getSingleMetric(histName) as Histogram<string> | undefined) ??
    new Histogram({
      name: histName,
      help: 'Duration of upstream AI provider requests, in seconds',
      labelNames: ['outcome'] as const,
      buckets: [0.1, 0.25, 0.5, 1, 2, 5, 10, 20],
    });

  const gauge =
    (register.getSingleMetric(gaugeName) as Gauge<string> | undefined) ??
    new Gauge({
      name: gaugeName,
      help: 'Currently open authenticated WebSocket connections',
    });

  return {
    observeAiRequestDuration(seconds, outcome) {
      histogram.labels(outcome).observe(seconds);
    },
    wsConnectionsInc() {
      gauge.inc();
    },
    wsConnectionsDec() {
      gauge.dec();
    },
  };
}
```

- [ ] **Step 4.2: Verify it typechecks**

Run: `cd backend && pnpm lint`
Expected: PASS.

- [ ] **Step 4.3: Commit**

```bash
git add backend/src/metrics/ai.ts
git commit -m "feat(backend): add ai request and ws connection metrics"
```

---

## Task 5: WS chat handler — unit tested with fake stream

The orchestrator. Pure of Fastify/socket — takes a `send` function and deps, runs one `chat.send` end-to-end inside `withOrgContext`, emits exactly one terminal message on non-abort paths.

**Files:**
- Create: `backend/src/ws/chat-handler.ts`
- Test: `backend/src/test/chat-handler.test.ts`

- [ ] **Step 5.1: Write the failing tests**

```ts
// backend/src/test/chat-handler.test.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerMsg } from '@ai-chat/shared';
import { handleChatSend, type ChatHandlerDeps } from '../ws/chat-handler.js';
import { OpenRouterHttpError, type StreamEvent } from '../ai/openrouter.js';
import type { JwtPayload } from '../auth/jwt.js';

const USER: JwtPayload = { sub: 'u1', orgId: 'org-a', email: 'a@test', name: 'A' };
const CONV_ID = 'conv-1';

function makeFakePrisma(opts: {
  conversation: any | null;
  persistUserMessageImpl?: (args: any) => Promise<{ id: string }>;
  persistAssistantMessageImpl?: (args: any) => Promise<void>;
}) {
  const calls = {
    findFirst: vi.fn(async () => opts.conversation),
    userCreate: vi.fn(async (args: any) =>
      opts.persistUserMessageImpl
        ? opts.persistUserMessageImpl(args.data)
        : { id: 'user-msg-id' },
    ),
    assistantCreate: vi.fn(async (args: any) => {
      if (opts.persistAssistantMessageImpl) await opts.persistAssistantMessageImpl(args.data);
      return args.data;
    }),
  };
  const prisma = {
    conversation: { findFirst: calls.findFirst },
    message: {
      create: vi.fn(async (args: any) => {
        if (args.data.role === 'USER') return calls.userCreate(args);
        if (args.data.role === 'ASSISTANT') return calls.assistantCreate(args);
        throw new Error('unexpected role');
      }),
    },
  } as any;
  return { prisma, calls };
}

function fakeStream(events: StreamEvent[], opts: { throwAfter?: number; error?: Error } = {}) {
  return async function* (_p: any, _s: AbortSignal) {
    for (let i = 0; i < events.length; i++) {
      if (opts.throwAfter !== undefined && i === opts.throwAfter) throw opts.error!;
      yield events[i];
    }
    if (opts.error && opts.throwAfter === undefined) throw opts.error;
  };
}

function makeDeps(over: Partial<ChatHandlerDeps>): ChatHandlerDeps {
  return {
    prisma: over.prisma ?? ({} as any),
    streamChatCompletion: over.streamChatCompletion ?? (async function* () {}),
    model: 'test-model',
    inflight: over.inflight ?? new Map(),
    metrics: over.metrics ?? {
      observeAiRequestDuration: vi.fn(),
      wsConnectionsInc: vi.fn(),
      wsConnectionsDec: vi.fn(),
    },
  };
}

describe('handleChatSend', () => {
  let sent: ServerMsg[];
  const send = (m: ServerMsg) => void sent.push(m);

  beforeEach(() => {
    sent = [];
  });

  it('streams chunks and persists assistant message on happy path', async () => {
    const { prisma, calls } = makeFakePrisma({
      conversation: {
        id: CONV_ID,
        prompt: { systemPrompt: 'You are helpful.' },
        messages: [
          { role: 'USER', content: 'earlier' },
          { role: 'ASSISTANT', content: 'reply' },
        ],
      },
    });
    const stream = fakeStream([
      { kind: 'delta', content: 'Hel' },
      { kind: 'delta', content: 'lo' },
      { kind: 'usage', tokens: 11 },
    ]);
    const deps = makeDeps({ prisma, streamChatCompletion: stream });

    await handleChatSend(send, USER, { type: 'chat.send', conversationId: CONV_ID, content: 'hi' }, deps);

    expect(sent[0]).toMatchObject({ type: 'chat.start', conversationId: CONV_ID });
    const startMsgId = (sent[0] as any).messageId;
    expect(sent[1]).toEqual({ type: 'chat.chunk', conversationId: CONV_ID, messageId: startMsgId, delta: 'Hel' });
    expect(sent[2]).toEqual({ type: 'chat.chunk', conversationId: CONV_ID, messageId: startMsgId, delta: 'lo' });
    expect(sent[3]).toMatchObject({
      type: 'chat.done',
      conversationId: CONV_ID,
      messageId: startMsgId,
      usage: { tokens: 11 },
    });
    expect((sent[3] as any).usage.latencyMs).toBeGreaterThanOrEqual(0);

    expect(calls.userCreate).toHaveBeenCalledTimes(1);
    expect(calls.assistantCreate).toHaveBeenCalledTimes(1);
    const assistantArgs = (calls.assistantCreate.mock.calls[0][0] as any).data;
    expect(assistantArgs).toMatchObject({
      id: startMsgId,
      conversationId: CONV_ID,
      orgId: 'org-a',
      role: 'ASSISTANT',
      content: 'Hello',
      tokenCount: 11,
    });
    expect(deps.metrics.observeAiRequestDuration).toHaveBeenCalledWith(expect.any(Number), 'success');
  });

  it('emits chat.error "not_found" when conversation is not visible', async () => {
    const { prisma, calls } = makeFakePrisma({ conversation: null });
    const deps = makeDeps({ prisma });

    await handleChatSend(send, USER, { type: 'chat.send', conversationId: 'missing', content: 'hi' }, deps);

    expect(sent).toEqual([{ type: 'chat.error', conversationId: 'missing', error: 'not_found' }]);
    expect(calls.userCreate).not.toHaveBeenCalled();
    expect(calls.assistantCreate).not.toHaveBeenCalled();
  });

  it('emits chat.error "busy" when an in-flight stream already exists for the conversation', async () => {
    const { prisma, calls } = makeFakePrisma({
      conversation: { id: CONV_ID, prompt: { systemPrompt: 's' }, messages: [] },
    });
    const inflight = new Map<string, AbortController>();
    inflight.set(CONV_ID, new AbortController());
    const deps = makeDeps({ prisma, inflight });

    await handleChatSend(send, USER, { type: 'chat.send', conversationId: CONV_ID, content: 'hi' }, deps);

    expect(sent).toEqual([{ type: 'chat.error', conversationId: CONV_ID, error: 'busy' }]);
    expect(calls.userCreate).not.toHaveBeenCalled();
  });

  it('maps HTTP 429 to chat.error "rate_limited" and does not persist assistant row', async () => {
    const { prisma, calls } = makeFakePrisma({
      conversation: { id: CONV_ID, prompt: { systemPrompt: 's' }, messages: [] },
    });
    const stream = fakeStream([], { throwAfter: 0, error: new OpenRouterHttpError(429, 'rl') });
    const deps = makeDeps({ prisma, streamChatCompletion: stream });

    await handleChatSend(send, USER, { type: 'chat.send', conversationId: CONV_ID, content: 'hi' }, deps);

    const terminal = sent[sent.length - 1] as any;
    expect(terminal).toEqual({ type: 'chat.error', conversationId: CONV_ID, error: 'rate_limited' });
    expect(calls.assistantCreate).not.toHaveBeenCalled();
    expect(calls.userCreate).toHaveBeenCalledTimes(1);
    expect(deps.metrics.observeAiRequestDuration).toHaveBeenCalledWith(expect.any(Number), 'error');
  });

  it('maps HTTP 500 to chat.error "upstream_unavailable"', async () => {
    const { prisma } = makeFakePrisma({
      conversation: { id: CONV_ID, prompt: { systemPrompt: 's' }, messages: [] },
    });
    const stream = fakeStream([], { throwAfter: 0, error: new OpenRouterHttpError(500, 'boom') });
    const deps = makeDeps({ prisma, streamChatCompletion: stream });
    await handleChatSend(send, USER, { type: 'chat.send', conversationId: CONV_ID, content: 'hi' }, deps);
    expect((sent[sent.length - 1] as any).error).toBe('upstream_unavailable');
  });

  it('maps HTTP 401 to chat.error "unauthorized_upstream"', async () => {
    const { prisma } = makeFakePrisma({
      conversation: { id: CONV_ID, prompt: { systemPrompt: 's' }, messages: [] },
    });
    const stream = fakeStream([], { throwAfter: 0, error: new OpenRouterHttpError(401, 'nope') });
    const deps = makeDeps({ prisma, streamChatCompletion: stream });
    await handleChatSend(send, USER, { type: 'chat.send', conversationId: CONV_ID, content: 'hi' }, deps);
    expect((sent[sent.length - 1] as any).error).toBe('unauthorized_upstream');
  });

  it('does not emit a terminal message on AbortError; clears inflight', async () => {
    const { prisma, calls } = makeFakePrisma({
      conversation: { id: CONV_ID, prompt: { systemPrompt: 's' }, messages: [] },
    });
    const abortErr = new Error('aborted');
    abortErr.name = 'AbortError';
    const stream = fakeStream([{ kind: 'delta', content: 'par' }], {
      throwAfter: 1,
      error: abortErr,
    });
    const inflight = new Map<string, AbortController>();
    const deps = makeDeps({ prisma, streamChatCompletion: stream, inflight });

    await handleChatSend(send, USER, { type: 'chat.send', conversationId: CONV_ID, content: 'hi' }, deps);

    expect(sent.find((m) => m.type === 'chat.error')).toBeUndefined();
    expect(sent.find((m) => m.type === 'chat.done')).toBeUndefined();
    expect(calls.assistantCreate).not.toHaveBeenCalled();
    expect(inflight.has(CONV_ID)).toBe(false);
  });

  it('builds the llm message array with system + history + new user turn', async () => {
    const streamSpy = vi.fn(async function* () {
      yield { kind: 'delta', content: 'ok' } as StreamEvent;
    });
    const { prisma } = makeFakePrisma({
      conversation: {
        id: CONV_ID,
        prompt: { systemPrompt: 'SYS' },
        messages: [
          { role: 'USER', content: 'q1' },
          { role: 'ASSISTANT', content: 'a1' },
        ],
      },
    });
    const deps = makeDeps({ prisma, streamChatCompletion: streamSpy as any });
    await handleChatSend(send, USER, { type: 'chat.send', conversationId: CONV_ID, content: 'q2' }, deps);
    expect(streamSpy).toHaveBeenCalledTimes(1);
    const params = (streamSpy.mock.calls[0] as any)[0];
    expect(params).toEqual({
      model: 'test-model',
      messages: [
        { role: 'system', content: 'SYS' },
        { role: 'user', content: 'q1' },
        { role: 'assistant', content: 'a1' },
        { role: 'user', content: 'q2' },
      ],
    });
  });
});
```

- [ ] **Step 5.2: Run tests to verify they fail**

Run: `cd backend && pnpm test src/test/chat-handler.test.ts`
Expected: FAIL — `Cannot find module '../ws/chat-handler.js'`.

- [ ] **Step 5.3: Implement `backend/src/ws/chat-handler.ts`**

```ts
// backend/src/ws/chat-handler.ts
import { randomUUID } from 'node:crypto';
import type { ClientMsg, ServerMsg } from '@ai-chat/shared';
import type { JwtPayload } from '../auth/jwt.js';
import { withOrgContext } from '../tenancy/context.js';
import {
  loadConversationForChat,
  persistUserMessage,
  persistAssistantMessage,
  type ScopedPrisma,
} from '../conversations/service.js';
import {
  OpenRouterHttpError,
  type StreamChatCompletion,
  type StreamChatParams,
} from '../ai/openrouter.js';

export interface AiMetricsHook {
  observeAiRequestDuration(seconds: number, outcome: 'success' | 'error'): void;
  wsConnectionsInc(): void;
  wsConnectionsDec(): void;
}

export interface ChatHandlerDeps {
  prisma: ScopedPrisma;
  streamChatCompletion: StreamChatCompletion;
  model: string;
  inflight: Map<string, AbortController>;
  metrics: AiMetricsHook;
}

type ChatSendMsg = Extract<ClientMsg, { type: 'chat.send' }>;

export async function handleChatSend(
  send: (msg: ServerMsg) => void,
  user: JwtPayload,
  msg: ChatSendMsg,
  deps: ChatHandlerDeps,
): Promise<void> {
  await withOrgContext(user.orgId, async () => {
    const conversation = await loadConversationForChat(deps.prisma, msg.conversationId);
    if (!conversation) {
      send({ type: 'chat.error', conversationId: msg.conversationId, error: 'not_found' });
      return;
    }

    if (deps.inflight.has(msg.conversationId)) {
      send({ type: 'chat.error', conversationId: msg.conversationId, error: 'busy' });
      return;
    }

    const abort = new AbortController();
    deps.inflight.set(msg.conversationId, abort);

    const assistantId = randomUUID();
    const startedAt = performance.now();
    let buffer = '';
    let totalTokens = 0;

    try {
      await persistUserMessage(deps.prisma, {
        conversationId: msg.conversationId,
        orgId: user.orgId,
        content: msg.content,
        promptSnapshot: conversation.promptSystemPrompt,
      });

      send({ type: 'chat.start', conversationId: msg.conversationId, messageId: assistantId });

      const llmParams: StreamChatParams = {
        model: deps.model,
        messages: [
          { role: 'system', content: conversation.promptSystemPrompt },
          ...conversation.messages.map((m) => ({
            role: m.role === 'USER' ? ('user' as const) : ('assistant' as const),
            content: m.content,
          })),
          { role: 'user', content: msg.content },
        ],
      };

      for await (const ev of deps.streamChatCompletion(llmParams, abort.signal)) {
        if (ev.kind === 'delta') {
          buffer += ev.content;
          send({
            type: 'chat.chunk',
            conversationId: msg.conversationId,
            messageId: assistantId,
            delta: ev.content,
          });
        } else if (ev.kind === 'usage') {
          totalTokens = ev.tokens;
        }
      }

      const latencyMs = Math.round(performance.now() - startedAt);
      await persistAssistantMessage(deps.prisma, {
        id: assistantId,
        conversationId: msg.conversationId,
        orgId: user.orgId,
        content: buffer,
        tokenCount: totalTokens || null,
        latencyMs,
      });

      send({
        type: 'chat.done',
        conversationId: msg.conversationId,
        messageId: assistantId,
        usage: { tokens: totalTokens, latencyMs },
      });
      deps.metrics.observeAiRequestDuration((performance.now() - startedAt) / 1000, 'success');
    } catch (err) {
      deps.metrics.observeAiRequestDuration((performance.now() - startedAt) / 1000, 'error');
      if (isAbortError(err)) {
        // Client gone (or explicit abort): do not send; socket may be closed.
        return;
      }
      send({
        type: 'chat.error',
        conversationId: msg.conversationId,
        error: categorize(err),
      });
    } finally {
      deps.inflight.delete(msg.conversationId);
    }
  });
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function categorize(err: unknown): string {
  if (err instanceof OpenRouterHttpError) {
    if (err.status === 429) return 'rate_limited';
    if (err.status === 401 || err.status === 403) return 'unauthorized_upstream';
    if (err.status >= 500) return 'upstream_unavailable';
    return 'upstream_unavailable';
  }
  if (err instanceof Error && /fetch|network|ECONN|ENOTFOUND/i.test(err.message)) {
    return 'upstream_unavailable';
  }
  return 'internal';
}
```

- [ ] **Step 5.4: Run tests and verify pass**

Run: `cd backend && pnpm test src/test/chat-handler.test.ts`
Expected: PASS (8 tests).

- [ ] **Step 5.5: Commit**

```bash
git add backend/src/ws/chat-handler.ts backend/src/test/chat-handler.test.ts
git commit -m "feat(backend): add ws chat-handler with streaming and error model"
```

---

## Task 6: Wire chat handler into WS server

Modify `ws/server.ts` to accept new deps, dispatch `chat.send`, manage the inflight map, and call the metrics gauge. On socket close, abort any in-flight streams owned by that socket.

**Files:**
- Modify: `backend/src/ws/server.ts`

- [ ] **Step 6.1: Replace `backend/src/ws/server.ts` with the new implementation**

```ts
// backend/src/ws/server.ts
import type { FastifyInstance } from 'fastify';
import fastifyWebsocket from '@fastify/websocket';
import type { ClientMsg, ServerMsg } from '@ai-chat/shared';
import { verifyToken, type JwtPayload } from '../auth/jwt.js';
import { handleChatSend, type ChatHandlerDeps, type AiMetricsHook } from './chat-handler.js';
import type { ScopedPrisma } from '../conversations/service.js';
import type { StreamChatCompletion } from '../ai/openrouter.js';

export interface WsDeps {
  jwtSecret: string;
  prisma: ScopedPrisma;
  streamChatCompletion: StreamChatCompletion;
  model: string;
  metrics: AiMetricsHook;
}

export async function registerWsServer(app: FastifyInstance, deps: WsDeps) {
  await app.register(fastifyWebsocket);

  // Process-scoped map of in-flight streams, keyed by conversationId. A second
  // chat.send on the same conversation is rejected as "busy" by the handler.
  const inflight = new Map<string, AbortController>();

  const chatDeps: ChatHandlerDeps = {
    prisma: deps.prisma,
    streamChatCompletion: deps.streamChatCompletion,
    model: deps.model,
    inflight,
    metrics: deps.metrics,
  };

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

    deps.metrics.wsConnectionsInc();

    // Track which conversations this socket is driving, so we can abort them
    // if the socket closes mid-stream.
    const ownedConversations = new Set<string>();

    const send = (msg: ServerMsg) => {
      if (socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify(msg));
      }
    };

    socket.on('message', async (raw: any) => {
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

      if (parsed.type === 'chat.send') {
        ownedConversations.add(parsed.conversationId);
        try {
          await handleChatSend(send, user, parsed, chatDeps);
        } catch (err) {
          app.log.error({ err }, 'chat-handler crashed');
        } finally {
          ownedConversations.delete(parsed.conversationId);
        }
        return;
      }
    });

    socket.on('close', () => {
      deps.metrics.wsConnectionsDec();
      for (const convId of ownedConversations) {
        const ctrl = inflight.get(convId);
        if (ctrl) ctrl.abort();
      }
      ownedConversations.clear();
    });

    (socket as any).user = user;
  });
}
```

- [ ] **Step 6.2: Verify it typechecks**

Run: `cd backend && pnpm lint`
Expected: PASS.

- [ ] **Step 6.3: Commit**

```bash
git add backend/src/ws/server.ts
git commit -m "feat(backend): dispatch chat.send and track ws connections in ws server"
```

---

## Task 7: Wire everything in `buildApp` with a test seam

Create the extended Prisma client and real OpenRouter client in `buildApp`. Accept optional `overrides` so integration tests can inject a fake `streamChatCompletion`. Pass raw prisma to auth (as today) and extended prisma to the WS.

**Files:**
- Modify: `backend/src/server.ts`

- [ ] **Step 7.1: Replace `backend/src/server.ts`**

```ts
// backend/src/server.ts
import Fastify from 'fastify';
import fastifyMetrics from 'fastify-metrics';
import { PrismaClient } from '@prisma/client';
import { loadConfig } from './config.js';
import { registerAuthRoutes } from './auth/routes.js';
import { registerWsServer } from './ws/server.js';
import { buildTenancyExtension } from './tenancy/extension.js';
import { makeOpenRouterClient, type StreamChatCompletion } from './ai/openrouter.js';
import { buildAiMetrics } from './metrics/ai.js';

export interface BuildAppOverrides {
  streamChatCompletion?: StreamChatCompletion;
}

export async function buildApp(overrides: BuildAppOverrides = {}) {
  const config = loadConfig();

  // Raw client is used by auth (needs cross-org User.findUnique on login).
  const rawPrisma = new PrismaClient({ log: ['warn', 'error'] });
  // Extended client enforces tenancy on tenant-scoped models. Chat handler uses this.
  const scopedPrisma = rawPrisma.$extends(buildTenancyExtension() as any);

  const app = Fastify({ logger: { level: config.logLevel } });

  await app.register(fastifyMetrics, { endpoint: '/metrics', clearRegisterOnInit: true });
  const metrics = buildAiMetrics();

  app.get('/health', async () => ({ status: 'ok' }));

  await registerAuthRoutes(app, { prisma: rawPrisma, jwtSecret: config.jwtSecret });

  const streamChatCompletion =
    overrides.streamChatCompletion ??
    makeOpenRouterClient({
      apiKey: config.openrouter.apiKey,
      endpoint: config.openrouter.endpoint,
    });

  await registerWsServer(app, {
    jwtSecret: config.jwtSecret,
    prisma: scopedPrisma,
    streamChatCompletion,
    model: config.openrouter.model,
    metrics,
  });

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

- [ ] **Step 7.2: Verify it typechecks and Foundation tests still pass**

Run: `cd backend && pnpm lint && pnpm test`
Expected: PASS. The existing `ws-auth.test.ts` will still call `buildApp()` with no overrides — that path must still work (the real OpenRouter client is built but never invoked by the ping test).

- [ ] **Step 7.3: Commit**

```bash
git add backend/src/server.ts
git commit -m "feat(backend): wire chat handler and metrics into buildApp with test seam"
```

---

## Task 8: Integration test — happy-path streaming over WS + DB

Real Fastify, real Prisma, real `ws` client, **fake** `streamChatCompletion` injected via `buildApp({ streamChatCompletion })`.

**Files:**
- Create: `backend/src/test/ws-chat.test.ts`

- [ ] **Step 8.1: Scaffold the test file with setup and the happy-path case**

```ts
// backend/src/test/ws-chat.test.ts
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../server.js';
import { hashPassword } from '../auth/password.js';
import { hasDatabase, resetDb } from './helpers.js';
import type { StreamChatCompletion, StreamEvent } from '../ai/openrouter.js';

const d = hasDatabase ? describe : describe.skip;

/**
 * Mutable container for the current fake stream script. The fake client factory
 * reads `fakeScript` at each invocation, so individual tests can override it.
 */
interface FakeScript {
  events: StreamEvent[];
  throwAfter?: number;
  error?: Error;
  /** Optional hook fired on each yielded event, e.g. to close the socket mid-stream. */
  onEvent?: (index: number) => Promise<void> | void;
  /** Delay (ms) between events, so tests can observe start/chunks before closing. */
  delayMs?: number;
}

let fakeScript: FakeScript = { events: [] };

const fakeStreamChatCompletion: StreamChatCompletion = (_p, signal) => ({
  async *[Symbol.asyncIterator]() {
    for (let i = 0; i < fakeScript.events.length; i++) {
      if (fakeScript.delayMs) {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, fakeScript.delayMs);
          signal.addEventListener('abort', () => {
            clearTimeout(t);
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }
      if (signal.aborted) {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      }
      if (fakeScript.throwAfter === i) {
        throw fakeScript.error ?? new Error('fake stream error');
      }
      yield fakeScript.events[i];
      await fakeScript.onEvent?.(i);
    }
    if (fakeScript.error && fakeScript.throwAfter === undefined) {
      throw fakeScript.error;
    }
  },
});

function wsUrl(port: number, token: string) {
  return `ws://127.0.0.1:${port}/ws?token=${token}`;
}

function collectMessages(ws: WebSocket, until: (m: any) => boolean): Promise<any[]> {
  return new Promise((resolve, reject) => {
    const out: any[] = [];
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      out.push(m);
      if (until(m)) resolve(out);
    });
    ws.on('error', reject);
  });
}

d('ws chat streaming (integration)', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: PrismaClient;
  let port = 0;
  let tokenA = '';
  let convA = '';
  let convB = '';

  beforeAll(async () => {
    process.env.JWT_SECRET = 'x'.repeat(32);
    process.env.OPENROUTER_API_KEY = 'sk-or-fake';

    raw = new PrismaClient();
    await resetDb(raw);

    const orgA = await raw.organization.create({ data: { name: 'Acme', slug: 'acme' } });
    const orgB = await raw.organization.create({ data: { name: 'Globex', slug: 'globex' } });

    const [userA] = await Promise.all([
      raw.user.create({
        data: {
          orgId: orgA.id,
          email: 'analyst@acme.test',
          passwordHash: await hashPassword('password123'),
          name: 'Ana',
        },
      }),
      raw.user.create({
        data: {
          orgId: orgB.id,
          email: 'analyst@globex.test',
          passwordHash: await hashPassword('password123'),
          name: 'Bea',
        },
      }),
    ]);

    const promptA = await raw.prompt.create({
      data: { orgId: orgA.id, name: 'Asistente', systemPrompt: 'Eres un asistente.', isDefault: true, isBuiltIn: true },
    });
    const promptB = await raw.prompt.create({
      data: { orgId: orgB.id, name: 'Asistente', systemPrompt: 'Eres un asistente.', isDefault: true, isBuiltIn: true },
    });

    const cA = await raw.conversation.create({
      data: { orgId: orgA.id, userId: userA.id, promptId: promptA.id },
    });
    convA = cA.id;
    const cB = await raw.conversation.create({
      data: {
        orgId: orgB.id,
        userId: (await raw.user.findFirstOrThrow({ where: { orgId: orgB.id } })).id,
        promptId: promptB.id,
      },
    });
    convB = cB.id;

    app = await buildApp({ streamChatCompletion: fakeStreamChatCompletion });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    if (!addr || typeof addr === 'string') throw new Error('no address');
    port = addr.port;

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'analyst@acme.test', password: 'password123' },
    });
    tokenA = login.json().token;
  });

  afterAll(async () => {
    await app.close();
    await resetDb(raw);
    await raw.$disconnect();
  });

  beforeEach(async () => {
    // Reset per-test DB state that individual tests may have added.
    await raw.message.deleteMany({});
    fakeScript = { events: [] };
  });

  it('streams chat.start → chat.chunk × N → chat.done and persists the assistant row', async () => {
    fakeScript = {
      events: [
        { kind: 'delta', content: 'Hel' },
        { kind: 'delta', content: 'lo' },
        { kind: 'delta', content: '!' },
        { kind: 'usage', tokens: 7 },
      ],
    };

    const ws = new WebSocket(wsUrl(port, tokenA));
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    const done = collectMessages(ws, (m) => m.type === 'chat.done' || m.type === 'chat.error');
    ws.send(JSON.stringify({ type: 'chat.send', conversationId: convA, content: 'hola' }));
    const msgs = await done;
    ws.close();

    const types = msgs.map((m) => m.type);
    expect(types[0]).toBe('chat.start');
    expect(types.filter((t) => t === 'chat.chunk')).toHaveLength(3);
    expect(types[types.length - 1]).toBe('chat.done');

    const startMsg = msgs.find((m) => m.type === 'chat.start');
    const doneMsg = msgs.find((m) => m.type === 'chat.done');
    expect(doneMsg.messageId).toBe(startMsg.messageId);
    expect(doneMsg.usage.tokens).toBe(7);
    expect(typeof doneMsg.usage.latencyMs).toBe('number');

    // DB assertions.
    const userMsgs = await raw.message.findMany({ where: { conversationId: convA, role: 'USER' } });
    expect(userMsgs).toHaveLength(1);
    expect(userMsgs[0].promptSnapshot).toBe('Eres un asistente.');

    const asstMsgs = await raw.message.findMany({ where: { conversationId: convA, role: 'ASSISTANT' } });
    expect(asstMsgs).toHaveLength(1);
    expect(asstMsgs[0].content).toBe('Hello!');
    expect(asstMsgs[0].tokenCount).toBe(7);
    expect(asstMsgs[0].latencyMs).toBeGreaterThanOrEqual(0);
    expect(asstMsgs[0].id).toBe(startMsg.messageId);
  });
});
```

- [ ] **Step 8.2: Run the integration test**

Run: `cd backend && DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ai_chat pnpm test src/test/ws-chat.test.ts`
Expected: PASS (1 test). Docker Postgres runs on host port 5433.

- [ ] **Step 8.3: Commit**

```bash
git add backend/src/test/ws-chat.test.ts
git commit -m "test(backend): integration test for ws chat happy path"
```

---

## Task 9: Integration test — cross-org rejection

Add a test case in the same file: the Org A user sends a `chat.send` targeting Org B's conversation id. Must receive `chat.error "not_found"` and zero messages in either conversation.

**Files:**
- Modify: `backend/src/test/ws-chat.test.ts`

- [ ] **Step 9.1: Add the cross-org test case inside the same `d('ws chat streaming (integration)')` block, after the happy path**

```ts
  it('rejects a cross-org conversation id with chat.error "not_found"', async () => {
    fakeScript = { events: [{ kind: 'delta', content: 'should not reach' }] };

    const ws = new WebSocket(wsUrl(port, tokenA));
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    const done = collectMessages(ws, (m) => m.type === 'chat.error' || m.type === 'chat.done');
    ws.send(JSON.stringify({ type: 'chat.send', conversationId: convB, content: 'snoop' }));
    const msgs = await done;
    ws.close();

    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ type: 'chat.error', conversationId: convB, error: 'not_found' });

    const orgAMsgs = await raw.message.findMany({ where: { conversationId: convA } });
    const orgBMsgs = await raw.message.findMany({ where: { conversationId: convB } });
    expect(orgAMsgs).toHaveLength(0);
    expect(orgBMsgs).toHaveLength(0);
  });
```

- [ ] **Step 9.2: Run the integration file**

Run: `cd backend && DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ai_chat pnpm test src/test/ws-chat.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 9.3: Commit**

```bash
git add backend/src/test/ws-chat.test.ts
git commit -m "test(backend): integration test for cross-org chat rejection"
```

---

## Task 10: Integration test — provider error categorization

Fake throws `OpenRouterHttpError(500)`. User message must persist; assistant message must not; client must see `chat.error "upstream_unavailable"`.

**Files:**
- Modify: `backend/src/test/ws-chat.test.ts`

- [ ] **Step 10.1: Add the provider-error test case and import OpenRouterHttpError at the top of the file**

At the top of the file, update imports:

```ts
import { OpenRouterHttpError } from '../ai/openrouter.js';
```

Add the test case inside the same describe block:

```ts
  it('maps upstream HTTP 500 to chat.error "upstream_unavailable" and persists the user message only', async () => {
    fakeScript = {
      events: [],
      throwAfter: 0,
      error: new OpenRouterHttpError(500, 'boom'),
    };

    const ws = new WebSocket(wsUrl(port, tokenA));
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    const done = collectMessages(ws, (m) => m.type === 'chat.error' || m.type === 'chat.done');
    ws.send(JSON.stringify({ type: 'chat.send', conversationId: convA, content: 'hola' }));
    const msgs = await done;
    ws.close();

    const terminal = msgs[msgs.length - 1];
    expect(terminal).toMatchObject({ type: 'chat.error', conversationId: convA, error: 'upstream_unavailable' });

    const userMsgs = await raw.message.findMany({ where: { conversationId: convA, role: 'USER' } });
    expect(userMsgs).toHaveLength(1);
    const asstMsgs = await raw.message.findMany({ where: { conversationId: convA, role: 'ASSISTANT' } });
    expect(asstMsgs).toHaveLength(0);
  });
```

- [ ] **Step 10.2: Run the integration file**

Run: `cd backend && DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ai_chat pnpm test src/test/ws-chat.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 10.3: Commit**

```bash
git add backend/src/test/ws-chat.test.ts
git commit -m "test(backend): integration test for provider error categorization"
```

---

## Task 11: Integration test — mid-stream abort and busy reject

Two scenarios in one task:
1. **Abort:** fake yields one delta with a delay, test closes the socket mid-stream, assert no assistant row is written.
2. **Busy:** fake is slow on the first send; while it's in flight, send a second `chat.send` on the same conversation; assert `chat.error "busy"`.

**Files:**
- Modify: `backend/src/test/ws-chat.test.ts`

- [ ] **Step 11.1: Add the abort test case**

```ts
  it('aborts the in-flight stream when the client closes mid-stream and does not persist assistant row', async () => {
    fakeScript = {
      events: [
        { kind: 'delta', content: 'par' },
        { kind: 'delta', content: 'tial' },
        { kind: 'delta', content: 'more' },
      ],
      delayMs: 80,
    };

    const ws = new WebSocket(wsUrl(port, tokenA));
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    const firstChunk = new Promise<void>((resolve) => {
      ws.on('message', (raw) => {
        const m = JSON.parse(raw.toString());
        if (m.type === 'chat.chunk') resolve();
      });
    });

    ws.send(JSON.stringify({ type: 'chat.send', conversationId: convA, content: 'hola' }));
    await firstChunk;
    ws.close();

    // Give the handler a beat to observe the abort and run its finally block.
    await new Promise((r) => setTimeout(r, 300));

    const asstMsgs = await raw.message.findMany({ where: { conversationId: convA, role: 'ASSISTANT' } });
    expect(asstMsgs).toHaveLength(0);
    // User message still persists (intent captured).
    const userMsgs = await raw.message.findMany({ where: { conversationId: convA, role: 'USER' } });
    expect(userMsgs).toHaveLength(1);
  });
```

- [ ] **Step 11.2: Add the busy test case**

```ts
  it('rejects a second chat.send on the same conversation with chat.error "busy"', async () => {
    fakeScript = {
      events: [
        { kind: 'delta', content: 'slow' },
        { kind: 'delta', content: 'ish' },
        { kind: 'usage', tokens: 3 },
      ],
      delayMs: 120,
    };

    const ws = new WebSocket(wsUrl(port, tokenA));
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    const allMessages: any[] = [];
    ws.on('message', (raw) => allMessages.push(JSON.parse(raw.toString())));

    ws.send(JSON.stringify({ type: 'chat.send', conversationId: convA, content: 'first' }));
    // Wait until we've seen chat.start so we know the first handler is in flight.
    await new Promise<void>((resolve) => {
      const iv = setInterval(() => {
        if (allMessages.some((m) => m.type === 'chat.start')) {
          clearInterval(iv);
          resolve();
        }
      }, 10);
    });

    ws.send(JSON.stringify({ type: 'chat.send', conversationId: convA, content: 'second' }));

    // Wait for first chat.done AND the busy error.
    await new Promise<void>((resolve) => {
      const iv = setInterval(() => {
        const hasDone = allMessages.some((m) => m.type === 'chat.done');
        const hasBusy = allMessages.some(
          (m) => m.type === 'chat.error' && m.error === 'busy',
        );
        if (hasDone && hasBusy) {
          clearInterval(iv);
          resolve();
        }
      }, 10);
    });
    ws.close();

    const busy = allMessages.find((m) => m.type === 'chat.error');
    expect(busy).toMatchObject({ type: 'chat.error', conversationId: convA, error: 'busy' });
  });
```

- [ ] **Step 11.3: Run the integration file**

Run: `cd backend && DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ai_chat pnpm test src/test/ws-chat.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 11.4: Run the full backend test suite one final time**

Run: `cd backend && DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ai_chat pnpm test`
Expected: all existing Foundation tests still pass alongside the new suites.

- [ ] **Step 11.5: Commit**

```bash
git add backend/src/test/ws-chat.test.ts
git commit -m "test(backend): integration tests for mid-stream abort and busy reject"
```

---

## Post-implementation checklist

- [ ] All unit test files pass: `sse-parser`, `openrouter-client`, `chat-handler`.
- [ ] All integration tests pass: `ws-chat` (5 cases) and existing `ws-auth`, `tenancy-isolation`, `auth-routes`, etc.
- [ ] `pnpm lint` (typecheck) clean.
- [ ] `git log --oneline feature/chat-streaming ^develop` shows small, Conventional-Commit, no Co-Authored-By trailer.
- [ ] No edits to `shared/src/ws-protocol.ts`.
- [ ] Manual sanity check (optional, not gating): spin up `docker-compose up`, open a WS with a seed user token, send `chat.send`, watch tokens stream from the real OpenRouter.
