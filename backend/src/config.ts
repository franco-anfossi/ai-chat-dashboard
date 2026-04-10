import { z } from 'zod';

const EnvSchema = z.object({
  DATABASE_URL: z.url(),
  JWT_SECRET: z.string().min(16),
  OPENROUTER_API_KEY: z.string().min(1),
  OPENROUTER_MODEL: z.string().default('meta-llama/llama-3.2-3b-instruct:free'),
  OPENROUTER_ENDPOINT: z.string().default('https://openrouter.ai/api/v1/chat/completions'),
  PORT: z.coerce.number().int().positive().default(8080),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export interface AppConfig {
  databaseUrl: string;
  jwtSecret: string;
  openrouter: { apiKey: string; model: string; endpoint: string };
  port: number;
  logLevel: string;
}

export function loadConfig(env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment: ${issues}`);
  }
  const e = parsed.data;
  return {
    databaseUrl: e.DATABASE_URL,
    jwtSecret: e.JWT_SECRET,
    openrouter: { apiKey: e.OPENROUTER_API_KEY, model: e.OPENROUTER_MODEL, endpoint: e.OPENROUTER_ENDPOINT },
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
  };
}
