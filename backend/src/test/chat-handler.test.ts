import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerMsg } from '@ai-chat/shared';
import { handleChatSend, type ChatHandlerDeps } from '../ws/chat-handler.js';
import { OpenRouterHttpError, type StreamEvent } from '../ai/openrouter.js';
import type { JwtPayload } from '../auth/jwt.js';

const USER: JwtPayload = { sub: 'u1', orgId: 'org-a', email: 'a@test', name: 'A' };
const CONV_ID = 'conv-1';

function makeFakePrisma(opts: {
  conversation: any | null;
  persistUserMessageImpl?: (args: any) => Promise<{ id: string }>;
  persistAssistantMessageImpl?: (args: any) => Promise<void>;
}) {
  const calls = {
    findFirst: vi.fn(async () => opts.conversation),
    userCreate: vi.fn(async (args: any) =>
      opts.persistUserMessageImpl
        ? opts.persistUserMessageImpl(args.data)
        : { id: 'user-msg-id' },
    ),
    assistantCreate: vi.fn(async (args: any) => {
      if (opts.persistAssistantMessageImpl) await opts.persistAssistantMessageImpl(args.data);
      return args.data;
    }),
  };
  const prisma = {
    conversation: { findFirst: calls.findFirst },
    message: {
      create: vi.fn(async (args: any) => {
        if (args.data.role === 'USER') return calls.userCreate(args);
        if (args.data.role === 'ASSISTANT') return calls.assistantCreate(args);
        throw new Error('unexpected role');
      }),
    },
  } as any;
  return { prisma, calls };
}

function fakeStream(events: StreamEvent[], opts: { throwAfter?: number; error?: Error } = {}) {
  return async function* (_p: any, _s: AbortSignal) {
    for (let i = 0; i < events.length; i++) {
      if (opts.throwAfter !== undefined && i === opts.throwAfter) throw opts.error!;
      yield events[i]!;
    }
    if (opts.error) throw opts.error;
  };
}

function makeDeps(over: Partial<ChatHandlerDeps>): ChatHandlerDeps {
  return {
    prisma: over.prisma ?? ({} as any),
    streamChatCompletion: over.streamChatCompletion ?? (async function* () {}),
    model: 'test-model',
    inflight: over.inflight ?? new Map(),
    metrics: over.metrics ?? {
      observeAiRequestDuration: vi.fn(),
      wsConnectionsInc: vi.fn(),
      wsConnectionsDec: vi.fn(),
      incTokensStreamed: vi.fn(),
      incMessagePersisted: vi.fn(),
    },
  };
}

describe('handleChatSend', () => {
  let sent: ServerMsg[];
  const send = (m: ServerMsg) => void sent.push(m);

  beforeEach(() => {
    sent = [];
  });

  it('streams chunks and persists assistant message on happy path', async () => {
    const { prisma, calls } = makeFakePrisma({
      conversation: {
        id: CONV_ID,
        prompt: { systemPrompt: 'You are helpful.' },
        messages: [
          { role: 'USER', content: 'earlier' },
          { role: 'ASSISTANT', content: 'reply' },
        ],
      },
    });
    const stream = fakeStream([
      { kind: 'delta', content: 'Hel' },
      { kind: 'delta', content: 'lo' },
      { kind: 'usage', tokens: 11 },
    ]);
    const deps = makeDeps({ prisma, streamChatCompletion: stream });

    await handleChatSend(send, USER, { type: 'chat.send', conversationId: CONV_ID, content: 'hi' }, deps);

    expect(sent[0]).toMatchObject({ type: 'chat.start', conversationId: CONV_ID });
    const startMsgId = (sent[0] as any).messageId;
    expect(sent[1]).toEqual({ type: 'chat.chunk', conversationId: CONV_ID, messageId: startMsgId, delta: 'Hel' });
    expect(sent[2]).toEqual({ type: 'chat.chunk', conversationId: CONV_ID, messageId: startMsgId, delta: 'lo' });
    expect(sent[3]).toMatchObject({
      type: 'chat.done',
      conversationId: CONV_ID,
      messageId: startMsgId,
      usage: { tokens: 11 },
    });
    expect((sent[3] as any).usage.latencyMs).toBeGreaterThanOrEqual(0);

    expect(calls.userCreate).toHaveBeenCalledTimes(1);
    expect(calls.assistantCreate).toHaveBeenCalledTimes(1);
    const assistantArgs = (calls.assistantCreate.mock.calls[0]![0] as any).data;
    expect(assistantArgs).toMatchObject({
      id: startMsgId,
      conversationId: CONV_ID,
      orgId: 'org-a',
      role: 'ASSISTANT',
      content: 'Hello',
      tokenCount: 11,
    });
    expect(deps.metrics.observeAiRequestDuration).toHaveBeenCalledWith(expect.any(Number), 'success');
    expect(deps.metrics.incTokensStreamed).toHaveBeenCalledTimes(2);
    expect(deps.metrics.incMessagePersisted).toHaveBeenCalledTimes(2);
    expect(deps.metrics.incMessagePersisted).toHaveBeenNthCalledWith(1, 'user');
    expect(deps.metrics.incMessagePersisted).toHaveBeenNthCalledWith(2, 'assistant');
  });

  it('emits chat.error "not_found" when conversation is not visible', async () => {
    const { prisma, calls } = makeFakePrisma({ conversation: null });
    const deps = makeDeps({ prisma });

    await handleChatSend(send, USER, { type: 'chat.send', conversationId: 'missing', content: 'hi' }, deps);

    expect(sent).toEqual([{ type: 'chat.error', conversationId: 'missing', error: 'not_found' }]);
    expect(calls.userCreate).not.toHaveBeenCalled();
    expect(calls.assistantCreate).not.toHaveBeenCalled();
  });

  it('emits chat.error "busy" when an in-flight stream already exists for the conversation', async () => {
    const { prisma, calls } = makeFakePrisma({
      conversation: { id: CONV_ID, prompt: { systemPrompt: 's' }, messages: [] },
    });
    const inflight = new Map<string, AbortController>();
    inflight.set(CONV_ID, new AbortController());
    const deps = makeDeps({ prisma, inflight });

    await handleChatSend(send, USER, { type: 'chat.send', conversationId: CONV_ID, content: 'hi' }, deps);

    expect(sent).toEqual([{ type: 'chat.error', conversationId: CONV_ID, error: 'busy' }]);
    expect(calls.userCreate).not.toHaveBeenCalled();
  });

  it('maps HTTP 429 to chat.error "rate_limited" and does not persist assistant row', async () => {
    const { prisma, calls } = makeFakePrisma({
      conversation: { id: CONV_ID, prompt: { systemPrompt: 's' }, messages: [] },
    });
    const stream = fakeStream([], { throwAfter: 0, error: new OpenRouterHttpError(429, 'rl') });
    const deps = makeDeps({ prisma, streamChatCompletion: stream });

    await handleChatSend(send, USER, { type: 'chat.send', conversationId: CONV_ID, content: 'hi' }, deps);

    const terminal = sent[sent.length - 1] as any;
    expect(terminal).toEqual({ type: 'chat.error', conversationId: CONV_ID, error: 'rate_limited' });
    expect(calls.assistantCreate).not.toHaveBeenCalled();
    expect(calls.userCreate).toHaveBeenCalledTimes(1);
    expect(deps.metrics.observeAiRequestDuration).toHaveBeenCalledWith(expect.any(Number), 'error');
  });

  it('maps HTTP 500 to chat.error "upstream_unavailable"', async () => {
    const { prisma } = makeFakePrisma({
      conversation: { id: CONV_ID, prompt: { systemPrompt: 's' }, messages: [] },
    });
    const stream = fakeStream([], { throwAfter: 0, error: new OpenRouterHttpError(500, 'boom') });
    const deps = makeDeps({ prisma, streamChatCompletion: stream });
    await handleChatSend(send, USER, { type: 'chat.send', conversationId: CONV_ID, content: 'hi' }, deps);
    expect((sent[sent.length - 1] as any).error).toBe('upstream_unavailable');
  });

  it('maps HTTP 401 to chat.error "unauthorized_upstream"', async () => {
    const { prisma } = makeFakePrisma({
      conversation: { id: CONV_ID, prompt: { systemPrompt: 's' }, messages: [] },
    });
    const stream = fakeStream([], { throwAfter: 0, error: new OpenRouterHttpError(401, 'nope') });
    const deps = makeDeps({ prisma, streamChatCompletion: stream });
    await handleChatSend(send, USER, { type: 'chat.send', conversationId: CONV_ID, content: 'hi' }, deps);
    expect((sent[sent.length - 1] as any).error).toBe('unauthorized_upstream');
  });

  it('does not emit a terminal message on AbortError; clears inflight', async () => {
    const { prisma, calls } = makeFakePrisma({
      conversation: { id: CONV_ID, prompt: { systemPrompt: 's' }, messages: [] },
    });
    const abortErr = new Error('aborted');
    abortErr.name = 'AbortError';
    const stream = fakeStream([{ kind: 'delta', content: 'par' }], {
      throwAfter: 1,
      error: abortErr,
    });
    const inflight = new Map<string, AbortController>();
    const deps = makeDeps({ prisma, streamChatCompletion: stream, inflight });

    await handleChatSend(send, USER, { type: 'chat.send', conversationId: CONV_ID, content: 'hi' }, deps);

    expect(sent.find((m) => m.type === 'chat.error')).toBeUndefined();
    expect(sent.find((m) => m.type === 'chat.done')).toBeUndefined();
    expect(calls.assistantCreate).not.toHaveBeenCalled();
    expect(inflight.has(CONV_ID)).toBe(false);
  });

  it('builds the llm message array with system + history + new user turn', async () => {
    const streamSpy = vi.fn(async function* () {
      yield { kind: 'delta', content: 'ok' } as StreamEvent;
    });
    const { prisma } = makeFakePrisma({
      conversation: {
        id: CONV_ID,
        prompt: { systemPrompt: 'SYS' },
        messages: [
          { role: 'USER', content: 'q1' },
          { role: 'ASSISTANT', content: 'a1' },
        ],
      },
    });
    const deps = makeDeps({ prisma, streamChatCompletion: streamSpy as any });
    await handleChatSend(send, USER, { type: 'chat.send', conversationId: CONV_ID, content: 'q2' }, deps);
    expect(streamSpy).toHaveBeenCalledTimes(1);
    const params = (streamSpy.mock.calls[0] as any)[0];
    expect(params).toEqual({
      model: 'test-model',
      messages: [
        { role: 'system', content: 'SYS' },
        { role: 'user', content: 'q1' },
        { role: 'assistant', content: 'a1' },
        { role: 'user', content: 'q2' },
      ],
    });
  });
});
