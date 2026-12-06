/**
 * Browser-side push helpers.
 *
 * Permission and subscription happen only after an explicit user action in the
 * UI. The service worker registration is the same origin deployment asset
 * `/sw.js`. Nothing here reads server secrets.
 */

export class PushClientError extends Error {
  public readonly code:
    | 'unsupported'
    | 'permission-denied'
    | 'subscribe-failed'
    | 'server-failed'
    | 'not-subscribed';

  constructor(code: PushClientError['code'], message: string) {
    super(message);
    this.name = 'PushClientError';
    this.code = code;
  }
}

export interface BrowserPushSubscription {
  endpoint: string;
  expirationTime: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export function isPushSupported(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function getNotificationPermission(): NotificationPermission | null {
  if (typeof window === 'undefined' || !('Notification' in window)) return null;
  return Notification.permission;
}

export function urlBase64ToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  return bytes;
}

export function subscriptionToJSON(
  subscription: PushSubscription
): BrowserPushSubscription {
  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) {
    throw new PushClientError('subscribe-failed', 'browser returned an incomplete subscription');
  }
  return {
    endpoint: json.endpoint,
    expirationTime: json.expirationTime ?? null,
    keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
  };
}

async function getRegistration(): Promise<ServiceWorkerRegistration> {
  if (!isPushSupported()) {
    throw new PushClientError('unsupported', 'push notifications are not supported');
  }
  const registration = await navigator.serviceWorker.register('/sw.js', {
    scope: '/',
  });
  await navigator.serviceWorker.ready;
  return registration;
}

export async function getExistingPushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  const registration = await navigator.serviceWorker.getRegistration('/');
  if (!registration) return null;
  return registration.pushManager.getSubscription();
}

export async function createPushSubscription(
  vapidPublicKey: string
): Promise<BrowserPushSubscription> {
  if (!isPushSupported()) {
    throw new PushClientError('unsupported', 'push notifications are not supported');
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new PushClientError('permission-denied', 'notification permission was not granted');
  }

  const registration = await getRegistration();
  const existing = await registration.pushManager.getSubscription();
  if (existing) return subscriptionToJSON(existing);

  let subscription: PushSubscription;
  try {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
    });
  } catch {
    throw new PushClientError('subscribe-failed', 'browser could not create a push subscription');
  }
  return subscriptionToJSON(subscription);
}

async function postJSON(path: string, body: unknown): Promise<Response> {
  return fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'same-origin',
  });
}

export async function savePushSubscription(
  subscription: BrowserPushSubscription
): Promise<void> {
  const response = await postJSON('/api/push/subscribe', subscription);
  if (!response.ok) {
    throw new PushClientError(
      'server-failed',
      `push subscription was not saved (${response.status})`
    );
  }
}

export async function removePushSubscription(endpoint: string): Promise<void> {
  const response = await postJSON('/api/push/unsubscribe', { endpoint });
  if (!response.ok) {
    throw new PushClientError(
      'server-failed',
      `push subscription was not removed (${response.status})`
    );
  }
}

/** Registers the service worker and re-syncs an existing browser subscription. */
export async function syncExistingPushSubscription(): Promise<boolean> {
  const subscription = await getExistingPushSubscription();
  if (!subscription) return false;
  await savePushSubscription(subscriptionToJSON(subscription));
  return true;
}

export async function enablePushNotifications(
  vapidPublicKey: string
): Promise<BrowserPushSubscription> {
  const subscription = await createPushSubscription(vapidPublicKey);
  await savePushSubscription(subscription);
  return subscription;
}

export async function disablePushNotifications(): Promise<void> {
  const subscription = await getExistingPushSubscription();
  if (!subscription) return;

  await removePushSubscription(subscription.endpoint);
  await subscription.unsubscribe().catch(() => {
    // Server-side removal already happened; a stale browser subscription is
    // harmless and will be overwritten on the next enable.
  });
}
