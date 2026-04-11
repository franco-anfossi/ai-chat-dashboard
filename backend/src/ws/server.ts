// backend/src/ws/server.ts
import type { FastifyInstance } from 'fastify';
import fastifyWebsocket from '@fastify/websocket';
import type { ClientMsg, ServerMsg } from '@ai-chat/shared';
import { verifyToken, type JwtPayload } from '../auth/jwt.js';
import { handleChatSend, type ChatHandlerDeps, type AiMetricsHook } from './chat-handler.js';
import type { ScopedPrisma } from '../conversations/service.js';
import type { StreamChatCompletion } from '../ai/openrouter.js';
import { createWsHub, type WsHub } from './hub.js';

export interface WsDeps {
  jwtSecret: string;
  prisma: ScopedPrisma;
  streamChatCompletion: StreamChatCompletion;
  model: string;
  metrics: AiMetricsHook;
  hub: WsHub;
}

export async function registerWsServer(app: FastifyInstance, deps: WsDeps) {
  await app.register(fastifyWebsocket);

  // Process-scoped map of in-flight streams, keyed by conversationId. A second
  // chat.send on the same conversation is rejected as "busy" by the handler.
  const inflight = new Map<string, AbortController>();

  const chatDeps: ChatHandlerDeps = {
    prisma: deps.prisma,
    streamChatCompletion: deps.streamChatCompletion,
    model: deps.model,
    inflight,
    metrics: deps.metrics,
  };

  app.get('/ws', { websocket: true }, async (socket, req) => {
    const token = (req.query as any)?.token as string | undefined;
    let user: JwtPayload;
    try {
      if (!token) throw new Error('missing_token');
      user = await verifyToken(token, deps.jwtSecret);
    } catch {
      socket.close(1008, 'unauthorized');
      return;
    }

    deps.metrics.wsConnectionsInc();

    const unsubscribe = deps.hub.subscribe(user.orgId, (msg) => send(msg));

    // Track which conversations this socket is driving, so we can abort them
    // if the socket closes mid-stream.
    const ownedConversations = new Set<string>();

    const send = (msg: ServerMsg) => {
      if (socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify(msg));
      }
    };

    socket.on('message', async (raw: any) => {
      let parsed: ClientMsg;
      try {
        parsed = JSON.parse(raw.toString()) as ClientMsg;
      } catch {
        return;
      }

      if (parsed.type === 'ping') {
        send({ type: 'pong' });
        return;
      }

      if (parsed.type === 'chat.send') {
        // Only the first chat.send for a conversation owns its lifetime on
        // this socket. A concurrent second send will be rejected as "busy"
        // by the handler, and must not clear ownership when it unwinds —
        // otherwise a later socket close would fail to abort the original
        // in-flight stream.
        const ownsConversation = !ownedConversations.has(parsed.conversationId);
        if (ownsConversation) ownedConversations.add(parsed.conversationId);
        try {
          await handleChatSend(send, user, parsed, chatDeps);
        } catch (err) {
          app.log.error({ err }, 'chat-handler crashed');
        } finally {
          if (ownsConversation) ownedConversations.delete(parsed.conversationId);
        }
        return;
      }
    });

    socket.on('close', () => {
      unsubscribe();
      deps.metrics.wsConnectionsDec();
      for (const convId of ownedConversations) {
        const ctrl = inflight.get(convId);
        if (ctrl) ctrl.abort();
      }
      ownedConversations.clear();
    });

    (socket as any).user = user;
  });
}
