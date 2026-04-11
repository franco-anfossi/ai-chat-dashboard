# Observability Design — AI Chat Dashboard

**Date:** 2026-04-10
**Sub-project:** 6 of 7 (Custom Prometheus Metrics + Grafana Dashboard)
**Status:** Design approved, awaiting implementation plan

---

## 1. Context

Foundation (sub-project 1) stood up `fastify-metrics` at `/metrics`, a Prometheus container scraping the backend, Grafana with the Prometheus datasource provisioned, and `backend/src/metrics/ai.ts` exposing an `AiMetrics` hook with `observeAiRequestDuration`, `wsConnectionsInc`, `wsConnectionsDec`. The chat-streaming sub-project wired those into `ws/chat-handler.ts`.

This sub-project closes the observability loop: expand the custom metric set just enough to tell a clear story about service health, AI/chat behavior, and analytics/auth traffic — then ship a provisioned Grafana dashboard that visualizes it.

**Guiding principle:** bias toward a handful of metrics that tell a clear story. `fastify-metrics` already auto-emits `http_request_duration_seconds{method,route,status_code}` for every HTTP route, so request rate, latency percentiles, per-route error rate, and login success/fail come for free via label filtering. New custom metrics should only exist where HTTP-level data is insufficient.

**Scope boundary:**
- In: new custom counters for AI token throughput and message persistence, Grafana dashboard JSON, unit + integration tests for metric exposition, end-to-end verification with load generation.
- Out: alerting rules, Prometheus recording rules, log aggregation, distributed tracing, RED/USE dashboards for every service, per-tenant dashboards.

## 2. Metric Set

Eight series total. Two are already present, one is a family emitted automatically by `fastify-metrics`, two are new.

### Keep as-is

| Name | Type | Labels | Source |
|---|---|---|---|
| `ai_api_request_duration_seconds` | Histogram | `outcome` (success/error) | `buildAiMetrics()`; buckets `[0.1, 0.25, 0.5, 1, 2, 5, 10, 20]` are appropriate for LLM calls and stay. The histogram's `_count` time series doubles as the AI request rate by outcome — no separate counter is needed. |
| `ws_active_connections` | Gauge | — | `buildAiMetrics()`; incremented on WS `connection`, decremented on `close`. |

### Free from fastify-metrics

| Name | Type | Labels | Used for |
|---|---|---|---|
| `http_request_duration_seconds` | Histogram | `method`, `route`, `status_code` | Request rate, p50/p95/p99 latency, 4xx/5xx rate per route, login success vs 401 (filter `route="/api/auth/login"`), per-`/api/analytics/*` route latency. |

### New custom metrics

| Name | Type | Labels | Instrumentation point |
|---|---|---|---|
| `ai_tokens_streamed_total` | Counter | — | `ws/chat-handler.ts`: incremented once per streamed token received from OpenRouter before it's forwarded to the client. |
| `messages_persisted_total` | Counter | `role` (`user`, `assistant`) | `ws/chat-handler.ts`: incremented after a successful `prisma.message.create` for a chat turn. |

### Deliberately excluded (YAGNI)

- Separate `auth_login_attempts_total` — derivable from `http_request_duration_seconds{route="/api/auth/login", status_code}`.
- Separate `ai_api_requests_total` — derivable from `ai_api_request_duration_seconds_count`.
- Separate analytics latency histogram — `http_request_duration_seconds` with a route filter is identical in shape.
- HTTP inflight gauge, payload byte counters, custom GC metrics — `fastify-metrics`' defaults are sufficient.
- Per-tenant labels on any metric — high-cardinality risk, and the test never needs per-tenant comparison.

### Naming conventions

All names follow Prometheus conventions: `_total` suffix on counters, `_seconds` suffix on duration histograms, plain nouns for gauges. Labels are snake_case; values are lowercased strings from a fixed enum.

## 3. Instrumentation Surface

Each new counter has exactly one callsite. There is no `withMetric(name, fn)` helper and no route-registration wrapper. The reasons:

1. `fastify-metrics` already instruments every HTTP route automatically, so the analytics and auth routes need zero new code.
2. The two new counters only fire inside the chat-handler. A helper for two callsites is more ceremony than value.

### Changes to `backend/src/metrics/ai.ts`

Extend the `AiMetrics` interface with two methods:

```ts
export interface AiMetrics {
  observeAiRequestDuration(seconds: number, outcome: 'success' | 'error'): void;
  wsConnectionsInc(): void;
  wsConnectionsDec(): void;
  incTokensStreamed(n?: number): void;
  incMessagePersisted(role: 'user' | 'assistant'): void;
}
```

`buildAiMetrics()` constructs two new `Counter` instances using the same "fetch from registry if already registered, otherwise create" pattern the existing histogram and gauge use. This keeps `buildApp()` idempotent for tests.

### Changes to `backend/src/ws/chat-handler.ts`

- Inside the streaming loop, call `metrics.incTokensStreamed()` for each token received from OpenRouter before it's emitted to the client.
- After `prisma.message.create` succeeds for the user message, call `metrics.incMessagePersisted('user')`.
- After `prisma.message.create` succeeds for the assistant message on stream end, call `metrics.incMessagePersisted('assistant')`.

No other files change.

## 4. Grafana Dashboard

Single dashboard file: `observability/grafana/dashboards/ai-chat-overview.json`. The file provider under `/var/lib/grafana/dashboards` is already provisioned, so dropping the JSON in is sufficient.

**Format:** Grafana 12.x JSON (`schemaVersion` matching the running Grafana image), `uid: "ai-chat-overview"`, `title: "AI Chat — Overview"`, default time range `now-1h`, refresh `30s`, tags `["ai-chat"]`.

**Datasource:** the provisioned Prometheus datasource. Panels reference it by the UID declared in `observability/grafana/provisioning/datasources/prometheus.yml` — one place to update if it ever changes.

### Row 1 — Service Health

| Panel | Type | Query |
|---|---|---|
| HTTP request rate by route | timeseries | `sum by (route) (rate(http_request_duration_seconds_count[1m]))` |
| HTTP error rate (4xx / 5xx) | timeseries | `sum by (status_code) (rate(http_request_duration_seconds_count{status_code=~"4..\|5.."}[1m]))` |
| HTTP p95 latency overall | timeseries | `histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))` |
| Active WS connections | stat | `ws_active_connections` |

### Row 2 — AI / Chat

| Panel | Type | Query |
|---|---|---|
| AI request rate by outcome | timeseries (stacked) | `sum by (outcome) (rate(ai_api_request_duration_seconds_count[1m]))` |
| AI latency p50/p95/p99 | timeseries | three queries, one per quantile, over `ai_api_request_duration_seconds_bucket` |
| Token throughput (tokens/sec) | timeseries | `rate(ai_tokens_streamed_total[1m])` |
| Messages persisted rate by role | timeseries | `sum by (role) (rate(messages_persisted_total[1m]))` |

### Row 3 — Analytics & Auth

| Panel | Type | Query |
|---|---|---|
| Analytics p95 latency by route | timeseries | `histogram_quantile(0.95, sum by (le, route) (rate(http_request_duration_seconds_bucket{route=~"/api/analytics/.*"}[5m])))` |
| Login attempts (success / fail) | timeseries | `sum by (status_code) (rate(http_request_duration_seconds_count{route="/api/auth/login"}[1m]))` |

**Total:** 10 panels across 3 rows.

## 5. Testing

- **Unit test — `backend/src/metrics/ai.test.ts` (extend existing or new file):**
  - `buildAiMetrics()` is idempotent across two calls in the same process — no `AlreadyRegisteredError`.
  - After calling `incTokensStreamed(5)` and `incMessagePersisted('user')`, the default registry's exposition contains `ai_tokens_streamed_total 5` and `messages_persisted_total{role="user"} 1`.
- **Integration test — `backend/test/metrics.integration.test.ts`:**
  - Boot `buildApp()` with an injected mock `streamChatCompletion` that yields two tokens then ends.
  - Hit `POST /api/auth/login` once successfully, once with a wrong password.
  - Hit `GET /api/analytics/summary` with the good token.
  - Drive one chat turn end-to-end over the WS.
  - `GET /metrics` and assert the response body contains: `ai_api_request_duration_seconds_count`, `ai_tokens_streamed_total`, `messages_persisted_total`, `ws_active_connections`, `http_request_duration_seconds_bucket{route="/api/auth/login"`, `http_request_duration_seconds_bucket{route="/api/analytics/summary"`.
- **Out of scope:** Prometheus scrape behavior, Grafana rendering, the fastify-metrics library itself.

## 6. End-to-End Verification

Before claiming done:

1. `docker compose up --build` — all containers healthy.
2. Run the existing test suite to drive baseline traffic.
3. A short shell loop: ~30 curls against `/api/analytics/summary`, `/api/analytics/volume`, and a mix of good/bad `POST /api/auth/login` payloads, plus 2-3 frontend chat turns to generate AI requests, token streams, and message persistence.
4. Open `http://localhost:3000`, anonymous Viewer, navigate to "AI Chat — Overview".
5. Confirm each of the 10 panels is populated (not "No data"). Capture either a screenshot or a written description of each panel's observed state in the final report.

If a panel is empty, fix the query or the instrumentation — do not ship a dashboard with dead panels.

## 7. Out of Scope

- Prometheus alerting rules and alertmanager.
- Recording rules for pre-aggregated series.
- Log aggregation (Loki) or distributed tracing (Tempo/OTel).
- Multiple dashboards (per-tenant, per-service breakdown).
- Production observability — this is local-only per the Foundation spec's deliberate scope boundary.

## 8. Open Questions

None. All decisions locked.

## 9. Next Step

Invoke the `writing-plans` skill to convert this design into a step-by-step implementation plan.
