import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DeliveryProcessor,
  type ClaimDeliveryOptions,
  type CompleteDeliveryInput,
  type DeliveryLogger,
  type DeliveryWorkItem,
  type PushDeliveryStore,
} from '../lib/push/delivery';
import { PushDeliveryError, type PushProvider } from '../lib/push/provider';
import type { NormalizedPushSubscription } from '../lib/push/subscription';
import type { PushMessagePayload } from '../lib/push/message';
import type { NotificationDeliveryRecord } from '../lib/persistence/store';
import { signalPayload, workItem } from './push-fixtures';

const NOW = new Date('2026-01-01T00:00:00.000Z');

class FakeStore implements PushDeliveryStore {
  public items: DeliveryWorkItem[] = [];
  public completed: CompleteDeliveryInput[] = [];
  public deactivated: Array<{ id: string; reason: string; now?: Date }> = [];
  public deactivateResult = true;
  public claimCalls = 0;

  async claimNotificationDeliveries(_options: ClaimDeliveryOptions): Promise<DeliveryWorkItem[]> {
    this.claimCalls += 1;
    const items = this.items;
    this.items = [];
    return items;
  }

  async completeNotificationDelivery(
    input: CompleteDeliveryInput
  ): Promise<NotificationDeliveryRecord | null> {
    this.completed.push(input);
    return null;
  }

  async deactivatePushSubscription(
    subscriptionId: string,
    reasonCode: string,
    now?: Date
  ): Promise<boolean> {
    this.deactivated.push({ id: subscriptionId, reason: reasonCode, now });
    return this.deactivateResult;
  }
}

class FakeProvider implements PushProvider {
  public calls: Array<{
    subscription: NormalizedPushSubscription;
    message: PushMessagePayload;
  }> = [];
  public error: unknown = null;

  async send(
    subscription: NormalizedPushSubscription,
    message: PushMessagePayload
  ): Promise<void> {
    this.calls.push({ subscription, message });
    if (this.error) throw this.error;
  }
}

const silentLogger: DeliveryLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

function processor(store: FakeStore, provider: FakeProvider): DeliveryProcessor {
  return new DeliveryProcessor({
    store,
    provider,
    logger: silentLogger,
    now: () => NOW,
    batchSize: 10,
    maxBatches: 1,
    maxAttempts: 5,
    claimTtlSeconds: 300,
    retryBaseMs: 30_000,
    retryMaxMs: 900_000,
  });
}

test('P7-DEL 1 - a successful send completes the claimed delivery', async () => {
  const store = new FakeStore();
  const provider = new FakeProvider();
  const item = workItem();
  store.items = [item];

  const summary = await processor(store, provider).processPending();

  assert.deepEqual(summary, {
    claimed: 1,
    delivered: 1,
    failed: 0,
    expired: 0,
    deactivated: 0,
  });
  assert.equal(provider.calls.length, 1);
  assert.equal(provider.calls[0].message.type, 'smc-signal');
  assert.deepEqual(store.completed, [
    {
      deliveryId: item.id,
      claimToken: item.claimToken,
      status: 'delivered',
      errorCode: null,
      nextAttemptAt: null,
      now: NOW,
    },
  ]);
});

test('P7-DEL 2 - transient failures schedule a bounded retry and never deactivate', async () => {
  const store = new FakeStore();
  const provider = new FakeProvider();
  provider.error = new PushDeliveryError({ kind: 'transient', code: 'http-5xx', statusCode: 503 });
  store.items = [workItem({ attempts: 1 })];

  const summary = await processor(store, provider).processPending();

  assert.equal(summary.failed, 1);
  assert.equal(store.deactivated.length, 0);
  assert.equal(store.completed.length, 1);
  assert.equal(store.completed[0].status, 'failed');
  assert.equal(store.completed[0].errorCode, 'http-5xx');
  assert.equal(store.completed[0].nextAttemptAt?.getTime(), NOW.getTime() + 30_000);
});

test('P7-DEL 3 - transient failures stop retrying at max attempts', async () => {
  const store = new FakeStore();
  const provider = new FakeProvider();
  provider.error = new PushDeliveryError({ kind: 'transient', code: 'http-429', statusCode: 429 });
  store.items = [workItem({ attempts: 5 })];

  await processor(store, provider).processPending();

  assert.equal(store.completed[0].status, 'failed');
  assert.equal(store.completed[0].nextAttemptAt, null);
});

test('P7-DEL 4 - a 410 invalid subscription is deactivated, not retried', async () => {
  const store = new FakeStore();
  const provider = new FakeProvider();
  provider.error = new PushDeliveryError({
    kind: 'invalid-subscription',
    code: 'http-410',
    statusCode: 410,
  });
  const item = workItem();
  store.items = [item];

  const summary = await processor(store, provider).processPending();

  assert.deepEqual(summary, {
    claimed: 1,
    delivered: 0,
    failed: 0,
    expired: 1,
    deactivated: 1,
  });
  assert.deepEqual(store.deactivated, [
    { id: item.pushSubscriptionId, reason: 'http-410', now: NOW },
  ]);
  assert.equal(store.completed.length, 0);
});

test('P7-DEL 5 - malformed stored subscription data deactivates without sending', async () => {
  const store = new FakeStore();
  const provider = new FakeProvider();
  const item = workItem({
    subscriptionData: { keys: { p256dh: 'bad', auth: 'bad' } },
  });
  store.items = [item];

  const summary = await processor(store, provider).processPending();

  assert.equal(summary.deactivated, 1);
  assert.equal(provider.calls.length, 0);
  assert.equal(store.deactivated[0].reason, 'invalid-p256dh');
});

test('P7-DEL 6 - a non-deliverable signal is failed permanently without provider contact', async () => {
  const store = new FakeStore();
  const provider = new FakeProvider();
  store.items = [
    workItem({
      signalPayload: signalPayload({ decision: 'NO_TRADE' }),
    }),
  ];

  const summary = await processor(store, provider).processPending();

  assert.equal(summary.failed, 1);
  assert.equal(provider.calls.length, 0);
  assert.equal(store.completed[0].status, 'failed');
  assert.equal(store.completed[0].errorCode, 'invalid-signal');
  assert.equal(store.completed[0].nextAttemptAt, null);
});

test('P7-DEL 7 - configuration failures are retried without disabling the device', async () => {
  const store = new FakeStore();
  const provider = new FakeProvider();
  provider.error = new PushDeliveryError({
    kind: 'configuration',
    code: 'http-401',
    statusCode: 401,
  });
  store.items = [workItem({ attempts: 1 })];

  await processor(store, provider).processPending();

  assert.equal(store.deactivated.length, 0);
  assert.equal(store.completed[0].status, 'failed');
  assert.ok(store.completed[0].nextAttemptAt);
});

test('P7-DEL 8 - permanent 4xx failures are terminal', async () => {
  const store = new FakeStore();
  const provider = new FakeProvider();
  provider.error = new PushDeliveryError({ kind: 'permanent', code: 'http-4xx', statusCode: 400 });
  store.items = [workItem({ attempts: 1 })];

  await processor(store, provider).processPending();

  assert.equal(store.completed[0].status, 'failed');
  assert.equal(store.completed[0].nextAttemptAt, null);
});
