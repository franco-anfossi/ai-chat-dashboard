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
