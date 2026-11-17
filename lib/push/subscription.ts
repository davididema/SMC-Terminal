/**
 * Pure validation for browser PushSubscription payloads.
 *
 * The browser supplies this data, so it is never trusted. Endpoints must be
 * HTTPS URLs served by a known Web Push service, keys must have the exact
 * decoded lengths required by RFC 8291, and malformed/oversized values are
 * rejected before persistence. No cryptography is implemented here.
 */

export type PushSubscriptionErrorCode =
  | 'invalid-subscription'
  | 'invalid-endpoint'
  | 'unsupported-endpoint'
  | 'invalid-expiration'
  | 'invalid-keys'
  | 'invalid-p256dh'
  | 'invalid-auth';

export class PushSubscriptionValidationError extends Error {
  public readonly code: PushSubscriptionErrorCode;

  constructor(code: PushSubscriptionErrorCode, message: string) {
    super(message);
    this.name = 'PushSubscriptionValidationError';
    this.code = code;
  }
}

export interface PushSubscriptionKeys {
  p256dh: string;
  auth: string;
}

export interface NormalizedPushSubscription {
  endpoint: string;
  expirationTime: number | null;
  keys: PushSubscriptionKeys;
}

export interface PushSubscriptionValidationOptions {
  /** Host suffixes accepted for new subscriptions. */
  allowedHostSuffixes?: readonly string[];
  /** Set false only for cleanup of an already-persisted endpoint. */
  requireAllowedHost?: boolean;
  maxEndpointLength?: number;
}

/**
 * Common Web Push service hosts. Android Chrome uses FCM. The list is a suffix
 * match, so regional Windows Notification Service hosts are covered.
 */
export const DEFAULT_PUSH_HOST_SUFFIXES: readonly string[] = Object.freeze([
  'fcm.googleapis.com',
  'android.googleapis.com',
  'notifications.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'web.push.apple.com',
  'notify.windows.com',
  'wns.windows.com',
]);

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+={0,2}$/;
const DEFAULT_MAX_ENDPOINT_LENGTH = 4096;

function fail(code: PushSubscriptionErrorCode, message: string): never {
  throw new PushSubscriptionValidationError(code, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decode(value: string): Buffer | null {
  if (value.length === 0 || !BASE64URL_PATTERN.test(value)) return null;
  try {
    return Buffer.from(value, 'base64url');
  } catch {
    return null;
  }
}

function hostAllowed(hostname: string, suffixes: readonly string[]): boolean {
  const host = hostname.toLowerCase();
  return suffixes.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`)
  );
}

export function normalizePushEndpoint(
  value: unknown,
  options: PushSubscriptionValidationOptions = {}
): string {
  if (typeof value !== 'string') {
    fail('invalid-endpoint', 'subscription endpoint must be a string');
  }
  const endpoint = value.trim();
  const maxLength = options.maxEndpointLength ?? DEFAULT_MAX_ENDPOINT_LENGTH;
  if (endpoint.length === 0 || endpoint.length > maxLength) {
    fail('invalid-endpoint', 'subscription endpoint has an invalid length');
  }

  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    fail('invalid-endpoint', 'subscription endpoint is not a valid URL');
  }

  if (url.protocol !== 'https:') {
    fail('invalid-endpoint', 'subscription endpoint must use HTTPS');
  }
  if (url.username.length > 0 || url.password.length > 0) {
    fail('invalid-endpoint', 'subscription endpoint must not contain credentials');
  }
  if (url.hash.length > 0) {
    fail('invalid-endpoint', 'subscription endpoint must not contain a fragment');
  }
  if (url.port.length > 0 && url.port !== '443') {
    fail('invalid-endpoint', 'subscription endpoint must use the default HTTPS port');
  }
  if (url.hostname.length === 0 || url.pathname.length === 0) {
    fail('invalid-endpoint', 'subscription endpoint is incomplete');
  }

  if (options.requireAllowedHost !== false) {
    const allowed = options.allowedHostSuffixes ?? DEFAULT_PUSH_HOST_SUFFIXES;
    if (!hostAllowed(url.hostname, allowed)) {
      fail('unsupported-endpoint', 'subscription endpoint host is not supported');
    }
  }

  return endpoint;
}

function normalizeExpiration(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    fail('invalid-expiration', 'subscription expirationTime must be null or a non-negative integer');
  }
  return value;
}

function normalizeKey(
  value: unknown,
  field: 'p256dh' | 'auth',
  expectedLength: number
): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail('invalid-keys', `subscription keys.${field} must be a string`);
  }
  const key = value.trim();
  const decoded = decode(key);
  if (decoded === null || decoded.length !== expectedLength) {
    fail(
      field === 'p256dh' ? 'invalid-p256dh' : 'invalid-auth',
      `subscription keys.${field} has an invalid encoding or length`
    );
  }
  if (field === 'p256dh' && decoded[0] !== 0x04) {
    fail('invalid-p256dh', 'subscription keys.p256dh must be an uncompressed P-256 key');
  }
  return key;
}

/**
 * Validates and normalizes a browser subscription. `fallbackEndpoint` supports
 * legacy stored rows that kept the endpoint outside `subscriptionData`.
 */
export function normalizePushSubscription(
  raw: unknown,
  options: PushSubscriptionValidationOptions & { fallbackEndpoint?: unknown } = {}
): NormalizedPushSubscription {
  if (!isRecord(raw)) {
    fail('invalid-subscription', 'push subscription must be an object');
  }

  const endpoint = normalizePushEndpoint(
    raw.endpoint ?? options.fallbackEndpoint,
    options
  );
  const expirationTime = normalizeExpiration(raw.expirationTime);
  const keys = raw.keys;
  if (!isRecord(keys)) {
    fail('invalid-keys', 'push subscription must include a keys object');
  }

  return {
    endpoint,
    expirationTime,
    keys: {
      p256dh: normalizeKey(keys.p256dh, 'p256dh', 65),
      auth: normalizeKey(keys.auth, 'auth', 16),
    },
  };
}

/** Safari/Firefox may omit expirationTime from a stored JSON object. */
export function toWebPushSubscription(subscription: NormalizedPushSubscription): {
  endpoint: string;
  expirationTime?: number;
  keys: PushSubscriptionKeys;
} {
  const result: {
    endpoint: string;
    expirationTime?: number;
    keys: PushSubscriptionKeys;
  } = {
    endpoint: subscription.endpoint,
    keys: { ...subscription.keys },
  };
  if (subscription.expirationTime !== null) {
    result.expirationTime = subscription.expirationTime;
  }
  return result;
}
