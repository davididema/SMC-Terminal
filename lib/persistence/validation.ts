/**
 * Pure validation and normalization for the Phase 4 persistence foundation.
 *
 * The persistence layer is server-only. This module is the trust boundary
 * between monitoring output and the database: it only accepts the existing
 * detector/engine event shape, requires the engine-authoritative identity, and
 * copies an explicit field allow-list into `signal_payload`. Extra properties
 * supplied by a caller are never persisted as trusted engine output.
 */

import { TIMEFRAMES, type Timeframe } from '../deriv/candles';
import { signalConfirmingEpoch } from '../notifications/detector';
import type { GeneratedSignalEvent } from '../notifications/types';
import type { SignalOutput } from '../signals/signal-engine';
import { signalPairKey } from '../signals/signal-history';

export type SignalDirection = 'LONG' | 'SHORT';
export type DeliveryStatus = 'pending' | 'processing' | 'delivered' | 'failed' | 'expired';

const TIMEFRAME_SET = new Set<string>(TIMEFRAMES);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type PersistenceValidationCode =
  | 'invalid-event'
  | 'test-event'
  | 'not-generated'
  | 'missing-identity'
  | 'identity-mismatch'
  | 'pair-mismatch'
  | 'invalid-pair'
  | 'invalid-epoch'
  | 'invalid-user-id'
  | 'invalid-uuid'
  | 'invalid-symbol'
  | 'invalid-timeframe'
  | 'invalid-endpoint'
  | 'invalid-json-object'
  | 'invalid-worker'
  | 'invalid-lease'
  | 'invalid-fencing-token'
  | 'invalid-ttl'
  | 'invalid-date'
  | 'invalid-error-code';

export class PersistenceValidationError extends Error {
  public readonly code: PersistenceValidationCode;

  constructor(code: PersistenceValidationCode, message: string) {
    super(message);
    this.name = 'PersistenceValidationError';
    this.code = code;
  }
}

export interface TrustedSignalEvent {
  signalId: string;
  symbolId: string;
  timeframe: Timeframe;
  direction: SignalDirection;
  signalPayload: SignalOutput;
  /** Market-event time derived from the confirming candle epoch. */
  detectedAt: Date;
}

function fail(code: PersistenceValidationCode, message: string): never {
  throw new PersistenceValidationError(code, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail('invalid-event', `${field} must be a non-empty string`);
  }
  return value;
}

export function assertUserId(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    fail('invalid-user-id', 'user_id must be a UUID');
  }
  return value;
}

export function assertUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    fail('invalid-uuid', `${field} must be a UUID`);
  }
  return value;
}

export function assertSymbolId(value: unknown): string {
  const symbol = assertNonEmptyString(value, 'symbol_id');
  if (symbol.includes(':')) {
    fail('invalid-symbol', 'symbol_id must not contain ":"');
  }
  return symbol;
}

export function assertTimeframe(value: unknown): Timeframe {
  if (typeof value !== 'string' || !TIMEFRAME_SET.has(value)) {
    fail('invalid-timeframe', `timeframe must be one of: ${TIMEFRAMES.join(', ')}`);
  }
  return value as Timeframe;
}

export function assertEndpoint(value: unknown): string {
  const endpoint = assertNonEmptyString(value, 'endpoint');
  if (!/^https:\/\//i.test(endpoint)) {
    fail('invalid-endpoint', 'endpoint must be an HTTPS URL');
  }
  return endpoint;
}

export function assertJsonObject(
  value: unknown,
  field: string
): Record<string, unknown> {
  if (!isRecord(value)) {
    fail('invalid-json-object', `${field} must be a JSON object`);
  }
  return value;
}

export function assertWorkerId(value: unknown): string {
  const workerId = assertNonEmptyString(value, 'worker_id');
  if (workerId.length > 200) {
    fail('invalid-worker', 'worker_id must be at most 200 characters');
  }
  return workerId;
}

export function assertLeaseKey(value: unknown): string {
  const leaseKey = assertNonEmptyString(value, 'lease_key');
  if (leaseKey.length > 200) {
    fail('invalid-lease', 'lease_key must be at most 200 characters');
  }
  return leaseKey;
}

export function assertFencingToken(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value <= 0
  ) {
    fail('invalid-fencing-token', 'fencingToken must be a positive safe integer');
  }
  return value;
}

export function assertTtlSeconds(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value <= 0
  ) {
    fail('invalid-ttl', 'ttlSeconds must be a positive integer');
  }
  return value;
}

export function assertDate(value: unknown, field: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    fail('invalid-date', `${field} must be a valid Date`);
  }
  return value;
}

export function assertOptionalDate(
  value: unknown,
  field: string
): Date | null {
  if (value === undefined || value === null) return null;
  return assertDate(value, field);
}

export function assertPositiveInteger(value: unknown, field: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value <= 0
  ) {
    fail('invalid-event', `${field} must be a positive safe integer`);
  }
  return value;
}

/** Bounded, non-sensitive provider failure code stored for operators. */
export function assertErrorCode(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value.length > 100 ||
    !/^[a-z0-9][a-z0-9._-]*$/i.test(value.trim())
  ) {
    fail('invalid-error-code', 'error code must be 1-100 safe characters');
  }
  return value.trim();
}

/** Allow-list copy of the engine output. Unknown/extraneous fields are dropped. */
export function copySignalPayload(signal: SignalOutput): SignalOutput {
  const payload: SignalOutput = {
    decision: signal.decision,
    confidence: signal.confidence,
    setup: signal.setup,
    entry: signal.entry,
    stopLoss: signal.stopLoss,
    takeProfit: signal.takeProfit,
    riskReward: signal.riskReward,
    reason: signal.reason,
    timestamp: signal.timestamp,
  };

  if (signal.signalEpoch !== undefined) payload.signalEpoch = signal.signalEpoch;
  if (signal.triggerId !== undefined) payload.triggerId = signal.triggerId;
  if (signal.signalId !== undefined) payload.signalId = signal.signalId;
  if (signal.confluenceBreakdown !== undefined) {
    payload.confluenceBreakdown = [...signal.confluenceBreakdown];
  }
  if (signal.rejectionReasons !== undefined) {
    payload.rejectionReasons = [...signal.rejectionReasons];
  }

  return payload;
}

/**
 * Accept only a detector/engine event that is internally consistent with the
 * monitoring pipeline. This is NOT a second signal-generation system: it never
 * evaluates candles or changes a decision; it only validates and normalizes the
 * event the existing detector accepted.
 */
export function normalizeSignalEvent(event: GeneratedSignalEvent): TrustedSignalEvent {
  if (!event || typeof event !== 'object') {
    fail('invalid-event', 'signal event must be an object');
  }
  if (event.isTest === true) {
    fail('test-event', 'manual notification tests are not persistable signal events');
  }

  const signal = event.signal;
  if (
    !signal ||
    typeof signal !== 'object' ||
    (signal.decision !== 'LONG' && signal.decision !== 'SHORT')
  ) {
    fail('not-generated', 'signal event must carry a genuine LONG/SHORT engine output');
  }

  const signalId = assertNonEmptyString(event.signalId, 'signalId');
  if (signal.signalId !== signalId) {
    fail('identity-mismatch', 'event signalId must match the engine signalId');
  }

  const symbolId = assertSymbolId(event.symbolId);
  const timeframe = assertTimeframe(event.timeframe);
  const expectedPairKey = signalPairKey(symbolId, timeframe);

  if (event.pairKey !== expectedPairKey) {
    fail('pair-mismatch', 'event pairKey must match symbolId and timeframe');
  }
  if (!signalId.startsWith(`${expectedPairKey}:`)) {
    fail('invalid-pair', 'signalId must start with the event pair');
  }

  const epoch = signalConfirmingEpoch(signal);
  if (epoch === null || !Number.isInteger(epoch) || epoch <= 0) {
    fail('invalid-epoch', 'signal must have a positive integer confirming epoch');
  }
  if (signal.timestamp !== epoch) {
    fail('invalid-epoch', 'signal timestamp must equal the confirming epoch');
  }

  const direction = signal.decision;
  const signalPayload = copySignalPayload(signal);
  if (signalPayload.signalId !== signalId || signalPayload.decision !== direction) {
    fail('identity-mismatch', 'signal payload identity/direction is inconsistent');
  }

  return {
    signalId,
    symbolId,
    timeframe,
    direction,
    signalPayload,
    detectedAt: new Date(epoch * 1000),
  };
}

export function assertDeliveryStatus(value: unknown): DeliveryStatus {
  if (
    value !== 'pending' &&
    value !== 'processing' &&
    value !== 'delivered' &&
    value !== 'failed' &&
    value !== 'expired'
  ) {
    fail('invalid-event', 'invalid notification delivery status');
  }
  return value;
}
