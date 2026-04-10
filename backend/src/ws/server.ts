import type { FastifyInstance } from 'fastify';
import fastifyWebsocket from '@fastify/websocket';
import type { ClientMsg, ServerMsg } from '@ai-chat/shared';
import { verifyToken, type JwtPayload } from '../auth/jwt.js';

interface WsDeps {
  jwtSecret: string;
}

export async function registerWsServer(app: FastifyInstance, deps: WsDeps) {
  await app.register(fastifyWebsocket);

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

    const send = (msg: ServerMsg) => socket.send(JSON.stringify(msg));

    socket.on('message', (raw: any) => {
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
      // chat.send is handled in sub-project 2 — no-op for Foundation
    });

    (socket as any).user = user;
  });
}
