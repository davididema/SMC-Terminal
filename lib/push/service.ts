/**
 * Server-only push subscription lifecycle.
 *
 * Route handlers pass the authenticated user id; this service validates the
 * browser payload and persists only normalized subscription material. Endpoint
 * ownership is enforced by the persistence layer, so a client cannot move
 * another user's endpoint to itself.
 */

import '../server-only';

import type {
  PersistenceStore,
  PushSubscriptionRecord,
} from '../persistence/store';
import {
  normalizePushEndpoint,
  normalizePushSubscription,
  type NormalizedPushSubscription,
} from './subscription';

export interface RegisteredPushSubscription {
  id: string;
  endpoint: string;
  expirationTime: number | null;
}

export async function registerPushSubscription(
  store: Pick<PersistenceStore, 'upsertPushSubscription'>,
  userId: string,
  rawSubscription: unknown
): Promise<RegisteredPushSubscription> {
  const subscription = normalizePushSubscription(rawSubscription);
  const record: PushSubscriptionRecord = await store.upsertPushSubscription({
    userId,
    endpoint: subscription.endpoint,
    subscriptionData: storedSubscriptionData(subscription),
  });

  return {
    id: record.id,
    endpoint: record.endpoint,
    expirationTime: subscription.expirationTime,
  };
}

export async function removePushSubscription(
  store: Pick<PersistenceStore, 'deletePushSubscriptionByEndpoint'>,
  userId: string,
  endpoint: unknown
): Promise<boolean> {
  const normalized = normalizePushEndpoint(endpoint, {
    requireAllowedHost: false,
  });
  return store.deletePushSubscriptionByEndpoint(userId, normalized);
}

function storedSubscriptionData(
  subscription: NormalizedPushSubscription
): Record<string, unknown> {
  return {
    endpoint: subscription.endpoint,
    expirationTime: subscription.expirationTime,
    keys: { ...subscription.keys },
  };
}
