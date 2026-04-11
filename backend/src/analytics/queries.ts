import type { PrismaClient } from '@prisma/client';
import type { AnalyticsSummaryResponse, AnalyticsVolumeResponse } from '@ai-chat/shared';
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
