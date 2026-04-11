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
