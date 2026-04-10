import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../server.js';
import { hashPassword } from '../auth/password.js';
import { hasDatabase, resetDb } from './helpers.js';

const d = hasDatabase ? describe : describe.skip;

d('ws auth', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: PrismaClient;
  let port = 0;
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

    app = await buildApp();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    if (!addr || typeof addr === 'string') throw new Error('no address');
    port = addr.port;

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

  it('rejects a WS upgrade without a token', async () => {
    await new Promise<void>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      ws.on('close', (code) => {
        expect(code).toBe(1008);
        resolve();
      });
      ws.on('error', () => {});
    });
  });

  it('rejects a WS upgrade with a bad token', async () => {
    await new Promise<void>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=not.a.jwt`);
      ws.on('close', (code) => {
        expect(code).toBe(1008);
        resolve();
      });
      ws.on('error', () => {});
    });
  });

  it('accepts a WS upgrade with a valid token and echoes pong', async () => {
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
      ws.on('open', () => ws.send(JSON.stringify({ type: 'ping' })));
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        try {
          expect(msg).toEqual({ type: 'pong' });
          ws.close();
          resolve();
        } catch (e) {
          reject(e);
        }
      });
      ws.on('error', reject);
    });
  });
});
