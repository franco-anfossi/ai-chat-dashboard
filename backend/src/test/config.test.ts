import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';

describe('loadConfig', () => {
  it('parses a valid env object', () => {
    const cfg = loadConfig({
      DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
      JWT_SECRET: 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
      OPENROUTER_API_KEY: 'sk-or-fake',
      OPENROUTER_MODEL: 'meta-llama/llama-3.2-3b-instruct:free',
      PORT: '8080',
    });
    expect(cfg.port).toBe(8080);
    expect(cfg.databaseUrl).toBe('postgresql://u:p@localhost:5432/db');
    expect(cfg.jwtSecret).toHaveLength(32);
  });

  it('throws on missing required vars', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });

  it('rejects JWT_SECRET shorter than 16 chars', () => {
    expect(() =>
      loadConfig({
        DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
        JWT_SECRET: 'short',
        OPENROUTER_API_KEY: 'k',
      })
    ).toThrow(/JWT_SECRET/);
  });
});
