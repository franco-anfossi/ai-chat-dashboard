import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { PrismaClient } from '@prisma/client';
import { buildApp } from '../server.js';
import { hashPassword } from '../auth/password.js';
import { hasDatabase, resetDb } from './helpers.js';
import type { StreamChatCompletion } from '../ai/openrouter.js';

const d = hasDatabase ? describe : describe.skip;

const mockStream: StreamChatCompletion = async function* () {
  yield { kind: 'delta', content: 'Hi' };
  yield { kind: 'delta', content: ' there' };
  yield { kind: 'usage', tokens: 2 };
};

d('metrics exposition', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let raw: PrismaClient;
  let port = 0;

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
      data: {
        orgId: org.id,
        name: 'Asistente',
        systemPrompt: 'Eres un asistente.',
        isDefault: true,
        isBuiltIn: true,
      },
    });

    app = await buildApp({ streamChatCompletion: mockStream });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    if (!addr || typeof addr === 'string') throw new Error('no address');
    port = addr.port;

    // Drive traffic: failing login (→ 401)
    await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'analyst@acme.test', password: 'wrong' },
    });

    // Successful login (→ 200), capture token
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'analyst@acme.test', password: 'password123' },
    });
    const token = loginRes.json<{ token: string }>().token;

    // Hit analytics summary route
    await app.inject({
      method: 'GET',
      url: '/api/analytics/summary',
      headers: { authorization: `Bearer ${token}` },
    });

    // Create a conversation directly (no REST endpoint exists)
    const user = await raw.user.findFirstOrThrow({ where: { email: 'analyst@acme.test' } });
    const conv = await raw.conversation.create({
      data: { orgId: org.id, userId: user.id, promptId: prompt.id },
    });

    // Open a WS connection, send one chat.send, wait for chat.done or chat.error
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'chat.send', conversationId: conv.id, content: 'hello' }));
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'chat.done' || msg.type === 'chat.error') {
          ws.close();
          done();
        }
      });
      ws.on('error', (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      });
      ws.on('close', done);
    });
  }, 30_000);

  afterAll(async () => {
    await app.close();
    await raw.$disconnect();
  });

  it('exposes all required metric series on GET /metrics', async () => {
    const res = await app.inject({ method: 'GET', url: '/metrics' });
    expect(res.statusCode).toBe(200);

    const body = res.body;

    // AI token counter — value ≥ 1
    expect(body).toMatch(/ai_tokens_streamed_total\s+[1-9]/);

    // Message persistence counters — user and assistant rows — value ≥ 1
    expect(body).toMatch(/messages_persisted_total\{role="user"\}\s+[1-9]/);
    expect(body).toMatch(/messages_persisted_total\{role="assistant"\}\s+[1-9]/);

    // AI API request duration histogram
    expect(body).toContain('ai_api_request_duration_seconds_count');

    // Active WS connections gauge
    expect(body).toContain('ws_active_connections');

    // HTTP request duration histogram (emitted by fastify-metrics)
    expect(body).toContain('http_request_duration_seconds_bucket');

    // Samples for the two driven HTTP routes must appear
    expect(body).toContain('route="/api/auth/login"');
    expect(body).toContain('route="/api/analytics/summary"');

    // Login route must have both a 200 and a 401 sample
    const lines = body.split('\n');
    const loginCountLines = lines.filter(
      (l) => l.includes('http_request_duration_seconds_count') && l.includes('route="/api/auth/login"'),
    );
    expect(loginCountLines.some((l) => l.includes('status_code="200"'))).toBe(true);
    expect(loginCountLines.some((l) => l.includes('status_code="401"'))).toBe(true);
  });
});
