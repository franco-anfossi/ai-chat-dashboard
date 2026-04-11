import type { ServerMsg } from '@ai-chat/shared';

export type WsSubscriber = (msg: ServerMsg) => void;

export interface WsHub {
  subscribe(orgId: string, subscriber: WsSubscriber): () => void;
  publish(orgId: string, msg: ServerMsg): void;
}

export function createWsHub(): WsHub {
  const byOrg = new Map<string, Set<WsSubscriber>>();

  return {
    subscribe(orgId, subscriber) {
      let set = byOrg.get(orgId);
      if (!set) {
        set = new Set();
        byOrg.set(orgId, set);
      }
      set.add(subscriber);
      return () => {
        const current = byOrg.get(orgId);
        if (!current) return;
        current.delete(subscriber);
        if (current.size === 0) byOrg.delete(orgId);
      };
    },
    publish(orgId, msg) {
      const set = byOrg.get(orgId);
      if (!set) return;
      for (const fn of set) {
        try {
          fn(msg);
        } catch (err) {
          console.error('[ws-hub] subscriber threw', err);
        }
      }
    },
  };
}
