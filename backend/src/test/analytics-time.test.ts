import { describe, expect, it } from 'vitest';
import { startOfUtcDay, startOfUtcIsoWeek, startOfUtcMonth } from '../analytics/time.js';

describe('analytics time boundaries', () => {
  // Wed 2026-04-08 13:45:12 UTC
  const ref = new Date(Date.UTC(2026, 3, 8, 13, 45, 12));

  it('startOfUtcDay returns 00:00Z of the same day', () => {
    expect(startOfUtcDay(ref).toISOString()).toBe('2026-04-08T00:00:00.000Z');
  });

  it('startOfUtcIsoWeek returns Monday 00:00Z of the current ISO week', () => {
    // 2026-04-08 is a Wednesday -> Monday 2026-04-06
    expect(startOfUtcIsoWeek(ref).toISOString()).toBe('2026-04-06T00:00:00.000Z');
  });

  it('startOfUtcIsoWeek on a Sunday rolls back 6 days', () => {
    // 2026-04-12 is a Sunday -> Monday 2026-04-06
    const sun = new Date(Date.UTC(2026, 3, 12, 9, 0, 0));
    expect(startOfUtcIsoWeek(sun).toISOString()).toBe('2026-04-06T00:00:00.000Z');
  });

  it('startOfUtcIsoWeek on a Monday stays put at 00:00Z', () => {
    const mon = new Date(Date.UTC(2026, 3, 6, 23, 59, 0));
    expect(startOfUtcIsoWeek(mon).toISOString()).toBe('2026-04-06T00:00:00.000Z');
  });

  it('startOfUtcMonth returns day-1 00:00Z of the same month', () => {
    expect(startOfUtcMonth(ref).toISOString()).toBe('2026-04-01T00:00:00.000Z');
  });
});
