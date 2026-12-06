import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PUSH_MESSAGE_TYPE,
  PUSH_MESSAGE_VERSION,
  PushMessageError,
  buildPushMessage,
  serializePushMessage,
} from '../lib/push/message';
import { NOTIFICATION_TEST_SIGNAL_ID_PREFIX } from '../lib/notifications/test-signal';
import { signalPayload } from './push-fixtures';

const BASE = {
  signalId: 'EURUSD:1m:trigger-1:zone-1',
  symbolId: 'EURUSD',
  timeframe: '1m',
};

test('P7-MSG 1 - a genuine LONG signal builds a self-contained push payload', () => {
  const payload = buildPushMessage({ ...BASE, signal: signalPayload() });
  assert.equal(payload.type, PUSH_MESSAGE_TYPE);
  assert.equal(payload.version, PUSH_MESSAGE_VERSION);
  assert.equal(payload.direction, 'LONG');
  assert.equal(payload.signalId, BASE.signalId);
  assert.equal(payload.symbolId, 'EURUSD');
  assert.equal(payload.timeframe, '1m');
  assert.equal(payload.tag, BASE.signalId);
  assert.match(payload.title, /EUR\/USD/);
  assert.match(payload.title, /LONG/);
  assert.match(payload.body, /Entry/);
  assert.equal(payload.url, '/dashboard?symbol=EURUSD&timeframe=1m');
  assert.equal('isTest' in payload, false);
});

test('P7-MSG 2 - a genuine SHORT signal is label-correct', () => {
  const signal = signalPayload({ decision: 'SHORT', entry: 1.1, stopLoss: 1.12, takeProfit: 1.04 });
  const payload = buildPushMessage({ ...BASE, signal });
  assert.equal(payload.direction, 'SHORT');
  assert.match(payload.title, /SHORT/);
});

test('P7-MSG 3 - NO_TRADE is never deliverable', () => {
  assert.throws(
    () => buildPushMessage({ ...BASE, signal: signalPayload({ decision: 'NO_TRADE' }) }),
    (error: unknown) => error instanceof PushMessageError && error.code === 'not-generated'
  );
});

test('P7-MSG 4 - notification-test identities are rejected', () => {
  const testId = `${NOTIFICATION_TEST_SIGNAL_ID_PREFIX}:x`;
  assert.throws(
    () =>
      buildPushMessage({
        ...BASE,
        signalId: testId,
        signal: signalPayload({ signalId: testId }),
      }),
    (error: unknown) => error instanceof PushMessageError && error.code === 'test-event'
  );
  assert.throws(
    () => buildPushMessage({ ...BASE, signal: signalPayload(), isTest: true }),
    (error: unknown) => error instanceof PushMessageError && error.code === 'test-event'
  );
});

test('P7-MSG 5 - signal identity must match the stored event', () => {
  assert.throws(
    () =>
      buildPushMessage({
        ...BASE,
        signal: signalPayload({ signalId: 'EURUSD:1m:other:zone' }),
      }),
    (error: unknown) => error instanceof PushMessageError && error.code === 'identity-mismatch'
  );
});

test('P7-MSG 6 - serialized payload contains no test flag or credentials', () => {
  const serialized = serializePushMessage(buildPushMessage({ ...BASE, signal: signalPayload() }));
  assert.doesNotMatch(serialized, /isTest/i);
  assert.doesNotMatch(serialized, /private/i);
  assert.doesNotMatch(serialized, /p256dh|auth/i);
});
