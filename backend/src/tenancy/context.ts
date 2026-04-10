import { AsyncLocalStorage } from 'node:async_hooks';

interface Store {
  orgId: string;
}

const storage = new AsyncLocalStorage<Store>();

export function withOrgContext<T>(orgId: string, fn: () => T): T {
  return storage.run({ orgId }, fn);
}

export function getCurrentOrgId(): string | undefined {
  return storage.getStore()?.orgId;
}
