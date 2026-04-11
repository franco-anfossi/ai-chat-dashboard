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
