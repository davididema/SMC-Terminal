import test from 'node:test';
import assert from 'node:assert/strict';
import { generateVAPIDKeys } from 'web-push';

import {
  PushDeliveryError,
  classifyPushFailure,
  createWebPushProvider,
} from '../lib/push/provider';
import { buildPushMessage } from '../lib/push/message';
import { signalPayload, validSubscription } from './push-fixtures';

const pair = generateVAPIDKeys();
const config = { ...pair, subject: 'mailto:alerts@example.com' };
const message = buildPushMessage({
  signalId: 'EURUSD:1m:trigger-1:zone-1',
  symbolId: 'EURUSD',
  timeframe: '1m',
  signal: signalPayload(),
});

test('P7-PROV 1 - the provider sends the serialized message with VAPID details and TTL', async () => {
  const calls: unknown[][] = [];
  const provider = createWebPushProvider(config, async (...args) => {
    calls.push(args);
    return { statusCode: 201, body: '', headers: {} };
  });

  await provider.send(validSubscription(), message);

  assert.equal(calls.length, 1);
  const [subscription, payload, options] = calls[0] as [
    { endpoint: string; keys: Record<string, string> },
    string,
    { vapidDetails: unknown; TTL: number; urgency: string },
  ];
  assert.equal(subscription.endpoint, validSubscription().endpoint);
  assert.deepEqual(JSON.parse(payload), message);
  assert.deepEqual(options.vapidDetails, config);
  assert.equal(options.TTL, 3600);
  assert.equal(options.urgency, 'high');
});

test('P7-PROV 2 - failures are classified into bounded non-sensitive codes', () => {
  const cases: Array<[unknown, string, string]> = [
    [{ statusCode: 404 }, 'invalid-subscription', 'http-404'],
    [{ statusCode: 410 }, 'invalid-subscription', 'http-410'],
    [{ statusCode: 429 }, 'transient', 'http-429'],
    [{ statusCode: 500 }, 'transient', 'http-5xx'],
    [{ statusCode: 503 }, 'transient', 'http-5xx'],
    [{ statusCode: 401 }, 'configuration', 'http-401'],
    [{ statusCode: 403 }, 'configuration', 'http-403'],
    [{ statusCode: 400 }, 'permanent', 'http-4xx'],
    [new Error('socket hang up'), 'transient', 'network-error'],
  ];

  for (const [input, kind, code] of cases) {
    const result = classifyPushFailure(input);
    assert.ok(result instanceof PushDeliveryError);
    assert.equal(result.kind, kind);
    assert.equal(result.code, code);
  }
});

test('P7-PROV 3 - provider rejection surfaces only the classified error', async () => {
  const provider = createWebPushProvider(config, async () => {
    throw { statusCode: 410, body: 'provider secret response body' };
  });

  await assert.rejects(
    () => provider.send(validSubscription(), message),
    (error: unknown) => {
      assert.ok(error instanceof PushDeliveryError);
      assert.equal(error.code, 'http-410');
      assert.ok(!error.message.includes('provider secret response body'));
      return true;
    }
  );
});
