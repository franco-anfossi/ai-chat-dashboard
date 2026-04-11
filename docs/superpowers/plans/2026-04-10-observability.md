# Observability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expand the custom Prometheus metric set with token-throughput and message-persistence counters, then ship a provisioned Grafana dashboard visualizing service health, AI/chat, and analytics/auth traffic.

**Architecture:** `fastify-metrics` already auto-emits `http_request_duration_seconds` for every route, so analytics/auth metrics come for free via label filtering. New instrumentation is two counters in `backend/src/metrics/ai.ts` with callsites only in `backend/src/ws/chat-handler.ts`. The Grafana dashboard is a single provisioned JSON file referencing the Prometheus datasource by UID.

**Tech Stack:** TypeScript 5.7, Fastify 5, `prom-client` (via `fastify-metrics`), Vitest, Grafana 12.x provisioned dashboards.

---

## File Structure

**Modified:**
- `backend/src/metrics/ai.ts` — extend `AiMetrics` with `incTokensStreamed` + `incMessagePersisted`; construct two `Counter` instances with the existing "fetch-or-create" idempotent pattern.
- `backend/src/ws/chat-handler.ts` — extend `AiMetricsHook` interface; call `incTokensStreamed()` per streamed delta; call `incMessagePersisted('user'|'assistant')` after each successful persist.
- `observability/grafana/provisioning/datasources/prometheus.yml` — add explicit `uid: prometheus` so the dashboard can reference it stably.

**Created:**
- `backend/src/test/metrics-ai.test.ts` — unit tests for `buildAiMetrics()` idempotency and new counter exposition.
- `backend/src/test/metrics-exposition.test.ts` — integration test driving HTTP + WS traffic and asserting expected metric series appear in `/metrics`.
- `observability/grafana/dashboards/ai-chat-overview.json` — 10-panel, 3-row dashboard.

---

## Task 1: Add `uid` to Prometheus datasource provisioning

**Files:**
- Modify: `observability/grafana/provisioning/datasources/prometheus.yml`

- [ ] **Step 1: Add explicit uid so the dashboard JSON can reference it**

Replace the file contents with:

```yaml
apiVersion: 1
datasources:
  - name: Prometheus
    uid: prometheus
    type: prometheus
    access: proxy
    url: http://prometheus:9090
    isDefault: true
    editable: false
```

- [ ] **Step 2: Commit**

```bash
git add observability/grafana/provisioning/datasources/prometheus.yml
git commit -m "chore(observability): pin prometheus datasource uid"
```

---

## Task 2: Extend `AiMetrics` with token + message counters (unit-tested, TDD)

**Files:**
- Create: `backend/src/test/metrics-ai.test.ts`
- Modify: `backend/src/metrics/ai.ts`

- [ ] **Step 1: Write failing unit test**

Create `backend/src/test/metrics-ai.test.ts`:

```ts
import { beforeEach, describe, expect, it } from 'vitest';
import { register } from 'prom-client';
import { buildAiMetrics } from '../metrics/ai.js';

describe('buildAiMetrics', () => {
  beforeEach(() => {
    register.clear();
  });

  it('is idempotent when called twice in the same process', () => {
    const a = buildAiMetrics();
    const b = buildAiMetrics();
    expect(() => {
      a.incTokensStreamed(1);
      b.incTokensStreamed(1);
    }).not.toThrow();
  });

  it('exposes ai_tokens_streamed_total after increments', async () => {
    const m = buildAiMetrics();
    m.incTokensStreamed();
    m.incTokensStreamed(4);
    const text = await register.metrics();
    expect(text).toMatch(/ai_tokens_streamed_total 5/);
  });

  it('exposes messages_persisted_total with role label', async () => {
    const m = buildAiMetrics();
    m.incMessagePersisted('user');
    m.incMessagePersisted('assistant');
    m.incMessagePersisted('assistant');
    const text = await register.metrics();
    expect(text).toMatch(/messages_persisted_total\{role="user"\} 1/);
    expect(text).toMatch(/messages_persisted_total\{role="assistant"\} 2/);
  });

  it('keeps existing histogram and gauge working', () => {
    const m = buildAiMetrics();
    expect(() => {
      m.observeAiRequestDuration(0.5, 'success');
      m.wsConnectionsInc();
      m.wsConnectionsDec();
    }).not.toThrow();
  });
});
```

- [ ] **Step 2: Run to confirm failure**

```bash
cd backend && pnpm vitest run src/test/metrics-ai.test.ts
```

Expected: failures on `incTokensStreamed` / `incMessagePersisted` — they don't exist yet.

- [ ] **Step 3: Implement the extension**

Replace `backend/src/metrics/ai.ts` with:

```ts
import { Counter, Histogram, Gauge, register } from 'prom-client';

export interface AiMetrics {
  observeAiRequestDuration(seconds: number, outcome: 'success' | 'error'): void;
  wsConnectionsInc(): void;
  wsConnectionsDec(): void;
  incTokensStreamed(n?: number): void;
  incMessagePersisted(role: 'user' | 'assistant'): void;
}

/**
 * Build metrics hooks against the default prom-client registry. Call this
 * inside buildApp(), AFTER fastify-metrics has registered, so its
 * clearRegisterOnInit pass does not wipe these series.
 *
 * Idempotent: if called twice (e.g. buildApp in tests), reuses existing
 * series from the registry instead of throwing.
 */
export function buildAiMetrics(): AiMetrics {
  const histName = 'ai_api_request_duration_seconds';
  const gaugeName = 'ws_active_connections';
  const tokensName = 'ai_tokens_streamed_total';
  const messagesName = 'messages_persisted_total';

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

  const tokensCounter =
    (register.getSingleMetric(tokensName) as Counter<string> | undefined) ??
    new Counter({
      name: tokensName,
      help: 'Total tokens streamed from the upstream AI provider to clients',
    });

  const messagesCounter =
    (register.getSingleMetric(messagesName) as Counter<string> | undefined) ??
    new Counter({
      name: messagesName,
      help: 'Chat messages persisted to the database, by role',
      labelNames: ['role'] as const,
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
    incTokensStreamed(n = 1) {
      tokensCounter.inc(n);
    },
    incMessagePersisted(role) {
      messagesCounter.labels(role).inc();
    },
  };
}
```

- [ ] **Step 4: Run tests to confirm pass**

```bash
cd backend && pnpm vitest run src/test/metrics-ai.test.ts
```

Expected: all four tests pass.

- [ ] **Step 5: Commit**

```bash
git add backend/src/metrics/ai.ts backend/src/test/metrics-ai.test.ts
git commit -m "feat(metrics): add ai_tokens_streamed and messages_persisted counters"
```

---

## Task 3: Wire new counters into the chat handler

**Files:**
- Modify: `backend/src/ws/chat-handler.ts`

- [ ] **Step 1: Extend the local `AiMetricsHook` interface**

In `backend/src/ws/chat-handler.ts`, replace the existing interface block (lines 17-21):

```ts
export interface AiMetricsHook {
  observeAiRequestDuration(seconds: number, outcome: 'success' | 'error'): void;
  wsConnectionsInc(): void;
  wsConnectionsDec(): void;
  incTokensStreamed(n?: number): void;
  incMessagePersisted(role: 'user' | 'assistant'): void;
}
```

- [ ] **Step 2: Increment `messages_persisted_total` after the user message persists**

After the existing `await persistUserMessage(...)` call (currently line 60-65), add:

```ts
deps.metrics.incMessagePersisted('user');
```

- [ ] **Step 3: Increment `ai_tokens_streamed_total` for each delta**

Inside the `for await (const ev of deps.streamChatCompletion(...))` loop (currently line 81), in the `if (ev.kind === 'delta')` branch, after `buffer += ev.content;` add:

```ts
deps.metrics.incTokensStreamed();
```

- [ ] **Step 4: Increment `messages_persisted_total{role="assistant"}` after the assistant message persists**

After the existing `await persistAssistantMessage(...)` call (currently line 96-103), add:

```ts
deps.metrics.incMessagePersisted('assistant');
```

- [ ] **Step 5: Run the chat-handler's own tests to confirm no regression**

```bash
cd backend && pnpm vitest run src/test/ws-auth.test.ts
```

Expected: existing WS tests still pass (they use a mock metrics hook; add the two no-op methods if TypeScript complains — update those mocks as needed).

- [ ] **Step 6: If any test file mocks `AiMetricsHook` with an object literal missing the new methods, add them as no-ops**

Grep first:

```bash
cd backend && grep -rn "observeAiRequestDuration" src/test
```

For every matching mock literal, add `incTokensStreamed() {}, incMessagePersisted() {}` so the object satisfies the extended interface. Re-run the affected tests.

- [ ] **Step 7: Commit**

```bash
git add backend/src/ws/chat-handler.ts backend/src/test
git commit -m "feat(metrics): instrument token stream and message persistence in chat handler"
```

---

## Task 4: Integration test — `/metrics` exposes all expected series after real traffic

**Files:**
- Create: `backend/src/test/metrics-exposition.test.ts`

- [ ] **Step 1: Write the failing integration test**

Create `backend/src/test/metrics-exposition.test.ts`:

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../server.js';
import { hashPassword } from '../auth/password.js';
import { hasDatabase, resetDb } from './helpers.js';
import type { StreamChatCompletion } from '../ai/openrouter.js';

const d = hasDatabase ? describe : describe.skip;

d('metrics exposition', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: PrismaClient;
  let port = 0;
  let token = '';
  let conversationId = '';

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
      data: {
        orgId: org.id,
        name: 'Default',
        systemPrompt: 'You are helpful.',
        isDefault: true,
        isBuiltIn: true,
      },
    });

    const stream: StreamChatCompletion = async function* () {
      yield { kind: 'delta', content: 'Hi' };
      yield { kind: 'delta', content: ' there' };
      yield { kind: 'usage', tokens: 2 };
    };

    app = await buildApp({ streamChatCompletion: stream });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    if (!addr || typeof addr === 'string') throw new Error('no address');
    port = addr.port;

    // One failed login (401)
    await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'analyst@acme.test', password: 'wrong' },
    });

    // One successful login
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'analyst@acme.test', password: 'password123' },
    });
    token = login.json().token;

    // One analytics hit
    await app.inject({
      method: 'GET',
      url: '/api/analytics/summary',
      headers: { authorization: `Bearer ${token}` },
    });

    // Create a conversation then drive one chat turn via WS
    const conv = await app.inject({
      method: 'POST',
      url: '/api/conversations',
      headers: { authorization: `Bearer ${token}` },
      payload: { promptId: prompt.id },
    });
    conversationId = conv.json().id;

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'chat.send', conversationId, content: 'hello' }));
      });
      ws.on('message', (data) => {
        const msg = JSON.parse(String(data));
        if (msg.type === 'chat.done' || msg.type === 'chat.error') {
          ws.close();
          resolve();
        }
      });
      ws.on('error', reject);
      setTimeout(() => reject(new Error('ws timeout')), 5000);
    });
  });

  afterAll(async () => {
    await app?.close();
    await raw?.$disconnect();
  });

  it('exposes all expected metric series on /metrics', async () => {
    const res = await app.inject({ method: 'GET', url: '/metrics' });
    expect(res.statusCode).toBe(200);
    const body = res.body;

    // New custom counters
    expect(body).toMatch(/ai_tokens_streamed_total\s+[1-9]/);
    expect(body).toMatch(/messages_persisted_total\{role="user"\}\s+[1-9]/);
    expect(body).toMatch(/messages_persisted_total\{role="assistant"\}\s+[1-9]/);

    // Existing custom series
    expect(body).toContain('ai_api_request_duration_seconds_count');
    expect(body).toContain('ws_active_connections');

    // fastify-metrics auto-emitted HTTP histogram with labels
    expect(body).toContain('http_request_duration_seconds_bucket');
    expect(body).toMatch(/http_request_duration_seconds_bucket\{[^}]*route="\/api\/auth\/login"/);
    expect(body).toMatch(/http_request_duration_seconds_bucket\{[^}]*route="\/api\/analytics\/summary"/);
    // Both success (200) and failure (401) login samples present
    expect(body).toMatch(/http_request_duration_seconds_count\{[^}]*status_code="200"[^}]*route="\/api\/auth\/login"/);
    expect(body).toMatch(/http_request_duration_seconds_count\{[^}]*status_code="401"[^}]*route="\/api\/auth\/login"/);
  });
});
```

- [ ] **Step 2: Run to confirm it fails before instrumentation or passes after**

```bash
cd backend && pnpm vitest run src/test/metrics-exposition.test.ts
```

Expected: pass (Task 2 + 3 already landed the instrumentation). If any of the `http_request_duration_seconds_count{...route="/api/auth/login"...status_code="401"}` assertions fail because fastify-metrics orders labels differently, relax the regex — e.g., use two separate `toMatch` checks that look for `route="/api/auth/login"` and `status_code="401"` in the same line via `[^\n]*`. Keep the intent: both success and failure login samples are present.

- [ ] **Step 3: If the test is skipped (no `DATABASE_URL`), set it and retry**

```bash
cd backend && DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ai_chat pnpm vitest run src/test/metrics-exposition.test.ts
```

Docker Postgres is on host port 5433.

- [ ] **Step 4: Commit**

```bash
git add backend/src/test/metrics-exposition.test.ts
git commit -m "test(metrics): assert /metrics exposition covers all instrumented series"
```

---

## Task 5: Create the Grafana dashboard JSON

**Files:**
- Create: `observability/grafana/dashboards/ai-chat-overview.json`

- [ ] **Step 1: Write the dashboard file**

Create `observability/grafana/dashboards/ai-chat-overview.json` with the content below. It uses Grafana 12.x schema, references the Prometheus datasource by `uid: "prometheus"`, and lays out 10 panels across 3 rows.

```json
{
  "annotations": { "list": [] },
  "editable": true,
  "fiscalYearStartMonth": 0,
  "graphTooltip": 0,
  "liveNow": false,
  "panels": [
    {
      "type": "row",
      "id": 100,
      "title": "Service Health",
      "collapsed": false,
      "gridPos": { "h": 1, "w": 24, "x": 0, "y": 0 }
    },
    {
      "type": "timeseries",
      "id": 1,
      "title": "HTTP request rate by route",
      "datasource": { "type": "prometheus", "uid": "prometheus" },
      "gridPos": { "h": 8, "w": 12, "x": 0, "y": 1 },
      "fieldConfig": { "defaults": { "unit": "reqps" }, "overrides": [] },
      "options": { "legend": { "displayMode": "list", "placement": "bottom", "showLegend": true }, "tooltip": { "mode": "multi", "sort": "desc" } },
      "targets": [
        {
          "refId": "A",
          "datasource": { "type": "prometheus", "uid": "prometheus" },
          "expr": "sum by (route) (rate(http_request_duration_seconds_count[1m]))",
          "legendFormat": "{{route}}"
        }
      ]
    },
    {
      "type": "timeseries",
      "id": 2,
      "title": "HTTP error rate (4xx / 5xx)",
      "datasource": { "type": "prometheus", "uid": "prometheus" },
      "gridPos": { "h": 8, "w": 12, "x": 12, "y": 1 },
      "fieldConfig": { "defaults": { "unit": "reqps" }, "overrides": [] },
      "options": { "legend": { "displayMode": "list", "placement": "bottom", "showLegend": true }, "tooltip": { "mode": "multi", "sort": "desc" } },
      "targets": [
        {
          "refId": "A",
          "datasource": { "type": "prometheus", "uid": "prometheus" },
          "expr": "sum by (status_code) (rate(http_request_duration_seconds_count{status_code=~\"4..|5..\"}[1m]))",
          "legendFormat": "{{status_code}}"
        }
      ]
    },
    {
      "type": "timeseries",
      "id": 3,
      "title": "HTTP p95 latency",
      "datasource": { "type": "prometheus", "uid": "prometheus" },
      "gridPos": { "h": 8, "w": 12, "x": 0, "y": 9 },
      "fieldConfig": { "defaults": { "unit": "s" }, "overrides": [] },
      "options": { "legend": { "displayMode": "list", "placement": "bottom", "showLegend": true }, "tooltip": { "mode": "single" } },
      "targets": [
        {
          "refId": "A",
          "datasource": { "type": "prometheus", "uid": "prometheus" },
          "expr": "histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))",
          "legendFormat": "p95"
        }
      ]
    },
    {
      "type": "stat",
      "id": 4,
      "title": "Active WS connections",
      "datasource": { "type": "prometheus", "uid": "prometheus" },
      "gridPos": { "h": 8, "w": 12, "x": 12, "y": 9 },
      "fieldConfig": { "defaults": { "unit": "none", "color": { "mode": "thresholds" }, "thresholds": { "mode": "absolute", "steps": [{ "color": "green", "value": null }] } }, "overrides": [] },
      "options": { "colorMode": "value", "graphMode": "area", "justifyMode": "auto", "orientation": "auto", "reduceOptions": { "calcs": ["lastNotNull"], "fields": "", "values": false }, "textMode": "auto" },
      "targets": [
        {
          "refId": "A",
          "datasource": { "type": "prometheus", "uid": "prometheus" },
          "expr": "ws_active_connections",
          "legendFormat": "connections"
        }
      ]
    },
    {
      "type": "row",
      "id": 101,
      "title": "AI / Chat",
      "collapsed": false,
      "gridPos": { "h": 1, "w": 24, "x": 0, "y": 17 }
    },
    {
      "type": "timeseries",
      "id": 5,
      "title": "AI request rate by outcome",
      "datasource": { "type": "prometheus", "uid": "prometheus" },
      "gridPos": { "h": 8, "w": 12, "x": 0, "y": 18 },
      "fieldConfig": { "defaults": { "unit": "reqps", "custom": { "stacking": { "mode": "normal", "group": "A" } } }, "overrides": [] },
      "options": { "legend": { "displayMode": "list", "placement": "bottom", "showLegend": true }, "tooltip": { "mode": "multi" } },
      "targets": [
        {
          "refId": "A",
          "datasource": { "type": "prometheus", "uid": "prometheus" },
          "expr": "sum by (outcome) (rate(ai_api_request_duration_seconds_count[1m]))",
          "legendFormat": "{{outcome}}"
        }
      ]
    },
    {
      "type": "timeseries",
      "id": 6,
      "title": "AI latency p50 / p95 / p99",
      "datasource": { "type": "prometheus", "uid": "prometheus" },
      "gridPos": { "h": 8, "w": 12, "x": 12, "y": 18 },
      "fieldConfig": { "defaults": { "unit": "s" }, "overrides": [] },
      "options": { "legend": { "displayMode": "list", "placement": "bottom", "showLegend": true }, "tooltip": { "mode": "multi" } },
      "targets": [
        {
          "refId": "A",
          "datasource": { "type": "prometheus", "uid": "prometheus" },
          "expr": "histogram_quantile(0.5, sum by (le) (rate(ai_api_request_duration_seconds_bucket[5m])))",
          "legendFormat": "p50"
        },
        {
          "refId": "B",
          "datasource": { "type": "prometheus", "uid": "prometheus" },
          "expr": "histogram_quantile(0.95, sum by (le) (rate(ai_api_request_duration_seconds_bucket[5m])))",
          "legendFormat": "p95"
        },
        {
          "refId": "C",
          "datasource": { "type": "prometheus", "uid": "prometheus" },
          "expr": "histogram_quantile(0.99, sum by (le) (rate(ai_api_request_duration_seconds_bucket[5m])))",
          "legendFormat": "p99"
        }
      ]
    },
    {
      "type": "timeseries",
      "id": 7,
      "title": "Token throughput (tokens/sec)",
      "datasource": { "type": "prometheus", "uid": "prometheus" },
      "gridPos": { "h": 8, "w": 12, "x": 0, "y": 26 },
      "fieldConfig": { "defaults": { "unit": "short" }, "overrides": [] },
      "options": { "legend": { "displayMode": "list", "placement": "bottom", "showLegend": true }, "tooltip": { "mode": "single" } },
      "targets": [
        {
          "refId": "A",
          "datasource": { "type": "prometheus", "uid": "prometheus" },
          "expr": "rate(ai_tokens_streamed_total[1m])",
          "legendFormat": "tokens/s"
        }
      ]
    },
    {
      "type": "timeseries",
      "id": 8,
      "title": "Messages persisted rate by role",
      "datasource": { "type": "prometheus", "uid": "prometheus" },
      "gridPos": { "h": 8, "w": 12, "x": 12, "y": 26 },
      "fieldConfig": { "defaults": { "unit": "short" }, "overrides": [] },
      "options": { "legend": { "displayMode": "list", "placement": "bottom", "showLegend": true }, "tooltip": { "mode": "multi" } },
      "targets": [
        {
          "refId": "A",
          "datasource": { "type": "prometheus", "uid": "prometheus" },
          "expr": "sum by (role) (rate(messages_persisted_total[1m]))",
          "legendFormat": "{{role}}"
        }
      ]
    },
    {
      "type": "row",
      "id": 102,
      "title": "Analytics & Auth",
      "collapsed": false,
      "gridPos": { "h": 1, "w": 24, "x": 0, "y": 34 }
    },
    {
      "type": "timeseries",
      "id": 9,
      "title": "Analytics p95 latency by route",
      "datasource": { "type": "prometheus", "uid": "prometheus" },
      "gridPos": { "h": 8, "w": 12, "x": 0, "y": 35 },
      "fieldConfig": { "defaults": { "unit": "s" }, "overrides": [] },
      "options": { "legend": { "displayMode": "list", "placement": "bottom", "showLegend": true }, "tooltip": { "mode": "multi" } },
      "targets": [
        {
          "refId": "A",
          "datasource": { "type": "prometheus", "uid": "prometheus" },
          "expr": "histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_seconds_bucket{route=~\"/api/analytics/.*\"}[5m])))",
          "legendFormat": "{{route}}"
        }
      ]
    },
    {
      "type": "timeseries",
      "id": 10,
      "title": "Login attempts (success / fail)",
      "datasource": { "type": "prometheus", "uid": "prometheus" },
      "gridPos": { "h": 8, "w": 12, "x": 12, "y": 35 },
      "fieldConfig": { "defaults": { "unit": "reqps" }, "overrides": [] },
      "options": { "legend": { "displayMode": "list", "placement": "bottom", "showLegend": true }, "tooltip": { "mode": "multi" } },
      "targets": [
        {
          "refId": "A",
          "datasource": { "type": "prometheus", "uid": "prometheus" },
          "expr": "sum by (status_code) (rate(http_request_duration_seconds_count{route=\"/api/auth/login\"}[1m]))",
          "legendFormat": "{{status_code}}"
        }
      ]
    }
  ],
  "refresh": "30s",
  "schemaVersion": 39,
  "tags": ["ai-chat"],
  "templating": { "list": [] },
  "time": { "from": "now-1h", "to": "now" },
  "timepicker": {},
  "timezone": "browser",
  "title": "AI Chat — Overview",
  "uid": "ai-chat-overview",
  "version": 1,
  "weekStart": ""
}
```

- [ ] **Step 2: Validate it's legal JSON**

```bash
python3 -m json.tool observability/grafana/dashboards/ai-chat-overview.json > /dev/null && echo OK
```

Expected: `OK`.

- [ ] **Step 3: Commit**

```bash
git add observability/grafana/dashboards/ai-chat-overview.json
git commit -m "feat(observability): add AI Chat overview grafana dashboard"
```

---

## Task 6: End-to-end verification with load generation

**Files:** none (manual verification; notes go into the final report, not the repo).

- [ ] **Step 1: Build and start the full stack**

```bash
docker compose up --build -d
```

Wait for `docker compose ps` to show all services healthy.

- [ ] **Step 2: Run the backend test suite against the live DB**

```bash
docker compose exec backend pnpm vitest run
```

Expected: all tests green, including the new metrics tests.

- [ ] **Step 3: Generate mixed HTTP + auth load**

```bash
TOKEN=$(curl -s -X POST http://localhost:8080/api/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"analyst@acme.test","password":"password123"}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["token"])')

for i in $(seq 1 20); do
  curl -s -o /dev/null -H "authorization: Bearer $TOKEN" http://localhost:8080/api/analytics/summary
  curl -s -o /dev/null -H "authorization: Bearer $TOKEN" http://localhost:8080/api/analytics/volume
  curl -s -o /dev/null -H "authorization: Bearer $TOKEN" http://localhost:8080/api/analytics/ratings
  curl -s -o /dev/null -X POST -H 'content-type: application/json' \
    -d '{"email":"analyst@acme.test","password":"nope"}' http://localhost:8080/api/auth/login
done
```

- [ ] **Step 4: Generate AI / chat load via the frontend**

Open `http://localhost:5173`, log in as `analyst@acme.test` / `password123`, create a conversation, send 3-5 messages, wait for each stream to finish. This drives `ai_api_request_duration_seconds`, `ai_tokens_streamed_total`, `messages_persisted_total`, and `ws_active_connections`.

- [ ] **Step 5: Confirm /metrics shows the new series**

```bash
curl -s http://localhost:8080/metrics | grep -E 'ai_tokens_streamed_total|messages_persisted_total|ws_active_connections|ai_api_request_duration_seconds_count'
```

Expected: non-zero values for all four patterns.

- [ ] **Step 6: Open Grafana and verify each panel has data**

Open `http://localhost:3000`. Anonymous Viewer. Navigate to Dashboards → "AI Chat — Overview". For each of the 10 panels, confirm it shows data (not "No data"). Capture observations in a short written summary for the final report — either a screenshot or a panel-by-panel status list.

If any panel is empty: check (a) the query in Grafana's panel inspector, (b) that the underlying metric exists in `/metrics`, (c) that Prometheus is scraping (`http://localhost:9090/targets` — `backend:8080` should be UP). Fix the query or instrumentation and re-run the affected steps. Do not ship a dashboard with empty panels.

- [ ] **Step 7: Shut down the stack**

```bash
docker compose down
```

- [ ] **Step 8: Commit the plan checkbox updates (if any were made during execution)**

If the execution driver marks checkboxes in the plan file, commit them at the end. Otherwise, skip.

---

## Task 7: Final review and handoff

- [ ] **Step 1: `git log` review**

```bash
git log --oneline develop..HEAD
```

Expected: a clean sequence of small Conventional Commits covering datasource UID, metrics extension, chat-handler instrumentation, integration test, dashboard JSON.

- [ ] **Step 2: Stop before merging to develop**

Do not merge to `develop` automatically. Report completion to the user with the observations from Task 6 Step 6 and wait for explicit confirmation before any `git merge` / PR / push.
