import { getCurrentOrgId } from './context.js';

// Prisma client extensions only fire at the top-level operation — nested include/select
// reads on tenant-scoped relations are NOT re-scoped here. Correctness relies on every
// tenant-scoped row sharing the parent's orgId (enforced by schema FKs and write paths).
const TENANT_MODELS = new Set([
  'User',
  'Prompt',
  'Conversation',
  'Message',
]);

export function buildTenancyExtension() {
  return {
    query: {
      $allModels: {
        async findMany({ model, operation, args, query }: any) {
          return scopedQuery({ model, operation, args, query });
        },
        async findFirst({ model, operation, args, query }: any) {
          return scopedQuery({ model, operation, args, query });
        },
        async findFirstOrThrow({ model, operation, args, query }: any) {
          return scopedQuery({ model, operation, args, query });
        },
        async findUnique({ model, operation, args, query }: any) {
          if (TENANT_MODELS.has(model)) {
            throw new Error(
              `Use findFirst instead of findUnique for tenant-scoped model ${model} (tenancy extension cannot inject orgId into unique where clauses)`,
            );
          }
          return query(args);
        },
        async findUniqueOrThrow({ model, operation, args, query }: any) {
          if (TENANT_MODELS.has(model)) {
            throw new Error(
              `Use findFirstOrThrow instead of findUniqueOrThrow for tenant-scoped model ${model} (tenancy extension cannot inject orgId into unique where clauses)`,
            );
          }
          return query(args);
        },
        async count({ model, operation, args, query }: any) {
          return scopedQuery({ model, operation, args, query });
        },
        async aggregate({ model, operation, args, query }: any) {
          return scopedQuery({ model, operation, args, query });
        },
        async groupBy({ model, operation, args, query }: any) {
          return scopedQuery({ model, operation, args, query });
        },
        async updateMany({ model, operation, args, query }: any) {
          return scopedQuery({ model, operation, args, query });
        },
        async deleteMany({ model, operation, args, query }: any) {
          return scopedQuery({ model, operation, args, query });
        },
      },
    },
  };
}

async function scopedQuery({ model, operation, args, query }: any) {
  if (!TENANT_MODELS.has(model)) return query(args);
  const orgId = getCurrentOrgId();
  if (!orgId) {
    throw new Error(`Missing org context for ${model}.${operation}`);
  }
  const nextArgs = { ...args, where: { ...(args?.where ?? {}), orgId } };
  return query(nextArgs);
}
