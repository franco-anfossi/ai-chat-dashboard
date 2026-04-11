import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../server.js';
import { signToken } from '../auth/jwt.js';
import { hasDatabase, resetDb } from './helpers.js';

const d = hasDatabase ? describe : describe.skip;

d('prompt routes', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: PrismaClient;
  let acmeToken: string;

  beforeAll(async () => {
    process.env.JWT_SECRET = 'x'.repeat(32);
    process.env.OPENROUTER_API_KEY = 'sk-or-fake';
    raw = new PrismaClient();
    await resetDb(raw);

    const acme = await raw.organization.create({ data: { name: 'Acme', slug: 'acme' } });
    const globex = await raw.organization.create({ data: { name: 'Globex', slug: 'globex' } });
    await raw.prompt.create({
      data: { orgId: acme.id, name: 'Acme default', systemPrompt: 'a', isDefault: true, isBuiltIn: true },
    });
    await raw.prompt.create({
      data: { orgId: globex.id, name: 'Globex default', systemPrompt: 'g', isDefault: true, isBuiltIn: true },
    });
    const acmeUser = await raw.user.create({
      data: { orgId: acme.id, email: 'a@acme.test', passwordHash: 'x', name: 'Ana' },
    });
    acmeToken = await signToken(
      { sub: acmeUser.id, orgId: acme.id, email: 'a@acme.test', name: 'Ana' },
      process.env.JWT_SECRET!,
    );
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
    await resetDb(raw);
    await raw.$disconnect();
  });

  it('GET /api/prompts returns only the caller org prompts', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/prompts',
      headers: { authorization: `Bearer ${acmeToken}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.prompts).toHaveLength(1);
    expect(body.prompts[0].name).toBe('Acme default');
  });

  it('POST /api/prompts creates a custom prompt', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/prompts',
      headers: { authorization: `Bearer ${acmeToken}` },
      payload: { name: 'Friendly', systemPrompt: 'Be warm.' },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.name).toBe('Friendly');
    expect(body.isBuiltIn).toBe(false);
    expect(body.isDefault).toBe(false);
  });

  it('POST /api/prompts rejects empty name', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/prompts',
      headers: { authorization: `Bearer ${acmeToken}` },
      payload: { name: '', systemPrompt: 'Hi' },
    });
    expect(res.statusCode).toBe(400);
  });
});
