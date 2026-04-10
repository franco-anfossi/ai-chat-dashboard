import { getCurrentOrgId } from './context.js';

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
        async findUnique({ model, operation, args, query }: any) {
          return scopedQuery({ model, operation, args, query });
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
