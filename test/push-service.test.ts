import test from 'node:test';
import assert from 'node:assert/strict';

import {
  registerPushSubscription,
  removePushSubscription,
} from '../lib/push/service';
import { PushSubscriptionValidationError } from '../lib/push/subscription';
import type { PushSubscriptionInput, PushSubscriptionRecord } from '../lib/persistence/store';
import { validSubscription } from './push-fixtures';

const USER = '10000000-0000-4000-8000-000000000001';

function stored(input: PushSubscriptionInput): PushSubscriptionRecord {
  return {
    id: '20000000-0000-4000-8000-000000000001',
    userId: input.userId,
    endpoint: input.endpoint,
    subscriptionData: input.subscriptionData,
    disabledAt: null,
    disabledReason: null,
    lastFailureAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };
}

test('P7-SVC 1 - registration stores only normalized subscription material', async () => {
  const subscription = validSubscription();
  const captured: PushSubscriptionInput[] = [];
  const result = await registerPushSubscription(
    {
      async upsertPushSubscription(input) {
        captured.push(input);
        return stored(input);
      },
    },
    USER,
    {
      endpoint: subscription.endpoint,
      expirationTime: 123,
      keys: { ...subscription.keys },
      ignored: 'value',
    }
  );

  assert.equal(captured.length, 1);
  assert.equal(captured[0].userId, USER);
  assert.equal(captured[0].endpoint, subscription.endpoint);
  assert.deepEqual(captured[0].subscriptionData, {
    endpoint: subscription.endpoint,
    expirationTime: 123,
    keys: { ...subscription.keys },
  });
  assert.equal(result.id, '20000000-0000-4000-8000-000000000001');
});

test('P7-SVC 2 - registration rejects untrusted endpoints before persistence', async () => {
  let called = false;
  await assert.rejects(
    () =>
      registerPushSubscription(
        {
          async upsertPushSubscription(input) {
            called = true;
            return stored(input);
          },
        },
        USER,
        {
          endpoint: 'https://attacker.example/push',
          expirationTime: null,
          keys: { ...validSubscription().keys },
        }
      ),
    PushSubscriptionValidationError
  );
  assert.equal(called, false);
});

test('P7-SVC 3 - removal is scoped to the authenticated user and endpoint', async () => {
  const calls: Array<{ userId: string; endpoint: string }> = [];
  const removed = await removePushSubscription(
    {
      async deletePushSubscriptionByEndpoint(userId, endpoint) {
        calls.push({ userId, endpoint });
        return true;
      },
    },
    USER,
    'https://legacy-push.example.com/sub/1'
  );

  assert.equal(removed, true);
  assert.deepEqual(calls, [
    { userId: USER, endpoint: 'https://legacy-push.example.com/sub/1' },
  ]);
});
