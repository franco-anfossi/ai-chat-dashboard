// backend/src/server.ts
import Fastify from 'fastify';
import fastifyCors from '@fastify/cors';
import fastifyMetrics from 'fastify-metrics';
import { Counter, register } from 'prom-client';
import { loadConfig } from './config.js';
import { registerAuthRoutes } from './auth/routes.js';
import { registerWsServer } from './ws/server.js';
import { createWsHub } from './ws/hub.js';
import { makeOpenRouterClient, type StreamChatCompletion } from './ai/openrouter.js';
import { buildAiMetrics } from './metrics/ai.js';
import { registerAnalyticsRoutes } from './analytics/routes.js';
import { registerConversationRoutes } from './conversations/routes.js';
import { registerPromptRoutes } from './prompts/routes.js';
import { registerConfigRoutes } from './config/routes.js';
import { buildRawPrisma, buildScopedPrisma } from './db.js';

export interface BuildAppOverrides {
  streamChatCompletion?: StreamChatCompletion;
}

export async function buildApp(overrides: BuildAppOverrides = {}) {
  const config = loadConfig();

  // Raw client is used by auth (needs cross-org User.findUnique on login).
  const rawPrisma = buildRawPrisma();
  // Extended client enforces tenancy on tenant-scoped models.
  const scopedPrisma = buildScopedPrisma(rawPrisma);

  const app = Fastify({ logger: { level: config.logLevel } });

  await app.register(fastifyCors, {
    origin: config.corsOrigins,
    credentials: true,
  });
  await app.register(fastifyMetrics, { endpoint: '/metrics', clearRegisterOnInit: true });
  const metrics = buildAiMetrics();
  const hub = createWsHub();

  const httpRequestsTotal =
    (register.getSingleMetric('http_requests_total') as Counter<string> | undefined) ??
    new Counter({
      name: 'http_requests_total',
      help: 'Total HTTP requests received, labeled by method, route, and status code',
      labelNames: ['method', 'path', 'status_code'] as const,
    });

  app.addHook('onResponse', async (req, reply) => {
    const path = (req as any).routeOptions?.url ?? req.url ?? 'unknown';
    httpRequestsTotal.labels(req.method, path, String(reply.statusCode)).inc();
  });

  app.get('/health', async () => ({ status: 'ok' }));

  await registerAuthRoutes(app, { prisma: rawPrisma, jwtSecret: config.jwtSecret });
  await registerAnalyticsRoutes(app, { prisma: scopedPrisma, jwtSecret: config.jwtSecret });
  await registerConversationRoutes(app, {
    prisma: scopedPrisma,
    jwtSecret: config.jwtSecret,
    hub,
  });
  await registerPromptRoutes(app, { prisma: scopedPrisma, jwtSecret: config.jwtSecret });
  await registerConfigRoutes(app, { config, jwtSecret: config.jwtSecret });

  const streamChatCompletion =
    overrides.streamChatCompletion ??
    makeOpenRouterClient({
      apiKey: config.openrouter.apiKey,
      endpoint: config.openrouter.endpoint,
    });

  await registerWsServer(app, {
    jwtSecret: config.jwtSecret,
    prisma: scopedPrisma,
    streamChatCompletion,
    model: config.openrouter.model,
    metrics,
    hub,
  });

  app.addHook('onClose', async () => {
    await rawPrisma.$disconnect();
  });

  return Object.assign(app, { hub });
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const app = await buildApp();
  const port = Number(process.env.PORT ?? 8080);
  await app.listen({ port, host: '0.0.0.0' });
  app.log.info(`listening on ${port}`);
}
