import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_PUSH_HOST_SUFFIXES,
  PushSubscriptionValidationError,
  normalizePushEndpoint,
  normalizePushSubscription,
} from '../lib/push/subscription';
import { bytesKey, validSubscription } from './push-fixtures';

function raw(subscription = validSubscription()): Record<string, unknown> {
  return {
    endpoint: subscription.endpoint,
    expirationTime: subscription.expirationTime,
    keys: { ...subscription.keys },
  };
}

function expectCode(fn: () => unknown, code: string): void {
  assert.throws(
    fn,
    (error: unknown) => {
      assert.ok(error instanceof PushSubscriptionValidationError);
      assert.equal(error.code, code);
      return true;
    }
  );
}

test('P7-SUB 1 - a complete FCM subscription is normalized', () => {
  const subscription = validSubscription();
  const result = normalizePushSubscription(raw(subscription));
  assert.deepEqual(result, subscription);
});

test('P7-SUB 2 - only HTTPS allowlisted push hosts are accepted', () => {
  assert.equal(DEFAULT_PUSH_HOST_SUFFIXES.includes('fcm.googleapis.com'), true);
  expectCode(
    () => normalizePushEndpoint('http://fcm.googleapis.com/fcm/send/a'),
    'invalid-endpoint'
  );
  expectCode(
    () => normalizePushEndpoint('https://attacker.example/fcm/send/a'),
    'unsupported-endpoint'
  );
  expectCode(
    () => normalizePushEndpoint('https://fcm.googleapis.com:8443/fcm/send/a'),
    'invalid-endpoint'
  );
  expectCode(
    () => normalizePushEndpoint('https://user:pass@fcm.googleapis.com/fcm/send/a'),
    'invalid-endpoint'
  );
  expectCode(
    () => normalizePushEndpoint('https://fcm.googleapis.com/fcm/send/a#fragment'),
    'invalid-endpoint'
  );
  expectCode(
    () => normalizePushEndpoint(`https://fcm.googleapis.com/${'a'.repeat(5000)}`),
    'invalid-endpoint'
  );
});

test('P7-SUB 3 - endpoint cleanup can remove a previously stored host without allowlisting', () => {
  const endpoint = 'https://legacy-push.example.com/subscription/1';
  assert.equal(
    normalizePushEndpoint(endpoint, { requireAllowedHost: false }),
    endpoint
  );
  expectCode(() => normalizePushEndpoint(endpoint), 'unsupported-endpoint');
});

test('P7-SUB 4 - key encodings and byte lengths are exact', () => {
  const base = raw();
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ ...base, keys: { auth: bytesKey(16) } }, 'invalid-keys'],
    [{ ...base, keys: { p256dh: 'not-a-key', auth: bytesKey(16) } }, 'invalid-p256dh'],
    [{ ...base, keys: { p256dh: bytesKey(64, 0x04), auth: bytesKey(16) } }, 'invalid-p256dh'],
    [{ ...base, keys: { p256dh: bytesKey(65, 0x03), auth: bytesKey(16) } }, 'invalid-p256dh'],
    [{ ...base, keys: { p256dh: bytesKey(65, 0x04), auth: bytesKey(15) } }, 'invalid-auth'],
  ];
  for (const [input, code] of cases) expectCode(() => normalizePushSubscription(input), code);
});

test('P7-SUB 5 - expirationTime is null or a non-negative safe integer', () => {
  assert.equal(normalizePushSubscription({ ...raw(), expirationTime: undefined }).expirationTime, null);
  assert.equal(normalizePushSubscription({ ...raw(), expirationTime: 123 }).expirationTime, 123);
  expectCode(
    () => normalizePushSubscription({ ...raw(), expirationTime: -1 }),
    'invalid-expiration'
  );
  expectCode(
    () => normalizePushSubscription({ ...raw(), expirationTime: 1.5 }),
    'invalid-expiration'
  );
});

test('P7-SUB 6 - validation errors never echo endpoint or key material', () => {
  const subscription = validSubscription();
  const badKeys = {
    ...raw(subscription),
    keys: { p256dh: 'secret-p256dh-value', auth: 'secret-auth-value' },
  };
  assert.throws(
    () => normalizePushSubscription(badKeys),
    (error: unknown) => {
      assert.ok(error instanceof PushSubscriptionValidationError);
      assert.ok(!error.message.includes('secret-p256dh-value'));
      assert.ok(!error.message.includes('secret-auth-value'));
      assert.ok(!error.message.includes(subscription.endpoint));
      return true;
    }
  );
});
