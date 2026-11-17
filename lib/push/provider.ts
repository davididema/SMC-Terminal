/**
 * Server-only Web Push provider.
 *
 * All payload encryption and VAPID JWT signing is delegated to `web-push`
 * (RFC 8291/8292). This module only maps provider outcomes to a bounded,
 * non-sensitive failure classification. It never logs endpoints, keys,
 * payloads, or provider response bodies.
 */

import '../server-only';

import { sendNotification, type SendResult } from 'web-push';

import {
  getVapidConfig,
  type VapidConfig,
  type VapidEnvironment,
} from './vapid';
import {
  serializePushMessage,
  type PushMessagePayload,
} from './message';
import { toWebPushSubscription, type NormalizedPushSubscription } from './subscription';

export type PushFailureKind =
  | 'invalid-subscription'
  | 'transient'
  | 'permanent'
  | 'configuration';

export interface PushDeliveryErrorInit {
  kind: PushFailureKind;
  code: string;
  statusCode?: number;
}

export class PushDeliveryError extends Error {
  public readonly kind: PushFailureKind;
  public readonly code: string;
  public readonly statusCode?: number;

  constructor(init: PushDeliveryErrorInit) {
    super(init.code);
    this.name = 'PushDeliveryError';
    this.kind = init.kind;
    this.code = init.code;
    this.statusCode = init.statusCode;
  }
}

export interface PushProvider {
  send(
    subscription: NormalizedPushSubscription,
    message: PushMessagePayload
  ): Promise<void>;
}

export type WebPushSender = (
  subscription: ReturnType<typeof toWebPushSubscription>,
  payload: string,
  options: {
    vapidDetails: VapidConfig;
    TTL: number;
    urgency: 'high';
  }
) => Promise<SendResult>;

const DEFAULT_TTL_SECONDS = 60 * 60;

/**
 * Maps provider failures using standard Web Push status semantics:
 * - 404/410: the subscription is permanently gone.
 * - 429/5xx: transient; retry with backoff.
 * - 401/403: VAPID configuration/authentication problem; not a bad subscription.
 * - other 4xx: permanent delivery failure for this attempt.
 * - missing status: network/transport failure; retry.
 */
export function classifyPushFailure(error: unknown): PushDeliveryError {
  if (error instanceof PushDeliveryError) return error;

  const statusCode =
    typeof (error as { statusCode?: unknown })?.statusCode === 'number'
      ? ((error as { statusCode: number }).statusCode)
      : undefined;

  if (statusCode === 404 || statusCode === 410) {
    return new PushDeliveryError({
      kind: 'invalid-subscription',
      code: `http-${statusCode}`,
      statusCode,
    });
  }
  if (statusCode === 429 || (statusCode !== undefined && statusCode >= 500)) {
    return new PushDeliveryError({
      kind: 'transient',
      code: statusCode === 429 ? 'http-429' : 'http-5xx',
      statusCode,
    });
  }
  if (statusCode === 401 || statusCode === 403) {
    return new PushDeliveryError({
      kind: 'configuration',
      code: `http-${statusCode}`,
      statusCode,
    });
  }
  if (statusCode !== undefined && statusCode >= 400) {
    return new PushDeliveryError({
      kind: 'permanent',
      code: 'http-4xx',
      statusCode,
    });
  }
  return new PushDeliveryError({
    kind: 'transient',
    code: 'network-error',
  });
}

export function createWebPushProvider(
  config: VapidConfig,
  sender: WebPushSender = sendNotification as WebPushSender,
  ttlSeconds: number = DEFAULT_TTL_SECONDS
): PushProvider {
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0) {
    throw new Error('push TTL must be a positive integer');
  }

  return {
    async send(subscription, message) {
      try {
        await sender(toWebPushSubscription(subscription), serializePushMessage(message), {
          vapidDetails: config,
          TTL: ttlSeconds,
          urgency: 'high',
        });
      } catch (error) {
        throw classifyPushFailure(error);
      }
    },
  };
}

/** Creates the production provider from server-only environment variables. */
export function createWebPushProviderFromEnv(
  env: VapidEnvironment = process.env
): PushProvider {
  return createWebPushProvider(getVapidConfig(env));
}
