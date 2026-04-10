import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { LoginResponse, MeResponse } from '@ai-chat/shared';
import type { PrismaClient } from '@prisma/client';
import { signToken } from './jwt.js';
import { hashPassword, verifyPassword } from './password.js';
import { makeRequireAuth } from './middleware.js';
import { withOrgContext } from '../tenancy/context.js';

const DUMMY_HASH_PROMISE = hashPassword('dummy-unreachable-password-for-timing-safety');

const LoginBody = z.object({
  email: z.email(),
  password: z.string().min(1),
});

interface Deps {
  prisma: PrismaClient; // raw — auth needs to query Users across orgs during login
  jwtSecret: string;
}

export async function registerAuthRoutes(app: FastifyInstance, deps: Deps) {
  const requireAuth = makeRequireAuth(deps.jwtSecret);

  app.post('/api/auth/login', async (req, reply) => {
    const parsed = LoginBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_body' });
    }
    const { email, password } = parsed.data;

    const user = await deps.prisma.user.findUnique({
      where: { email },
      include: { org: true },
    });

    const hashToCheck = user?.passwordHash ?? (await DUMMY_HASH_PROMISE);
    const ok = await verifyPassword(password, hashToCheck);

    if (!user || !ok) {
      return reply.code(401).send({ error: 'invalid_credentials' });
    }

    const token = await signToken(
      { sub: user.id, orgId: user.orgId, email: user.email, name: user.name },
      deps.jwtSecret,
    );

    const body: LoginResponse = {
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        avatarUrl: user.avatarUrl ?? null,
        orgId: user.orgId,
        orgName: user.org.name,
      },
    };
    return body;
  });

  app.get('/api/auth/me', { preHandler: [requireAuth] }, async (req, reply) => {
    const u = req.user!;
    const user = await withOrgContext(u.orgId, () =>
      deps.prisma.user.findFirst({ where: { id: u.sub }, include: { org: true } }),
    );
    if (!user) return reply.code(404).send({ error: 'user_not_found' });
    const body: MeResponse = {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        avatarUrl: user.avatarUrl ?? null,
        orgId: user.orgId,
        orgName: user.org.name,
      },
    };
    return body;
  });

  // Stateless JWT — logout is client-side token discard; no server-side revocation.
  app.post('/api/auth/logout', { preHandler: [requireAuth] }, async (_req, reply) => {
    return reply.code(204).send();
  });
}
