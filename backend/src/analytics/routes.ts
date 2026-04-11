import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { makeRequireAuth } from '../auth/middleware.js';
import { withOrgContext } from '../tenancy/context.js';
import {
  getSummary,
  getVolume,
  getRatings,
  getChannels,
  getWorstPrompts,
  getCsatByPrompt,
  getResolutionRate,
} from './queries.js';

interface Deps {
  prisma: PrismaClient | ReturnType<PrismaClient['$extends']>;
  jwtSecret: string;
}

const VolumeQuery = z.object({
  days: z.coerce.number().int().positive().max(365).default(30),
});

export async function registerAnalyticsRoutes(app: FastifyInstance, deps: Deps) {
  const requireAuth = makeRequireAuth(deps.jwtSecret);
  const inOrg = <T>(req: any, fn: () => Promise<T>) => withOrgContext(req.user.orgId, fn);

  app.get('/api/analytics/summary', { preHandler: [requireAuth] }, async (req) =>
    inOrg(req, () => getSummary(deps.prisma)),
  );

  app.get('/api/analytics/volume', { preHandler: [requireAuth] }, async (req, reply) => {
    const parsed = VolumeQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_query' });
    return inOrg(req, () => getVolume(deps.prisma, parsed.data.days));
  });

  app.get('/api/analytics/ratings', { preHandler: [requireAuth] }, async (req) =>
    inOrg(req, () => getRatings(deps.prisma)),
  );

  app.get('/api/analytics/channels', { preHandler: [requireAuth] }, async (req) =>
    inOrg(req, () => getChannels(deps.prisma)),
  );

  app.get('/api/analytics/worst-prompts', { preHandler: [requireAuth] }, async (req) =>
    inOrg(req, () => getWorstPrompts(deps.prisma)),
  );

  app.get('/api/analytics/csat-by-prompt', { preHandler: [requireAuth] }, async (req) =>
    inOrg(req, () => getCsatByPrompt(deps.prisma)),
  );

  app.get('/api/analytics/resolution-rate', { preHandler: [requireAuth] }, async (req) =>
    inOrg(req, () => getResolutionRate(deps.prisma)),
  );
}
