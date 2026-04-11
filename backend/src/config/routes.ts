import type { FastifyInstance } from 'fastify';
import type { ConfigAIResponse } from '@ai-chat/shared';
import { makeRequireAuth } from '../auth/middleware.js';
import type { AppConfig } from '../config.js';

interface Deps {
  config: AppConfig;
  jwtSecret: string;
}

function maskKey(key: string): string {
  if (key.length <= 8) return '********';
  return `${key.slice(0, 4)}****${key.slice(-4)}`;
}

export async function registerConfigRoutes(app: FastifyInstance, deps: Deps) {
  const requireAuth = makeRequireAuth(deps.jwtSecret);

  app.get('/api/config/ai', { preHandler: [requireAuth] }, async (): Promise<ConfigAIResponse> => {
    return {
      endpoint: deps.config.openrouter.endpoint,
      modelLabel: deps.config.openrouter.model,
      apiKeyMasked: maskKey(deps.config.openrouter.apiKey),
    };
  });
}
