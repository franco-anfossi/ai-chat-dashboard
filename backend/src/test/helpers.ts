import { PrismaClient } from '@prisma/client';
import { buildTenancyExtension } from '../tenancy/extension.js';

export const hasDatabase = Boolean(process.env.DATABASE_URL);

export function makeRawPrisma() {
  return new PrismaClient({ log: ['warn', 'error'] });
}

export function makeScopedPrisma() {
  return new PrismaClient({ log: ['warn', 'error'] }).$extends(buildTenancyExtension() as any);
}

export async function resetDb(raw: PrismaClient) {
  await raw.message.deleteMany({});
  await raw.conversation.deleteMany({});
  await raw.prompt.deleteMany({});
  await raw.user.deleteMany({});
  await raw.organization.deleteMany({});
}
