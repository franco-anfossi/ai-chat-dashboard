import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { hasDatabase, makeRawPrisma, makeScopedPrisma, resetDb } from './helpers.js';
import { withOrgContext } from '../tenancy/context.js';

const d = hasDatabase ? describe : describe.skip;

d('tenancy isolation (real DB)', () => {
  let raw: PrismaClient;
  let acmeId = '';
  let globexId = '';

  beforeAll(async () => {
    raw = makeRawPrisma();
    await resetDb(raw);

    const acme = await raw.organization.create({ data: { name: 'Acme', slug: 'acme' } });
    const globex = await raw.organization.create({ data: { name: 'Globex', slug: 'globex' } });
    acmeId = acme.id;
    globexId = globex.id;

    await raw.user.createMany({
      data: [
        { orgId: acmeId, email: 'a@acme.test', passwordHash: 'x', name: 'Alice' },
        { orgId: globexId, email: 'g@globex.test', passwordHash: 'x', name: 'Greg' },
      ],
    });

    const acmePrompt = await raw.prompt.create({
      data: { orgId: acmeId, name: 'acme prompt', systemPrompt: 'hi', isDefault: true, isBuiltIn: true },
    });
    const globexPrompt = await raw.prompt.create({
      data: { orgId: globexId, name: 'globex prompt', systemPrompt: 'hi', isDefault: true, isBuiltIn: true },
    });

    const acmeUser = await raw.user.findFirstOrThrow({ where: { orgId: acmeId } });
    const globexUser = await raw.user.findFirstOrThrow({ where: { orgId: globexId } });

    await raw.conversation.create({
      data: { orgId: acmeId, userId: acmeUser.id, promptId: acmePrompt.id, channel: 'WEB' },
    });
    await raw.conversation.create({
      data: { orgId: globexId, userId: globexUser.id, promptId: globexPrompt.id, channel: 'WEB' },
    });
  });

  afterAll(async () => {
    await resetDb(raw);
    await raw.$disconnect();
  });

  it('Acme context only sees Acme users, conversations, prompts, messages', async () => {
    const scoped = makeScopedPrisma();
    await withOrgContext(acmeId, async () => {
      const users = await scoped.user.findMany();
      const convos = await scoped.conversation.findMany();
      const prompts = await scoped.prompt.findMany();
      const messages = await scoped.message.findMany();

      expect(users).toHaveLength(1);
      expect(users[0]!.email).toBe('a@acme.test');
      expect(convos).toHaveLength(1);
      expect(prompts).toHaveLength(1);
      expect(messages).toHaveLength(0);

      for (const u of users) expect(u.orgId).toBe(acmeId);
      for (const c of convos) expect(c.orgId).toBe(acmeId);
    });
    await scoped.$disconnect();
  });

  it('Globex context only sees Globex data', async () => {
    const scoped = makeScopedPrisma();
    await withOrgContext(globexId, async () => {
      const users = await scoped.user.findMany();
      expect(users).toHaveLength(1);
      expect(users[0]!.email).toBe('g@globex.test');
    });
    await scoped.$disconnect();
  });

  it('queries outside any org context are rejected', async () => {
    const scoped = makeScopedPrisma();
    await expect(scoped.conversation.findMany()).rejects.toThrow(/org context/);
    await scoped.$disconnect();
  });
});
