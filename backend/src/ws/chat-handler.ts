import { randomUUID } from 'node:crypto';
import type { ClientMsg, ServerMsg } from '@ai-chat/shared';
import type { JwtPayload } from '../auth/jwt.js';
import { withOrgContext } from '../tenancy/context.js';
import {
  loadConversationForChat,
  persistUserMessage,
  persistAssistantMessage,
  type ScopedPrisma,
} from '../conversations/service.js';
import {
  OpenRouterHttpError,
  type StreamChatCompletion,
  type StreamChatParams,
} from '../ai/openrouter.js';

export interface AiMetricsHook {
  observeAiRequestDuration(seconds: number, outcome: 'success' | 'error'): void;
  wsConnectionsInc(): void;
  wsConnectionsDec(): void;
  incTokensStreamed(n?: number): void;
  incMessagePersisted(role: 'user' | 'assistant'): void;
}

export interface ChatHandlerDeps {
  prisma: ScopedPrisma;
  streamChatCompletion: StreamChatCompletion;
  model: string;
  inflight: Map<string, AbortController>;
  metrics: AiMetricsHook;
}

type ChatSendMsg = Extract<ClientMsg, { type: 'chat.send' }>;

export async function handleChatSend(
  send: (msg: ServerMsg) => void,
  user: JwtPayload,
  msg: ChatSendMsg,
  deps: ChatHandlerDeps,
): Promise<void> {
  await withOrgContext(user.orgId, async () => {
    const conversation = await loadConversationForChat(deps.prisma, msg.conversationId);
    if (!conversation) {
      send({ type: 'chat.error', conversationId: msg.conversationId, error: 'not_found' });
      return;
    }

    if (deps.inflight.has(msg.conversationId)) {
      send({ type: 'chat.error', conversationId: msg.conversationId, error: 'busy' });
      return;
    }

    const abort = new AbortController();
    deps.inflight.set(msg.conversationId, abort);

    const assistantId = randomUUID();
    const startedAt = performance.now();
    let buffer = '';
    let totalTokens = 0;

    try {
      await persistUserMessage(deps.prisma, {
        conversationId: msg.conversationId,
        orgId: user.orgId,
        content: msg.content,
        promptSnapshot: conversation.promptSystemPrompt,
      });
      deps.metrics.incMessagePersisted('user');

      send({ type: 'chat.start', conversationId: msg.conversationId, messageId: assistantId });

      const llmParams: StreamChatParams = {
        model: deps.model,
        messages: [
          { role: 'system', content: conversation.promptSystemPrompt },
          ...conversation.messages.map((m) => ({
            role: m.role === 'USER' ? ('user' as const) : ('assistant' as const),
            content: m.content,
          })),
          { role: 'user', content: msg.content },
        ],
      };

      for await (const ev of deps.streamChatCompletion(llmParams, abort.signal)) {
        if (ev.kind === 'delta') {
          buffer += ev.content;
          deps.metrics.incTokensStreamed();
          send({
            type: 'chat.chunk',
            conversationId: msg.conversationId,
            messageId: assistantId,
            delta: ev.content,
          });
        } else if (ev.kind === 'usage') {
          totalTokens = ev.tokens;
        }
      }

      const latencyMs = Math.round(performance.now() - startedAt);
      await persistAssistantMessage(deps.prisma, {
        id: assistantId,
        conversationId: msg.conversationId,
        orgId: user.orgId,
        content: buffer,
        tokenCount: totalTokens || null,
        latencyMs,
      });
      deps.metrics.incMessagePersisted('assistant');

      send({
        type: 'chat.done',
        conversationId: msg.conversationId,
        messageId: assistantId,
        usage: { tokens: totalTokens, latencyMs },
      });
      deps.metrics.observeAiRequestDuration((performance.now() - startedAt) / 1000, 'success');
    } catch (err) {
      if (isAbortError(err)) {
        // Client gone (or explicit abort): do not record as a failure and do
        // not send; socket may be closed.
        return;
      }
      deps.metrics.observeAiRequestDuration((performance.now() - startedAt) / 1000, 'error');
      send({
        type: 'chat.error',
        conversationId: msg.conversationId,
        error: categorize(err),
      });
    } finally {
      deps.inflight.delete(msg.conversationId);
    }
  });
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function categorize(err: unknown): string {
  if (err instanceof OpenRouterHttpError) {
    if (err.status === 429) return 'rate_limited';
    if (err.status === 401 || err.status === 403) return 'unauthorized_upstream';
    if (err.status >= 500) return 'upstream_unavailable';
    return 'upstream_unavailable';
  }
  if (err instanceof Error && /fetch|network|ECONN|ENOTFOUND/i.test(err.message)) {
    return 'upstream_unavailable';
  }
  return 'internal';
}
