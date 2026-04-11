import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../server.js';
import { signToken } from '../auth/jwt.js';
import { hasDatabase, resetDb } from './helpers.js';

const d = hasDatabase ? describe : describe.skip;

d('GET /api/config/ai', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: PrismaClient;
  let token: string;

  beforeAll(async () => {
    process.env.JWT_SECRET = 'x'.repeat(32);
    process.env.OPENROUTER_API_KEY = 'sk-or-1234567890abcdef';
    process.env.OPENROUTER_MODEL = 'meta-llama/llama-3.2-3b-instruct:free';
    raw = new PrismaClient();
    await resetDb(raw);
    const org = await raw.organization.create({ data: { name: 'Acme', slug: 'acme' } });
    const user = await raw.user.create({
      data: { orgId: org.id, email: 'a@acme.test', passwordHash: 'x', name: 'Ana' },
    });
    token = await signToken(
      { sub: user.id, orgId: org.id, email: 'a@acme.test', name: 'Ana' },
      process.env.JWT_SECRET!,
    );
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
    await resetDb(raw);
    await raw.$disconnect();
  });

  it('returns endpoint, model, and masked key', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/config/ai',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.endpoint).toMatch(/^https?:/);
    expect(body.modelLabel).toBe('meta-llama/llama-3.2-3b-instruct:free');
    expect(body.apiKeyMasked).toMatch(/\*/);
    expect(body.apiKeyMasked).not.toContain('1234567890');
  });

  it('rejects unauthenticated calls', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/config/ai' });
    expect(res.statusCode).toBe(401);
  });
});
