import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../server.js';
import { hashPassword } from '../auth/password.js';
import { hasDatabase, resetDb } from './helpers.js';

const d = hasDatabase ? describe : describe.skip;

d('analytics routes', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: PrismaClient;
  let token = '';

  beforeAll(async () => {
    process.env.JWT_SECRET = 'x'.repeat(32);
    process.env.OPENROUTER_API_KEY = 'sk-or-fake';
    raw = new PrismaClient();
    await resetDb(raw);

    const org = await raw.organization.create({ data: { name: 'Acme', slug: 'acme' } });
    await raw.user.create({
      data: {
        orgId: org.id,
        email: 'analyst@acme.test',
        passwordHash: await hashPassword('password123'),
        name: 'Ana',
      },
    });
    const prompt = await raw.prompt.create({
      data: { orgId: org.id, name: 'Pro', systemPrompt: 'p', isDefault: true, isBuiltIn: true },
    });
    const user = await raw.user.findFirstOrThrow({ where: { orgId: org.id } });
    await raw.conversation.create({
      data: { orgId: org.id, userId: user.id, promptId: prompt.id, channel: 'WEB', status: 'CLOSED', rating: 5 },
    });

    app = await buildApp();

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'analyst@acme.test', password: 'password123' },
    });
    token = login.json().token;
  });

  afterAll(async () => {
    await app.close();
    await resetDb(raw);
    await raw.$disconnect();
  });

  const endpoints: Array<[string, (body: any) => void]> = [
    ['/api/analytics/summary', (b) => {
      expect(b).toHaveProperty('totals.today');
      expect(b).toHaveProperty('satisfactionRate');
      expect(b).toHaveProperty('avgResponseTimeSeconds');
    }],
    ['/api/analytics/volume', (b) => {
      expect(Array.isArray(b)).toBe(true);
      expect(b.length).toBe(30);
    }],
    ['/api/analytics/volume?days=7', (b) => {
      expect(b.length).toBe(7);
    }],
    ['/api/analytics/ratings', (b) => {
      expect(b).toHaveLength(5);
    }],
    ['/api/analytics/channels', (b) => {
      expect(b).toHaveLength(3);
    }],
    ['/api/analytics/worst-prompts', (b) => {
      expect(Array.isArray(b)).toBe(true);
    }],
    ['/api/analytics/csat-by-prompt', (b) => {
      expect(Array.isArray(b)).toBe(true);
      expect(b.length).toBeGreaterThanOrEqual(1);
    }],
    ['/api/analytics/resolution-rate', (b) => {
      expect(b).toHaveProperty('total');
      expect(b).toHaveProperty('closed');
      expect(b).toHaveProperty('open');
      expect(b).toHaveProperty('resolutionRate');
    }],
  ];

  for (const [url, assert] of endpoints) {
    it(`GET ${url} returns 200 with the correct shape`, async () => {
      const res = await app.inject({
        method: 'GET', url,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      assert(res.json());
    });

    it(`GET ${url} returns 401 without a token`, async () => {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(401);
    });
  }

  it('GET /api/analytics/volume returns 400 on invalid days', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/analytics/volume?days=abc',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(400);
  });
});
