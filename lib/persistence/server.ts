/**
 * Server-only access to the shared persistence pool.
 *
 * Import this module only from server code. `DATABASE_URL` is never exposed to
 * the browser, and the pool is reused across requests in the Node.js runtime.
 */

import '../server-only';

import { PersistenceStore } from './store';

let store: PersistenceStore | null = null;

export function hasPersistenceConfiguration(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return typeof env.DATABASE_URL === 'string' && env.DATABASE_URL.trim().length > 0;
}

export function getPersistenceStore(): PersistenceStore {
  if (!store) {
    store = PersistenceStore.fromEnv();
  }
  return store;
}
