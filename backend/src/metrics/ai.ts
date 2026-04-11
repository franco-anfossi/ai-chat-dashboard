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
      help: 'Wall-clock duration of a chat turn in seconds — measured from before user-message persist through assistant-message persist, so it includes DB round-trips on both sides of the upstream AI call, not just the upstream latency.',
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
      help: 'SSE delta events forwarded from the upstream AI provider to clients. Note: OpenRouter deltas are sub-word chunks, not tokenizer tokens — use the per-message tokenCount (persisted on assistant rows) for exact token accounting.',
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
