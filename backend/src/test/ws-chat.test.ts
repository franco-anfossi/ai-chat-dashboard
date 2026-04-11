// backend/src/test/ws-chat.test.ts
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../server.js';
import { hashPassword } from '../auth/password.js';
import { hasDatabase, resetDb } from './helpers.js';
import type { StreamChatCompletion, StreamEvent } from '../ai/openrouter.js';
import { OpenRouterHttpError } from '../ai/openrouter.js';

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
      yield fakeScript.events[i]!;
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
    expect(types[0]!).toBe('chat.start');
    expect(types.filter((t) => t === 'chat.chunk')).toHaveLength(3);
    expect(types[types.length - 1]!).toBe('chat.done');

    const startMsg = msgs.find((m) => m.type === 'chat.start');
    const doneMsg = msgs.find((m) => m.type === 'chat.done');
    expect(doneMsg.messageId).toBe(startMsg.messageId);
    expect(doneMsg.usage.tokens).toBe(7);
    expect(typeof doneMsg.usage.latencyMs).toBe('number');

    // DB assertions.
    const userMsgs = await raw.message.findMany({ where: { conversationId: convA, role: 'USER' } });
    expect(userMsgs).toHaveLength(1);
    expect(userMsgs[0]!.promptSnapshot).toBe('Eres un asistente.');

    const asstMsgs = await raw.message.findMany({ where: { conversationId: convA, role: 'ASSISTANT' } });
    expect(asstMsgs).toHaveLength(1);
    expect(asstMsgs[0]!.content).toBe('Hello!');
    expect(asstMsgs[0]!.tokenCount).toBe(7);
    expect(asstMsgs[0]!.latencyMs).toBeGreaterThanOrEqual(0);
    expect(asstMsgs[0]!.id).toBe(startMsg.messageId);
  });

  it('rejects a cross-org conversation id with chat.error "not_found"', async () => {
    fakeScript = { events: [{ kind: 'delta', content: 'should not reach' }] };

    const ws = new WebSocket(wsUrl(port, tokenA));
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    const done = collectMessages(ws, (m) => m.type === 'chat.error' || m.type === 'chat.done');
    ws.send(JSON.stringify({ type: 'chat.send', conversationId: convB, content: 'snoop' }));
    const msgs = await done;
    ws.close();

    expect(msgs).toHaveLength(1);
    expect(msgs[0]!).toMatchObject({ type: 'chat.error', conversationId: convB, error: 'not_found' });

    const orgAMsgs = await raw.message.findMany({ where: { conversationId: convA } });
    const orgBMsgs = await raw.message.findMany({ where: { conversationId: convB } });
    expect(orgAMsgs).toHaveLength(0);
    expect(orgBMsgs).toHaveLength(0);
  });

  it('maps upstream HTTP 500 to chat.error "upstream_unavailable" and persists the user message only', async () => {
    fakeScript = {
      events: [],
      error: new OpenRouterHttpError(500, 'boom'),
    };

    const ws = new WebSocket(wsUrl(port, tokenA));
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    const done = collectMessages(ws, (m) => m.type === 'chat.error' || m.type === 'chat.done');
    ws.send(JSON.stringify({ type: 'chat.send', conversationId: convA, content: 'hola' }));
    const msgs = await done;
    ws.close();

    expect(msgs.map((m) => m.type)).toEqual(['chat.start', 'chat.error']);
    expect(msgs[1]!).toMatchObject({ type: 'chat.error', conversationId: convA, error: 'upstream_unavailable' });

    const userMsgs = await raw.message.findMany({ where: { conversationId: convA, role: 'USER' } });
    expect(userMsgs).toHaveLength(1);
    const asstMsgs = await raw.message.findMany({ where: { conversationId: convA, role: 'ASSISTANT' } });
    expect(asstMsgs).toHaveLength(0);
  });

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
});
