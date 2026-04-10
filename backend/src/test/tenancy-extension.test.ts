import { describe, expect, it } from 'vitest';
import { withOrgContext, getCurrentOrgId } from '../tenancy/context.js';
import { buildTenancyExtension } from '../tenancy/extension.js';

describe('orgContext', () => {
  it('returns undefined outside any context', () => {
    expect(getCurrentOrgId()).toBeUndefined();
  });

  it('exposes the orgId inside withOrgContext', () => {
    const value = withOrgContext('org_abc', () => getCurrentOrgId());
    expect(value).toBe('org_abc');
  });
});

describe('buildTenancyExtension', () => {
  it('injects orgId into where clauses for tenant-scoped models', async () => {
    const captured: any[] = [];
    const ext = buildTenancyExtension();
    const fakeQuery = async (args: any) => {
      captured.push(args);
      return [];
    };

    await withOrgContext('org_acme', async () => {
      await ext.query.$allModels.findMany({
        model: 'Conversation',
        operation: 'findMany',
        args: { where: { status: 'OPEN' } },
        query: fakeQuery,
      });
    });

    expect(captured[0].where).toEqual({ status: 'OPEN', orgId: 'org_acme' });
  });

  it('does not inject for non-tenant models (Organization)', async () => {
    const captured: any[] = [];
    const ext = buildTenancyExtension();
    const fakeQuery = async (args: any) => {
      captured.push(args);
      return [];
    };

    await withOrgContext('org_acme', async () => {
      await ext.query.$allModels.findMany({
        model: 'Organization',
        operation: 'findMany',
        args: { where: { slug: 'acme' } },
        query: fakeQuery,
      });
    });

    expect(captured[0].where).toEqual({ slug: 'acme' });
  });

  it('throws if tenant-scoped query runs without an org context', () => {
    const ext = buildTenancyExtension();
    return expect(
      ext.query.$allModels.findMany({
        model: 'Conversation',
        operation: 'findMany',
        args: { where: {} },
        query: async () => [],
      })
    ).rejects.toThrow(/org context/);
  });

  it('rejects findUnique on tenant-scoped models', async () => {
    const ext = buildTenancyExtension();
    await expect(
      withOrgContext('org_acme', () =>
        ext.query.$allModels.findUnique({
          model: 'Conversation',
          operation: 'findUnique',
          args: { where: { id: 'x' } },
          query: async () => null,
        }),
      ),
    ).rejects.toThrow(/findFirst/);
  });

  it('allows findUnique on non-tenant models (Organization)', async () => {
    const captured: any[] = [];
    const ext = buildTenancyExtension();
    await ext.query.$allModels.findUnique({
      model: 'Organization',
      operation: 'findUnique',
      args: { where: { slug: 'acme' } },
      query: async (args: any) => {
        captured.push(args);
        return null;
      },
    });
    expect(captured[0].where).toEqual({ slug: 'acme' });
  });

  it('injects orgId for findFirstOrThrow', async () => {
    const captured: any[] = [];
    const ext = buildTenancyExtension();
    await withOrgContext('org_acme', () =>
      ext.query.$allModels.findFirstOrThrow({
        model: 'User',
        operation: 'findFirstOrThrow',
        args: { where: { email: 'a@b.c' } },
        query: async (args: any) => {
          captured.push(args);
          return {};
        },
      }),
    );
    expect(captured[0].where).toEqual({ email: 'a@b.c', orgId: 'org_acme' });
  });
});
