import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../server.js';
import { signToken } from '../auth/jwt.js';
import { hasDatabase, resetDb } from './helpers.js';

const d = hasDatabase ? describe : describe.skip;

d('conversation routes', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: PrismaClient;
  let acmeToken: string;
  let globexToken: string;
  let acmeUserId: string;
  let acmeConvId: string;
  let globexConvId: string;
  let acmePromptId: string;

  beforeAll(async () => {
    process.env.JWT_SECRET = 'x'.repeat(32);
    process.env.OPENROUTER_API_KEY = 'sk-or-fake';
    raw = new PrismaClient();
    await resetDb(raw);

    const acme = await raw.organization.create({ data: { name: 'Acme', slug: 'acme' } });
    const globex = await raw.organization.create({ data: { name: 'Globex', slug: 'globex' } });

    const acmePrompt = await raw.prompt.create({
      data: { orgId: acme.id, name: 'Default', systemPrompt: 'be helpful', isDefault: true, isBuiltIn: true },
    });
    const globexPrompt = await raw.prompt.create({
      data: { orgId: globex.id, name: 'Default', systemPrompt: 'be helpful', isDefault: true, isBuiltIn: true },
    });
    acmePromptId = acmePrompt.id;

    const acmeUser = await raw.user.create({
      data: { orgId: acme.id, email: 'a@acme.test', passwordHash: 'x', name: 'Ana' },
    });
    const globexUser = await raw.user.create({
      data: { orgId: globex.id, email: 'g@globex.test', passwordHash: 'x', name: 'Glenn' },
    });
    acmeUserId = acmeUser.id;

    const acmeConv = await raw.conversation.create({
      data: {
        orgId: acme.id,
        userId: acmeUser.id,
        promptId: acmePrompt.id,
        channel: 'WEB',
        status: 'OPEN',
        startedAt: new Date('2026-04-01T10:00:00Z'),
      },
    });
    acmeConvId = acmeConv.id;

    const globexConv = await raw.conversation.create({
      data: {
        orgId: globex.id,
        userId: globexUser.id,
        promptId: globexPrompt.id,
        channel: 'WEB',
        status: 'OPEN',
        startedAt: new Date('2026-04-01T10:00:00Z'),
      },
    });
    globexConvId = globexConv.id;

    acmeToken = await signToken(
      { sub: acmeUser.id, orgId: acme.id, email: 'a@acme.test', name: 'Ana' },
      process.env.JWT_SECRET!,
    );
    globexToken = await signToken(
      { sub: globexUser.id, orgId: globex.id, email: 'g@globex.test', name: 'Glenn' },
      process.env.JWT_SECRET!,
    );

    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
    await resetDb(raw);
    await raw.$disconnect();
  });

  it('GET /api/conversations lists only the caller org', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/conversations',
      headers: { authorization: `Bearer ${acmeToken}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].id).toBe(acmeConvId);
    expect(body.data[0].user.name).toBe('Ana');
    expect(body.data[0].messageCount).toBe(0);
  });

  it('GET /api/conversations/:id returns 404 for cross-org access', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/conversations/${globexConvId}`,
      headers: { authorization: `Bearer ${acmeToken}` },
    });
    expect(res.statusCode).toBe(404);
  });

  it('POST /api/conversations uses the org default prompt', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/conversations',
      headers: { authorization: `Bearer ${acmeToken}` },
      payload: {},
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.promptId).toBe(acmePromptId);
    expect(body.status).toBe('OPEN');
    expect(body.channel).toBe('WEB');
    expect(body.user.id).toBe(acmeUserId);
  });

  it('POST /api/conversations/:id/rate closes the conversation', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/conversations/${acmeConvId}/rate`,
      headers: { authorization: `Bearer ${acmeToken}` },
      payload: { rating: 5 },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.rating).toBe(5);
    expect(body.status).toBe('CLOSED');
    expect(body.durationSeconds).toBeGreaterThanOrEqual(0);
  });

  it('unauthenticated requests are rejected', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/conversations' });
    expect(res.statusCode).toBe(401);
  });
});
