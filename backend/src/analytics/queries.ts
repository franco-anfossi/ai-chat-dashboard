import type { PrismaClient } from '@prisma/client';
import type {
  AnalyticsSummaryResponse,
  AnalyticsVolumeResponse,
  AnalyticsRatingsResponse,
  AnalyticsChannelsResponse,
  AnalyticsWorstPromptsResponse,
  AnalyticsCsatByPromptResponse,
  AnalyticsResolutionRateResponse,
  Channel,
} from '@ai-chat/shared';
import { startOfUtcDay, startOfUtcIsoWeek, startOfUtcMonth } from './time.js';
import { getCurrentOrgId } from '../tenancy/context.js';

// The extended scoped client has an unwieldy generic type; structurally it's the
// same shape as PrismaClient at the call sites we use here, so we accept either.
type AnyPrisma = PrismaClient | ReturnType<PrismaClient['$extends']>;

export async function getSummary(
  prisma: AnyPrisma,
  now: Date = new Date(),
): Promise<AnalyticsSummaryResponse> {
  const today = startOfUtcDay(now);
  const week = startOfUtcIsoWeek(now);
  const month = startOfUtcMonth(now);

  const [todayCount, weekCount, monthCount, ratedCount, satCount, latencyAgg] = await Promise.all([
    (prisma as any).conversation.count({ where: { startedAt: { gte: today } } }),
    (prisma as any).conversation.count({ where: { startedAt: { gte: week } } }),
    (prisma as any).conversation.count({ where: { startedAt: { gte: month } } }),
    (prisma as any).conversation.count({ where: { rating: { not: null } } }),
    (prisma as any).conversation.count({ where: { rating: { gte: 4 } } }),
    (prisma as any).message.aggregate({
      _avg: { latencyMs: true },
      where: { role: 'ASSISTANT', latencyMs: { not: null } },
    }),
  ]);

  const satisfactionRate = ratedCount === 0 ? 0 : satCount / ratedCount;
  const avgMs = latencyAgg._avg.latencyMs ?? 0;

  return {
    totals: { today: todayCount, week: weekCount, month: monthCount },
    satisfactionRate,
    avgResponseTimeSeconds: avgMs / 1000,
  };
}

// Raw SQL bypasses the tenancy extension, so we must read orgId explicitly
// and pass it as a parameter. This is the only place in analytics where
// tenant scoping is manual — it is covered by analytics-raw-scoping.test.ts.
export async function getVolume(
  prisma: AnyPrisma,
  days: number,
  now: Date = new Date(),
): Promise<AnalyticsVolumeResponse> {
  const orgId = getCurrentOrgId();
  if (!orgId) throw new Error('Missing org context for getVolume');

  const end = startOfUtcDay(now);
  const start = new Date(end.getTime() - (days - 1) * 86400_000);

  const rows = await (prisma as any).$queryRaw<Array<{ day: Date; count: bigint }>>`
    SELECT date_trunc('day', "startedAt") AS day,
           COUNT(*)::bigint AS count
    FROM "Conversation"
    WHERE "orgId" = ${orgId}
      AND "startedAt" >= ${start}
    GROUP BY 1
    ORDER BY 1
  `;

  const byDate = new Map<string, number>();
  for (const row of rows) {
    const iso = new Date(row.day).toISOString().slice(0, 10);
    byDate.set(iso, Number(row.count));
  }

  const out: AnalyticsVolumeResponse = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(start.getTime() + i * 86400_000);
    const iso = d.toISOString().slice(0, 10);
    out.push({ date: iso, count: byDate.get(iso) ?? 0 });
  }
  return out;
}

export async function getRatings(prisma: AnyPrisma): Promise<AnalyticsRatingsResponse> {
  const groups = await (prisma as any).conversation.groupBy({
    by: ['rating'],
    where: { rating: { not: null } },
    _count: { _all: true },
  });

  const byRating = new Map<number, number>();
  let total = 0;
  for (const g of groups as Array<{ rating: number | null; _count: { _all: number } }>) {
    if (g.rating == null) continue;
    byRating.set(g.rating, g._count._all);
    total += g._count._all;
  }

  return [1, 2, 3, 4, 5].map((rating) => {
    const count = byRating.get(rating) ?? 0;
    return { rating, count, percent: total === 0 ? 0 : roundPct((count / total) * 100) };
  });
}

function roundPct(n: number): number {
  return Math.round(n * 100) / 100;
}

const CHANNELS: Channel[] = ['WEB', 'WHATSAPP', 'INSTAGRAM'];

export async function getChannels(prisma: AnyPrisma): Promise<AnalyticsChannelsResponse> {
  const groups = await (prisma as any).conversation.groupBy({
    by: ['channel'],
    _count: { _all: true },
  });

  const byChannel = new Map<Channel, number>();
  let total = 0;
  for (const g of groups as Array<{ channel: Channel; _count: { _all: number } }>) {
    byChannel.set(g.channel, g._count._all);
    total += g._count._all;
  }

  return CHANNELS.map((channel) => {
    const count = byChannel.get(channel) ?? 0;
    return { channel, count, percent: total === 0 ? 0 : roundPct((count / total) * 100) };
  });
}

const SNAPSHOT_MAX_CHARS = 120;

export async function getWorstPrompts(
  prisma: AnyPrisma,
): Promise<AnalyticsWorstPromptsResponse> {
  const orgId = getCurrentOrgId();
  if (!orgId) throw new Error('Missing org context for getWorstPrompts');

  const rows = await (prisma as any).$queryRaw<
    Array<{ promptSnapshot: string; avgRating: number; uses: bigint }>
  >`
    SELECT m."promptSnapshot" AS "promptSnapshot",
           AVG(c."rating")::float AS "avgRating",
           COUNT(DISTINCT c.id)::bigint AS uses
    FROM "Message" m
    JOIN "Conversation" c ON c.id = m."conversationId" AND c."orgId" = ${orgId}
    WHERE m."orgId" = ${orgId}
      AND m.role::text = 'USER'
      AND m."promptSnapshot" IS NOT NULL
      AND c.rating IS NOT NULL
    GROUP BY m."promptSnapshot"
    HAVING COUNT(DISTINCT c.id) >= 2
    ORDER BY AVG(c."rating") ASC, COUNT(DISTINCT c.id) DESC
    LIMIT 5
  `;

  return (rows as Array<{ promptSnapshot: string; avgRating: number; uses: bigint }>).map((r) => ({
    promptSnapshot: r.promptSnapshot.slice(0, SNAPSHOT_MAX_CHARS),
    avgRating: r.avgRating,
    uses: Number(r.uses),
  }));
}

export async function getCsatByPrompt(
  prisma: AnyPrisma,
): Promise<AnalyticsCsatByPromptResponse> {
  const orgId = getCurrentOrgId();
  if (!orgId) throw new Error('Missing org context for getCsatByPrompt');

  const rows = (await (prisma as any).$queryRaw`
    SELECT p.id AS "promptId",
           p.name AS "promptName",
           COALESCE(AVG(c.rating) FILTER (WHERE c.rating IS NOT NULL), 0)::float AS "avgRating",
           COUNT(*) FILTER (WHERE c.rating IS NOT NULL)::bigint AS "ratedConversations",
           COUNT(c.id)::bigint AS "totalConversations"
    FROM "Prompt" p
    LEFT JOIN "Conversation" c ON c."promptId" = p.id AND c."orgId" = ${orgId}
    WHERE p."orgId" = ${orgId}
    GROUP BY p.id, p.name
    ORDER BY "avgRating" DESC, "ratedConversations" DESC
  `) as Array<{
    promptId: string;
    promptName: string;
    avgRating: number;
    ratedConversations: bigint;
    totalConversations: bigint;
  }>;

  return rows.map((r) => ({
    promptId: r.promptId,
    promptName: r.promptName,
    avgRating: r.avgRating,
    ratedConversations: Number(r.ratedConversations),
    totalConversations: Number(r.totalConversations),
  }));
}

export async function getResolutionRate(
  prisma: AnyPrisma,
): Promise<AnalyticsResolutionRateResponse> {
  const [total, closed] = await Promise.all([
    (prisma as any).conversation.count({}),
    (prisma as any).conversation.count({ where: { status: 'CLOSED' } }),
  ]);
  const open = total - closed;
  const resolutionRate = total === 0 ? 0 : closed / total;
  return { total, closed, open, resolutionRate };
}
