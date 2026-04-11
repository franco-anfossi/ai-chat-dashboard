import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type {
  ConversationDetailResponse,
  Paginated,
  ConversationDTO,
} from '@ai-chat/shared';
import { makeRequireAuth } from '../auth/middleware.js';
import { withOrgContext } from '../tenancy/context.js';
import {
  listConversations,
  getConversationDetail,
  createConversation,
  rateConversation,
} from './service.js';
import type { WsHub } from '../ws/hub.js';

interface Deps {
  prisma: PrismaClient | ReturnType<PrismaClient['$extends']>;
  jwtSecret: string;
  hub: WsHub;
}

const ListQuery = z.object({
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().max(100).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  status: z.enum(['OPEN', 'CLOSED']).optional(),
  minRating: z.coerce.number().int().min(1).max(5).optional(),
  channel: z.enum(['WEB', 'WHATSAPP', 'INSTAGRAM']).optional(),
});

const CreateBody = z.object({
  promptId: z.string().min(1).optional(),
});

const RateBody = z.object({
  rating: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
});

const IdParams = z.object({ id: z.string().min(1) });

export async function registerConversationRoutes(app: FastifyInstance, deps: Deps) {
  const requireAuth = makeRequireAuth(deps.jwtSecret);
  const inOrg = <T>(req: any, fn: () => Promise<T>) => withOrgContext(req.user.orgId, fn);

  app.get('/api/conversations', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_query' });
    return inOrg(req, () => listConversations(deps.prisma, parsed.data)) as Promise<
      Paginated<ConversationDTO>
    >;
  });

  app.get('/api/conversations/:id', { preHandler: [requireAuth] }, async (req, reply) => {
    const params = IdParams.safeParse(req.params);
    if (!params.success) return reply.code(400).send({ error: 'invalid_params' });
    const result = await inOrg(req, () =>
      getConversationDetail(deps.prisma, params.data.id),
    );
    if (!result) return reply.code(404).send({ error: 'not_found' });
    return result as ConversationDetailResponse;
  });

  app.post('/api/conversations', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = CreateBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    try {
      const conv = await inOrg(req, () =>
        createConversation(deps.prisma, {
          userId: (req as any).user.sub,
          orgId: (req as any).user.orgId,
          promptId: parsed.data.promptId,
        }),
      );
      deps.hub.publish((req as any).user.orgId, {
        type: 'conversation.created',
        conversation: conv,
      });
      return reply.code(201).send(conv);
    } catch (err: any) {
      if (err?.message === 'no_default_prompt') {
        return reply.code(422).send({ error: 'no_default_prompt' });
      }
      throw err;
    }
  });

  app.post('/api/conversations/:id/rate', { preHandler: [requireAuth] }, async (req, reply) => {
    const params = IdParams.safeParse(req.params);
    if (!params.success) return reply.code(400).send({ error: 'invalid_params' });
    const parsed = RateBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    const updated = await inOrg(req, () =>
      rateConversation(deps.prisma, params.data.id, parsed.data.rating),
    );
    if (!updated) return reply.code(404).send({ error: 'not_found' });
    deps.hub.publish((req as any).user.orgId, {
      type: 'conversation.updated',
      conversation: updated,
    });
    return updated;
  });
}
