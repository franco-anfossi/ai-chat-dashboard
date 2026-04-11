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
