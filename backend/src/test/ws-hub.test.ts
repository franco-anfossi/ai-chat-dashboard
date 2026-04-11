import { describe, expect, it } from 'vitest';
import { createWsHub } from '../ws/hub.js';
import type { ServerMsg } from '@ai-chat/shared';

describe('ws hub', () => {
  it('publishes messages only to sockets in the same org', () => {
    const hub = createWsHub();
    const acmeA: ServerMsg[] = [];
    const acmeB: ServerMsg[] = [];
    const globex: ServerMsg[] = [];

    const unsubA = hub.subscribe('org-acme', (m) => acmeA.push(m));
    const unsubB = hub.subscribe('org-acme', (m) => acmeB.push(m));
    hub.subscribe('org-globex', (m) => globex.push(m));

    hub.publish('org-acme', { type: 'pong' });
    expect(acmeA).toHaveLength(1);
    expect(acmeB).toHaveLength(1);
    expect(globex).toHaveLength(0);

    unsubA();
    hub.publish('org-acme', { type: 'pong' });
    expect(acmeA).toHaveLength(1);
    expect(acmeB).toHaveLength(2);

    unsubB();
    hub.publish('org-acme', { type: 'pong' });
    expect(acmeB).toHaveLength(2);
  });

  it('is safe to publish to an org with no subscribers', () => {
    const hub = createWsHub();
    expect(() => hub.publish('empty', { type: 'pong' })).not.toThrow();
  });
});
