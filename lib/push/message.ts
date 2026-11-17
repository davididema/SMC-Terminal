/**
 * Builds the Web Push payload for a genuine engine signal.
 *
 * This module never evaluates candles and never invents a signal. It accepts
 * only a persisted LONG/SHORT engine output whose identity matches the stored
 * signal event. Manual notification-test events are rejected so they can never
 * reach a service worker as a genuine signal.
 */

import { getSymbolConfig } from '../deriv/symbols';
import { buildNotificationView } from '../ui/notification-view';
import type { SignalOutput } from '../signals/signal-engine';
import { NOTIFICATION_TEST_SIGNAL_ID_PREFIX } from '../notifications/test-signal';

export const PUSH_MESSAGE_TYPE = 'smc-signal' as const;
export const PUSH_MESSAGE_VERSION = 1 as const;

export interface PushMessageSignalInput {
  signalId: string;
  symbolId: string;
  timeframe: string;
  signal: SignalOutput;
  isTest?: boolean;
}

export interface PushMessagePayload {
  type: typeof PUSH_MESSAGE_TYPE;
  version: typeof PUSH_MESSAGE_VERSION;
  signalId: string;
  symbolId: string;
  timeframe: string;
  direction: 'LONG' | 'SHORT';
  title: string;
  body: string;
  url: string;
  tag: string;
  timestamp: number;
}

export class PushMessageError extends Error {
  public readonly code: 'not-generated' | 'test-event' | 'identity-mismatch';

  constructor(code: PushMessageError['code'], message: string) {
    super(message);
    this.name = 'PushMessageError';
    this.code = code;
  }
}

function dashboardUrl(symbolId: string, timeframe: string): string {
  const params = new URLSearchParams({ symbol: symbolId, timeframe });
  return `/dashboard?${params.toString()}`;
}

export function buildPushMessage(input: PushMessageSignalInput): PushMessagePayload {
  if (input.isTest === true || input.signalId.startsWith(NOTIFICATION_TEST_SIGNAL_ID_PREFIX)) {
    throw new PushMessageError('test-event', 'notification test events are not deliverable');
  }

  const { signal } = input;
  if (
    !signal ||
    (signal.decision !== 'LONG' && signal.decision !== 'SHORT')
  ) {
    throw new PushMessageError(
      'not-generated',
      'push delivery requires a genuine LONG/SHORT engine signal'
    );
  }
  if (signal.signalId !== input.signalId) {
    throw new PushMessageError(
      'identity-mismatch',
      'push signal identity does not match the stored signal event'
    );
  }

  const config = getSymbolConfig(input.symbolId);
  const view = buildNotificationView({
    signal,
    symbolId: input.symbolId,
    displayName: config?.displayName,
    timeframe: input.timeframe,
    decimals: config?.pipSize,
  });

  const timestamp =
    typeof signal.signalEpoch === 'number' && signal.signalEpoch > 0
      ? signal.signalEpoch
      : signal.timestamp;

  return {
    type: PUSH_MESSAGE_TYPE,
    version: PUSH_MESSAGE_VERSION,
    signalId: input.signalId,
    symbolId: input.symbolId,
    timeframe: input.timeframe,
    direction: signal.decision,
    title: view.title,
    body: view.body,
    url: dashboardUrl(input.symbolId, input.timeframe),
    tag: input.signalId,
    timestamp,
  };
}

/** Serialization shared by the provider and tests; never includes credentials. */
export function serializePushMessage(message: PushMessagePayload): string {
  return JSON.stringify(message);
}
