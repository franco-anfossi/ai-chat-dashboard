import { describe, expect, it } from 'vitest';
import { getVolume, getWorstPrompts, getCsatByPrompt } from '../analytics/queries.js';

// Dummy Prisma stub — we never reach the $queryRaw call because the guard throws first.
const stub = {
  $queryRaw: () => { throw new Error('should not be called'); },
} as any;

describe('analytics raw-SQL scoping guard', () => {
  it('getVolume throws without org context', async () => {
    await expect(getVolume(stub, 30, new Date())).rejects.toThrow(/org context/);
  });

  it('getWorstPrompts throws without org context', async () => {
    await expect(getWorstPrompts(stub)).rejects.toThrow(/org context/);
  });

  it('getCsatByPrompt throws without org context', async () => {
    await expect(getCsatByPrompt(stub)).rejects.toThrow(/org context/);
  });
});
