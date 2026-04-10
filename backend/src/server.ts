import Fastify from 'fastify';
import fastifyMetrics from 'fastify-metrics';
import { PrismaClient } from '@prisma/client';
import { loadConfig } from './config.js';
import { registerAuthRoutes } from './auth/routes.js';
import { registerWsServer } from './ws/server.js';

export async function buildApp() {
  const config = loadConfig();
  const rawPrisma = new PrismaClient({ log: ['warn', 'error'] });

  const app = Fastify({ logger: { level: config.logLevel } });

  await app.register(fastifyMetrics, { endpoint: '/metrics', clearRegisterOnInit: true });

  app.get('/health', async () => ({ status: 'ok' }));

  await registerAuthRoutes(app, { prisma: rawPrisma, jwtSecret: config.jwtSecret });
  await registerWsServer(app, { jwtSecret: config.jwtSecret });

  app.addHook('onClose', async () => {
    await rawPrisma.$disconnect();
  });

  return app;
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const app = await buildApp();
  const port = Number(process.env.PORT ?? 8080);
  await app.listen({ port, host: '0.0.0.0' });
  app.log.info(`listening on ${port}`);
}
