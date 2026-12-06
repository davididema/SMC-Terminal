/* eslint-disable no-restricted-globals */
/**
 * SMC Terminal background push service worker.
 *
 * Security contract:
 * - Display only payloads shaped as genuine engine signals (`type` +
 *   LONG/SHORT direction + engine signal id).
 * - Never convert a test/notification-preview payload into a signal alert.
 * - Open only same-origin paths; never trust an absolute URL from the payload.
 * - Do not cache or store payloads.
 */

const MESSAGE_TYPE = 'smc-signal';
const FALLBACK_URL = '/dashboard';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function isDeliverableSignal(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (data.type !== MESSAGE_TYPE) return false;
  if (data.direction !== 'LONG' && data.direction !== 'SHORT') return false;
  if (typeof data.signalId !== 'string' || data.signalId.length === 0) return false;
  if (typeof data.title !== 'string' || data.title.length === 0) return false;
  if (typeof data.body !== 'string' || data.body.length === 0) return false;
  return true;
}

function safeSameOriginPath(candidate) {
  if (typeof candidate !== 'string') return FALLBACK_URL;
  if (!candidate.startsWith('/') || candidate.startsWith('//')) {
    return FALLBACK_URL;
  }
  try {
    const resolved = new URL(candidate, self.location.origin);
    if (resolved.origin !== self.location.origin) return FALLBACK_URL;
    return resolved.pathname + resolved.search;
  } catch {
    return FALLBACK_URL;
  }
}

function boundedText(value, max) {
  return String(value).slice(0, max);
}

self.addEventListener('push', (event) => {
  let payload = null;
  try {
    payload = event.data ? event.data.json() : null;
  } catch {
    payload = null;
  }

  if (!isDeliverableSignal(payload)) return;

  const tag = boundedText(payload.tag || payload.signalId, 120);
  const url = safeSameOriginPath(payload.url);
  const notification = {
    body: boundedText(payload.body, 500),
    tag,
    data: {
      type: MESSAGE_TYPE,
      url,
      signalId: boundedText(payload.signalId, 200),
      direction: payload.direction,
      symbolId: boundedText(payload.symbolId || '', 100),
      timeframe: boundedText(payload.timeframe || '', 20),
    },
  };

  event.waitUntil(
    self.registration.showNotification(boundedText(payload.title, 200), notification)
  );
});

self.addEventListener('notificationclick', (event) => {
  const notification = event.notification;
  if (notification && typeof notification.close === 'function') {
    notification.close();
  }
  const url = safeSameOriginPath(
    notification && notification.data && notification.data.url
  );

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of windows) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        await client.focus();
        if ('navigate' in client) {
          try {
            await client.navigate(url);
          } catch {
            // Focus is sufficient if navigation is not allowed.
          }
        }
        return;
      }
      await self.clients.openWindow(url);
    })()
  );
});

/**
 * Browsers may rotate a subscription while no page is open. Best-effort sync:
 * the cookie-backed endpoints still authorize when the session is valid. Any
 * failure is intentionally ignored; the next page open re-syncs.
 */
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const oldSubscription = event.oldSubscription;
      const newSubscription = event.newSubscription;
      if (oldSubscription && oldSubscription.endpoint) {
        await fetch('/api/push/unsubscribe', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ endpoint: oldSubscription.endpoint }),
        }).catch(() => undefined);
      }
      if (newSubscription) {
        const json =
          typeof newSubscription.toJSON === 'function'
            ? newSubscription.toJSON()
            : newSubscription;
        await fetch('/api/push/subscribe', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            endpoint: json.endpoint,
            expirationTime: json.expirationTime || null,
            keys: json.keys,
          }),
        }).catch(() => undefined);
      }
    })()
  );
});
