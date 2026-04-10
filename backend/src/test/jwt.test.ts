import { describe, expect, it } from 'vitest';
import { signToken, verifyToken } from '../auth/jwt.js';

const SECRET = 'x'.repeat(32);

describe('jwt', () => {
  it('signs and verifies a token round-trip', async () => {
    const token = await signToken({ sub: 'u1', orgId: 'o1', email: 'a@b.c', name: 'A' }, SECRET);
    const payload = await verifyToken(token, SECRET);
    expect(payload.sub).toBe('u1');
    expect(payload.orgId).toBe('o1');
    expect(payload.email).toBe('a@b.c');
    expect(payload.name).toBe('A');
  });

  it('rejects a token signed with a different secret', async () => {
    const token = await signToken({ sub: 'u1', orgId: 'o1', email: 'a@b.c', name: 'A' }, SECRET);
    await expect(verifyToken(token, 'y'.repeat(32))).rejects.toThrow();
  });

  it('rejects a malformed token', async () => {
    await expect(verifyToken('not.a.jwt', SECRET)).rejects.toThrow();
  });
});
