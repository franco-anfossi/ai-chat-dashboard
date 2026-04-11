import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { makeRequireAuth } from '../auth/middleware.js';
import { withOrgContext } from '../tenancy/context.js';
import { listPrompts, createPrompt } from './service.js';

interface Deps {
  prisma: PrismaClient | ReturnType<PrismaClient['$extends']>;
  jwtSecret: string;
}

const CreateBody = z.object({
  name: z.string().trim().min(1).max(80),
  systemPrompt: z.string().min(1).max(4000),
});

export async function registerPromptRoutes(app: FastifyInstance, deps: Deps) {
  const requireAuth = makeRequireAuth(deps.jwtSecret);
  const inOrg = <T>(req: any, fn: () => Promise<T>) => withOrgContext(req.user.orgId, fn);

  app.get('/api/prompts', { preHandler: [requireAuth] }, async (req) =>
    inOrg(req, async () => ({ prompts: await listPrompts(deps.prisma) })),
  );

  app.post('/api/prompts', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = CreateBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_body' });
    const prompt = await inOrg(req, () =>
      createPrompt(deps.prisma, {
        orgId: (req as any).user.orgId,
        name: parsed.data.name,
        systemPrompt: parsed.data.systemPrompt,
      }),
    );
    return reply.code(201).send(prompt);
  });
}
