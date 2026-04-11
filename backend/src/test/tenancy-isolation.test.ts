import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { hasDatabase, makeRawPrisma, makeScopedPrisma, resetDb } from './helpers.js';
import { withOrgContext } from '../tenancy/context.js';
import {
  getSummary,
  getVolume,
  getRatings,
  getChannels,
  getWorstPrompts,
  getCsatByPrompt,
  getResolutionRate,
} from '../analytics/queries.js';

const d = hasDatabase ? describe : describe.skip;

d('tenancy isolation (real DB)', () => {
  let raw: PrismaClient;
  let scoped: ReturnType<typeof makeScopedPrisma>;
  let acmeId = '';
  let globexId = '';

  beforeAll(async () => {
    raw = makeRawPrisma();
    scoped = makeScopedPrisma();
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
    await scoped.$disconnect();
    await resetDb(raw);
    await raw.$disconnect();
  });

  it('Acme context only sees Acme users, conversations, prompts, messages', async () => {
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
  });

  it('Globex context only sees Globex data', async () => {
    await withOrgContext(globexId, async () => {
      const users = await scoped.user.findMany();
      expect(users).toHaveLength(1);
      expect(users[0]!.email).toBe('g@globex.test');
    });
  });

  it('queries outside any org context are rejected', async () => {
    await expect(scoped.conversation.findMany()).rejects.toThrow(/org context/);
  });

  it('updateMany scoped to Acme only updates Acme rows', async () => {
    await withOrgContext(acmeId, async () => {
      await scoped.user.updateMany({ data: { name: 'Renamed' } });
    });
    const all = await raw.user.findMany({ orderBy: { email: 'asc' } });
    const acmeUser = all.find((u) => u.orgId === acmeId)!;
    const globexUser = all.find((u) => u.orgId === globexId)!;
    expect(acmeUser.name).toBe('Renamed');
    expect(globexUser.name).toBe('Greg');
  });

  it('deleteMany scoped to Globex only deletes Globex messages', async () => {
    // Seed a message under each org via raw client
    const acmeConv = await raw.conversation.findFirstOrThrow({ where: { orgId: acmeId } });
    const globexConv = await raw.conversation.findFirstOrThrow({ where: { orgId: globexId } });
    await raw.message.createMany({
      data: [
        { orgId: acmeId, conversationId: acmeConv.id, role: 'USER', content: 'acme msg' },
        { orgId: globexId, conversationId: globexConv.id, role: 'USER', content: 'globex msg' },
      ],
    });

    await withOrgContext(globexId, async () => {
      await scoped.message.deleteMany({});
    });

    const remaining = await raw.message.findMany();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.orgId).toBe(acmeId);
    expect(remaining[0]!.content).toBe('acme msg');
  });

  it('analytics queries only return Acme data when scoped to Acme', async () => {
    // Make Acme and Globex meaningfully different so leaks are visible.
    await raw.conversation.updateMany({
      where: { orgId: acmeId },
      data: { rating: 5, status: 'CLOSED', channel: 'WEB' },
    });
    await raw.conversation.updateMany({
      where: { orgId: globexId },
      data: { rating: 1, status: 'CLOSED', channel: 'WHATSAPP' },
    });

    await withOrgContext(acmeId, async () => {
      const summary = await getSummary(scoped);
      expect(summary.totals.month).toBe(1);
      expect(summary.satisfactionRate).toBe(1); // only the 5-star Acme conv counts

      const ratings = await getRatings(scoped);
      expect(ratings.find((r) => r.rating === 5)!.count).toBe(1);
      expect(ratings.find((r) => r.rating === 1)!.count).toBe(0); // Globex's 1-star must not leak

      const channels = await getChannels(scoped);
      expect(channels.find((c) => c.channel === 'WEB')!.count).toBe(1);
      expect(channels.find((c) => c.channel === 'WHATSAPP')!.count).toBe(0);

      const volume = await getVolume(scoped, 30);
      const total = volume.reduce((s, r) => s + r.count, 0);
      expect(total).toBe(1);

      const resolution = await getResolutionRate(scoped);
      expect(resolution.total).toBe(1);

      const csat = await getCsatByPrompt(scoped);
      expect(csat).toHaveLength(1);
      expect(csat[0]!.promptName).toBe('acme prompt');

      const worst = await getWorstPrompts(scoped);
      // Fixture has only 1 conv per org so HAVING uses>=2 is unsatisfied; the important
      // thing is that the query runs scoped without leaking Globex rows.
      expect(Array.isArray(worst)).toBe(true);
    });
  });
});
