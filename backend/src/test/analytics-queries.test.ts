import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildScopedPrisma } from '../db.js';
import { withOrgContext } from '../tenancy/context.js';
import { hasDatabase, resetDb } from './helpers.js';
import { getSummary, getVolume, getRatings, getChannels, getWorstPrompts, getCsatByPrompt, getResolutionRate } from '../analytics/queries.js';

const d = hasDatabase ? describe : describe.skip;

d('analytics queries', () => {
  let raw: PrismaClient;
  let scoped: ReturnType<typeof buildScopedPrisma>;
  let acmeId = '';
  let promptId = '';
  let userId = '';

  // Freeze "now" to Wed 2026-04-08 12:00 UTC for deterministic date math.
  const NOW = new Date(Date.UTC(2026, 3, 8, 12, 0, 0));

  beforeAll(async () => {
    raw = new PrismaClient();
    scoped = buildScopedPrisma(raw);
    await resetDb(raw);

    const acme = await raw.organization.create({ data: { name: 'Acme', slug: 'acme' } });
    acmeId = acme.id;

    const prompt = await raw.prompt.create({
      data: { orgId: acmeId, name: 'Pro', systemPrompt: 'hi', isDefault: true, isBuiltIn: true },
    });
    promptId = prompt.id;

    const user = await raw.user.create({
      data: { orgId: acmeId, email: 'a@acme.test', passwordHash: 'x', name: 'Alice' },
    });
    userId = user.id;

    // 5 conversations: 1 today, 2 this week, 4 this month, 5 all-time.
    // Ratings: [5, 4, 3, 1, null]. Channels: [WEB, WEB, WHATSAPP, INSTAGRAM, WEB].
    const convs = [
      { offsetMs: 2 * 3600_000, rating: 5, channel: 'WEB' as const, closed: true },          // today -2h
      { offsetMs: 2 * 86400_000, rating: 4, channel: 'WEB' as const, closed: true },         // 2 days ago
      { offsetMs: 5 * 86400_000, rating: 3, channel: 'WHATSAPP' as const, closed: true },    // 5 days ago
      { offsetMs: 10 * 86400_000, rating: 1, channel: 'INSTAGRAM' as const, closed: true },  // 10 days ago
      { offsetMs: 20 * 86400_000, rating: null, channel: 'WEB' as const, closed: false },    // 20 days ago, OPEN
    ];

    for (const c of convs) {
      const startedAt = new Date(NOW.getTime() - c.offsetMs);
      const conv = await raw.conversation.create({
        data: {
          orgId: acmeId,
          userId,
          promptId,
          channel: c.channel,
          status: c.closed ? 'CLOSED' : 'OPEN',
          rating: c.rating,
          startedAt,
          closedAt: c.closed ? new Date(startedAt.getTime() + 120_000) : null,
          durationSeconds: c.closed ? 120 : null,
        },
      });
      await raw.message.create({
        data: {
          conversationId: conv.id,
          orgId: acmeId,
          role: 'USER',
          content: 'hi',
          promptSnapshot: 'snap-pro',
          createdAt: startedAt,
        },
      });
      if (c.closed) {
        await raw.message.create({
          data: {
            conversationId: conv.id,
            orgId: acmeId,
            role: 'ASSISTANT',
            content: 'hello',
            latencyMs: 1000,
            tokenCount: 10,
            createdAt: new Date(startedAt.getTime() + 60_000),
          },
        });
      }
    }
  });

  afterAll(async () => {
    await scoped.$disconnect();
    await resetDb(raw);
    await raw.$disconnect();
  });

  describe('getSummary', () => {
    it('returns totals, satisfactionRate, and avgResponseTimeSeconds', async () => {
      const result = await withOrgContext(acmeId, () => getSummary(scoped, NOW));

      // today: 1 (the today -2h conv)
      // week: 2 (today + 2 days ago, both after Mon 2026-04-06)
      // month: 3 (today, 2d, 5d — within April 2026; 10d ago = 2026-03-29 is March)
      expect(result.totals).toEqual({ today: 1, week: 2, month: 3 });

      // satisfaction: ratings 4 and 5 of (5,4,3,1) = 2/4 = 0.5
      expect(result.satisfactionRate).toBeCloseTo(0.5, 5);

      // avg latency: all 4 assistant messages are 1000ms = 1.0 seconds
      expect(result.avgResponseTimeSeconds).toBeCloseTo(1.0, 5);
    });

    it('returns zeros when org has no conversations', async () => {
      const empty = await raw.organization.create({ data: { name: 'Empty', slug: 'empty' } });
      const result = await withOrgContext(empty.id, () => getSummary(scoped, NOW));
      expect(result.totals).toEqual({ today: 0, week: 0, month: 0 });
      expect(result.satisfactionRate).toBe(0);
      expect(result.avgResponseTimeSeconds).toBe(0);
      await raw.organization.delete({ where: { id: empty.id } });
    });
  });

  describe('getVolume', () => {
    it('returns 30 days ending today with zero-fill', async () => {
      const result = await withOrgContext(acmeId, () => getVolume(scoped, 30, NOW));
      expect(result).toHaveLength(30);
      for (const row of result) {
        expect(row.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(typeof row.count).toBe('number');
      }
      // Last entry is today
      expect(result[result.length - 1]!.date).toBe('2026-04-08');
      // Fixture has 1 conv "today" (2026-04-08) and 1 "2 days ago" (2026-04-06)
      expect(result.find((r) => r.date === '2026-04-08')!.count).toBe(1);
      expect(result.find((r) => r.date === '2026-04-06')!.count).toBe(1);
      // A day with no conversations
      expect(result.find((r) => r.date === '2026-04-07')!.count).toBe(0);
      // Sanity: 5d ago (2026-04-03) has 1
      expect(result.find((r) => r.date === '2026-04-03')!.count).toBe(1);
    });

    it('honors a custom days window', async () => {
      const result = await withOrgContext(acmeId, () => getVolume(scoped, 7, NOW));
      expect(result).toHaveLength(7);
    });
  });

  describe('getRatings', () => {
    it('returns five rows 1..5 with counts and percents summing to 100', async () => {
      const result = await withOrgContext(acmeId, () => getRatings(scoped));
      expect(result).toHaveLength(5);
      expect(result.map((r) => r.rating)).toEqual([1, 2, 3, 4, 5]);
      // Fixture: ratings [5, 4, 3, 1] (null excluded)
      const counts = Object.fromEntries(result.map((r) => [r.rating, r.count]));
      expect(counts).toEqual({ 1: 1, 2: 0, 3: 1, 4: 1, 5: 1 });
      const sum = result.reduce((s, r) => s + r.percent, 0);
      expect(sum).toBeCloseTo(100, 5);
    });
  });

  describe('getChannels', () => {
    it('returns three rows with counts and percents summing to 100', async () => {
      const result = await withOrgContext(acmeId, () => getChannels(scoped));
      expect(result).toHaveLength(3);
      const counts = Object.fromEntries(result.map((r) => [r.channel, r.count]));
      // Fixture: WEB×3, WHATSAPP×1, INSTAGRAM×1
      expect(counts).toEqual({ WEB: 3, WHATSAPP: 1, INSTAGRAM: 1 });
      const sum = result.reduce((s, r) => s + r.percent, 0);
      expect(sum).toBeCloseTo(100, 5);
    });
  });

  describe('getWorstPrompts', () => {
    const extraConvIds: string[] = [];

    beforeAll(async () => {
      // Add 3 closed conversations sharing promptSnapshot "snap-bad" with low ratings.
      const snaps: Array<{ rating: number }> = [
        { rating: 1 },
        { rating: 2 },
        { rating: 2 },
      ];
      for (const s of snaps) {
        const startedAt = new Date(NOW.getTime() - 3 * 86400_000);
        const conv = await raw.conversation.create({
          data: {
            orgId: acmeId,
            userId,
            promptId,
            channel: 'WEB',
            status: 'CLOSED',
            rating: s.rating,
            startedAt,
            closedAt: new Date(startedAt.getTime() + 60_000),
            durationSeconds: 60,
          },
        });
        await raw.message.create({
          data: {
            conversationId: conv.id,
            orgId: acmeId,
            role: 'USER',
            content: 'bad',
            promptSnapshot: 'snap-bad',
            createdAt: startedAt,
          },
        });
        extraConvIds.push(conv.id);
      }
    });

    afterAll(async () => {
      await raw.message.deleteMany({ where: { conversationId: { in: extraConvIds } } });
      await raw.conversation.deleteMany({ where: { id: { in: extraConvIds } } });
    });

    it('returns worst prompts sorted ascending by avgRating, filtering by uses >= 2', async () => {
      const result = await withOrgContext(acmeId, () => getWorstPrompts(scoped));
      // "snap-bad" has 3 uses with ratings (1, 2, 2) -> avg 1.67
      // "snap-pro" has 4 rated convs (ratings 5, 4, 3, 1) -> avg 3.25
      expect(result.length).toBeGreaterThanOrEqual(2);
      expect(result[0]!.promptSnapshot).toBe('snap-bad');
      expect(result[0]!.avgRating).toBeCloseTo(5 / 3, 2);
      expect(result[0]!.uses).toBe(3);
    });

    it('truncates promptSnapshot to 120 chars', async () => {
      const longSnap = 'L'.repeat(300);
      const longConvs = await Promise.all([
        raw.conversation.create({
          data: {
            orgId: acmeId, userId, promptId, channel: 'WEB', status: 'CLOSED', rating: 1,
            startedAt: new Date(NOW.getTime() - 4 * 86400_000),
            closedAt: new Date(NOW.getTime() - 4 * 86400_000 + 1),
            durationSeconds: 1,
          },
        }),
        raw.conversation.create({
          data: {
            orgId: acmeId, userId, promptId, channel: 'WEB', status: 'CLOSED', rating: 1,
            startedAt: new Date(NOW.getTime() - 4 * 86400_000),
            closedAt: new Date(NOW.getTime() - 4 * 86400_000 + 1),
            durationSeconds: 1,
          },
        }),
      ]);
      for (const c of longConvs) {
        await raw.message.create({
          data: {
            conversationId: c.id, orgId: acmeId, role: 'USER', content: 'x',
            promptSnapshot: longSnap,
            createdAt: new Date(NOW.getTime() - 4 * 86400_000),
          },
        });
      }
      try {
        const result = await withOrgContext(acmeId, () => getWorstPrompts(scoped));
        const longRow = result.find((r) => r.promptSnapshot.startsWith('LLL'));
        expect(longRow).toBeDefined();
        expect(longRow!.promptSnapshot.length).toBe(120);
      } finally {
        await raw.message.deleteMany({ where: { conversationId: { in: longConvs.map((c) => c.id) } } });
        await raw.conversation.deleteMany({ where: { id: { in: longConvs.map((c) => c.id) } } });
      }
    });
  });

  describe('getCsatByPrompt', () => {
    it('returns one row per prompt with avgRating computed across rated conversations', async () => {
      const result = await withOrgContext(acmeId, () => getCsatByPrompt(scoped));
      expect(result.length).toBeGreaterThanOrEqual(1);
      const pro = result.find((r) => r.promptId === promptId);
      expect(pro).toBeDefined();
      expect(pro!.promptName).toBe('Pro');
      expect(pro!.totalConversations).toBeGreaterThanOrEqual(5);
      expect(pro!.ratedConversations).toBeGreaterThanOrEqual(4);
      expect(pro!.avgRating).toBeGreaterThan(0);
    });

    it('includes zero-use prompts with avgRating 0', async () => {
      const extra = await raw.prompt.create({
        data: { orgId: acmeId, name: 'Unused', systemPrompt: 'x', isBuiltIn: false },
      });
      try {
        const result = await withOrgContext(acmeId, () => getCsatByPrompt(scoped));
        const row = result.find((r) => r.promptId === extra.id);
        expect(row).toBeDefined();
        expect(row!.totalConversations).toBe(0);
        expect(row!.ratedConversations).toBe(0);
        expect(row!.avgRating).toBe(0);
      } finally {
        await raw.prompt.delete({ where: { id: extra.id } });
      }
    });
  });

  describe('getResolutionRate', () => {
    it('returns total, closed, open, resolutionRate for the fixture', async () => {
      const result = await withOrgContext(acmeId, () => getResolutionRate(scoped));
      expect(result.total).toBeGreaterThanOrEqual(5);
      expect(result.closed + result.open).toBe(result.total);
      expect(result.resolutionRate).toBeCloseTo(result.closed / result.total, 5);
    });

    it('returns zero rate on an empty org', async () => {
      const empty = await raw.organization.create({ data: { name: 'E2', slug: 'e2' } });
      try {
        const result = await withOrgContext(empty.id, () => getResolutionRate(scoped));
        expect(result).toEqual({ total: 0, closed: 0, open: 0, resolutionRate: 0 });
      } finally {
        await raw.organization.delete({ where: { id: empty.id } });
      }
    });
  });
});
