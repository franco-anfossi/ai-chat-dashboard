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
