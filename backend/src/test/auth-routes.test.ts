import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../server.js';
import { hashPassword } from '../auth/password.js';
import { hasDatabase, resetDb } from './helpers.js';

const d = hasDatabase ? describe : describe.skip;

d('auth routes', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: PrismaClient;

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
        name: 'Ana Analyst',
      },
    });

    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
    await resetDb(raw);
    await raw.$disconnect();
  });

  it('POST /api/auth/login returns a token for valid creds', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'analyst@acme.test', password: 'password123' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.token).toBeTypeOf('string');
    expect(body.user.email).toBe('analyst@acme.test');
    expect(body.user.orgName).toBe('Acme');
  });

  it('POST /api/auth/login 401s on bad password', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'analyst@acme.test', password: 'wrong' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('GET /api/auth/me 401s without a token', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(res.statusCode).toBe(401);
  });

  it('GET /api/auth/me returns the current user with a valid token', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'analyst@acme.test', password: 'password123' },
    });
    const token = login.json().token as string;

    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBe('analyst@acme.test');
  });

  it('POST /api/auth/logout returns 204 with a valid token', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'analyst@acme.test', password: 'password123' },
    });
    const token = login.json().token as string;
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(204);
  });

  it('POST /api/auth/login 401s on unknown email', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'nobody@acme.test', password: 'password123' },
    });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'invalid_credentials' });
  });

  it('POST /api/auth/login 400s on invalid body', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'not-an-email', password: '' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid_body' });
  });
});
