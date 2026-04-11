import { PrismaClient } from '@prisma/client';
import { buildTenancyExtension } from './tenancy/extension.js';

export function buildRawPrisma(): PrismaClient {
  return new PrismaClient({ log: ['warn', 'error'] });
}

export function buildScopedPrisma(raw: PrismaClient) {
  return raw.$extends(buildTenancyExtension() as any);
}

export type ScopedPrisma = ReturnType<typeof buildScopedPrisma>;
