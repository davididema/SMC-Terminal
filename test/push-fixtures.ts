import { randomUUID } from 'node:crypto';

import type { SignalOutput } from '../lib/signals/signal-engine';
import type { NormalizedPushSubscription } from '../lib/push/subscription';
import type { DeliveryWorkItem } from '../lib/push/delivery';

export function bytesKey(length: number, first = 0): string {
  const bytes = Buffer.alloc(length);
  if (length > 0) bytes[0] = first;
  for (let i = 1; i < length; i += 1) bytes[i] = i % 251;
  return bytes.toString('base64url');
}

export function validSubscription(
  endpoint = 'https://fcm.googleapis.com/fcm/send/abc123'
): NormalizedPushSubscription {
  return {
    endpoint,
    expirationTime: null,
    keys: {
      p256dh: bytesKey(65, 0x04),
      auth: bytesKey(16),
    },
  };
}

export function signalPayload(overrides: Partial<SignalOutput> = {}): SignalOutput {
  const timestamp = overrides.timestamp ?? 1_700_000_000;
  const signalId = overrides.signalId ?? 'EURUSD:1m:trigger-1:zone-1';
  return {
    decision: 'LONG',
    confidence: 72,
    setup: 'BOS',
    entry: 1.1,
    stopLoss: 1.09,
    takeProfit: 1.13,
    riskReward: 3,
    reason: 'fixture',
    timestamp,
    signalEpoch: timestamp,
    triggerId: 'trigger-1',
    signalId,
    ...overrides,
  };
}

export function workItem(overrides: Partial<DeliveryWorkItem> = {}): DeliveryWorkItem {
  const signalId = overrides.signalId ?? 'EURUSD:1m:trigger-1:zone-1';
  return {
    id: randomUUID(),
    userId: randomUUID(),
    signalEventId: randomUUID(),
    pushSubscriptionId: randomUUID(),
    status: 'processing',
    attempts: 1,
    claimToken: randomUUID(),
    claimExpiresAt: new Date('2026-01-01T00:05:00.000Z'),
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc123',
    subscriptionData: {
      keys: {
        p256dh: bytesKey(65, 0x04),
        auth: bytesKey(16),
      },
    },
    signalId,
    symbolId: 'EURUSD',
    timeframe: '1m',
    direction: 'LONG',
    signalPayload: signalPayload({ signalId }),
    detectedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}
