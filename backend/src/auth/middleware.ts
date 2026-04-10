import type { FastifyReply, FastifyRequest } from 'fastify';
import { verifyToken, type JwtPayload } from './jwt.js';

declare module 'fastify' {
  interface FastifyRequest {
    user?: JwtPayload;
  }
}

export function makeRequireAuth(secret: string) {
  return async function requireAuth(req: FastifyRequest, reply: FastifyReply) {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      return reply.code(401).send({ error: 'missing_token' });
    }
    const token = header.slice('Bearer '.length);
    try {
      const payload = await verifyToken(token, secret);
      req.user = payload;
    } catch {
      return reply.code(401).send({ error: 'invalid_token' });
    }
  };
}
