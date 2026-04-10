import { PrismaClient } from '@prisma/client';
import { buildTenancyExtension } from './tenancy/extension.js';

const base = new PrismaClient({ log: ['warn', 'error'] });

export const prisma = base.$extends(buildTenancyExtension() as any);
export type Prisma = typeof prisma;
