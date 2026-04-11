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
