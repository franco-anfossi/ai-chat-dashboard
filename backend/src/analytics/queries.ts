import type { PrismaClient } from '@prisma/client';
import type { AnalyticsSummaryResponse } from '@ai-chat/shared';
import { startOfUtcDay, startOfUtcIsoWeek, startOfUtcMonth } from './time.js';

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
