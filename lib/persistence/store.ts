/**
 * Phase 4 durable persistence store (server-only).
 *
 * The store is intentionally a thin, testable boundary over PostgreSQL. It does
 * not evaluate signals, subscribe to market data, send Web Push, or run a
 * worker. It only persists/retrieves the records the later phases need.
 *
 * `MonitoringCore` and `LiveAcquisitionAdapter` remain the source of monitoring
 * and signal evaluation behaviour; callers pass their accepted
 * `GeneratedSignalEvent` to `insertSignalEvent`.
 */

import '../server-only';

import { Pool, type PoolClient, type QueryResultRow } from 'pg';

import type { GeneratedSignalEvent } from '../notifications/types';
import type { SignalOutput } from '../signals/signal-engine';
import type { Timeframe } from '../deriv/candles';
import {
  PersistenceValidationError,
  assertDate,
  assertEndpoint,
  assertErrorCode,
  assertFencingToken,
  assertJsonObject,
  assertLeaseKey,
  assertOptionalDate,
  assertPositiveInteger,
  assertSymbolId,
  assertTimeframe,
  assertTtlSeconds,
  assertUuid,
  assertUserId,
  assertWorkerId,
  normalizeSignalEvent,
  type DeliveryStatus,
} from './validation';

/**
 * Thrown when a worker tries to perform an owner-only write without a current
 * lease owner/fencing-token match. No checkpoint data is written.
 */
export class LeaseOwnershipError extends Error {
  constructor(leaseKey: string) {
    super(`worker does not own an active lease for "${leaseKey}"`);
    this.name = 'LeaseOwnershipError';
  }
}

export interface SignalEventRecord {
  id: string;
  signalId: string;
  symbolId: string;
  timeframe: Timeframe;
  direction: 'LONG' | 'SHORT';
  signalPayload: SignalOutput;
  detectedAt: Date;
  createdAt: Date;
}

export interface InsertSignalEventResult {
  /** True on first insertion, false when the unique signal identity already existed. */
  inserted: boolean;
  event: SignalEventRecord;
}

export interface MonitoredPairInput {
  userId: string;
  symbolId: string;
  timeframe: Timeframe;
  enabled?: boolean;
}

export interface MonitoredPairRecord {
  id: string;
  userId: string;
  symbolId: string;
  timeframe: Timeframe;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface PushSubscriptionInput {
  userId: string;
  endpoint: string;
  subscriptionData: Record<string, unknown>;
}

export interface PushSubscriptionRecord {
  id: string;
  userId: string;
  endpoint: string;
  subscriptionData: Record<string, unknown>;
  disabledAt: Date | null;
  disabledReason: string | null;
  lastFailureAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DeliveryTarget {
  userId: string;
  pushSubscriptionId: string;
}

export interface NotificationDeliveryRecord {
  id: string;
  userId: string;
  signalEventId: string;
  pushSubscriptionId: string;
  status: DeliveryStatus;
  attempts: number;
  lastAttemptAt: Date | null;
  deliveredAt: Date | null;
  nextAttemptAt: Date | null;
  lastErrorCode: string | null;
  lastErrorAt: Date | null;
  claimToken: string | null;
  claimExpiresAt: Date | null;
  createdAt: Date;
}

export interface ClaimNotificationDeliveriesInput {
  limit: number;
  maxAttempts: number;
  claimTtlSeconds: number;
  now?: Date;
}

export interface ClaimedNotificationDelivery {
  id: string;
  userId: string;
  signalEventId: string;
  pushSubscriptionId: string;
  status: string;
  attempts: number;
  claimToken: string;
  claimExpiresAt: Date;
  endpoint: string;
  subscriptionData: Record<string, unknown>;
  signalId: string;
  symbolId: string;
  timeframe: Timeframe;
  direction: 'LONG' | 'SHORT';
  signalPayload: SignalOutput;
  detectedAt: Date;
}

export type DeliveryCompletionStatus = 'delivered' | 'failed' | 'expired';

export interface CompleteNotificationDeliveryInput {
  deliveryId: string;
  claimToken: string;
  status: DeliveryCompletionStatus;
  errorCode?: string | null;
  nextAttemptAt?: Date | null;
  now?: Date;
}

export interface AcquireLeaseInput {
  workerId: string;
  leaseKey: string;
  ttlSeconds: number;
  now?: Date;
}

export interface HeartbeatLeaseInput extends AcquireLeaseInput {
  fencingToken: number;
}

export interface WorkerLeaseRecord {
  id: string;
  workerId: string;
  leaseKey: string;
  acquiredAt: Date;
  expiresAt: Date;
  heartbeatAt: Date;
  /** Issued on every successful acquisition; stale workers must not reuse it. */
  fencingToken: number;
}

export interface CheckpointInput {
  leaseKey: string;
  symbolId: string;
  timeframe: Timeframe;
  checkpointData: Record<string, unknown>;
  workerId: string;
  fencingToken: number;
  now?: Date;
}

export interface WorkerCheckpointRecord {
  id: string;
  leaseKey: string;
  symbolId: string;
  timeframe: Timeframe;
  checkpointData: Record<string, unknown>;
  updatedAt: Date;
}

interface SignalEventRow extends QueryResultRow {
  id: string;
  signal_id: string;
  symbol_id: string;
  timeframe: Timeframe;
  direction: 'LONG' | 'SHORT';
  signal_payload: SignalOutput;
  detected_at: Date;
  created_at: Date;
}

interface SignalEventInsertRow extends SignalEventRow {
  inserted: boolean;
}

interface MonitoredPairRow extends QueryResultRow {
  id: string;
  user_id: string;
  symbol_id: string;
  timeframe: Timeframe;
  enabled: boolean;
  created_at: Date;
  updated_at: Date;
}

interface PushSubscriptionRow extends QueryResultRow {
  id: string;
  user_id: string;
  endpoint: string;
  subscription_data: Record<string, unknown>;
  disabled_at: Date | null;
  disabled_reason: string | null;
  last_failure_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface NotificationDeliveryRow extends QueryResultRow {
  id: string;
  user_id: string;
  signal_event_id: string;
  push_subscription_id: string;
  status: DeliveryStatus;
  attempts: number;
  last_attempt_at: Date | null;
  delivered_at: Date | null;
  next_attempt_at: Date | null;
  last_error_code: string | null;
  last_error_at: Date | null;
  claim_token: string | null;
  claim_expires_at: Date | null;
  created_at: Date;
}

interface NotificationDeliveryInsertRow extends NotificationDeliveryRow {
  inserted: boolean;
}

interface ClaimedNotificationDeliveryRow extends NotificationDeliveryRow {
  claim_token: string;
  claim_expires_at: Date;
  endpoint: string;
  subscription_data: Record<string, unknown>;
  signal_id: string;
  symbol_id: string;
  timeframe: Timeframe;
  direction: 'LONG' | 'SHORT';
  signal_payload: SignalOutput;
  detected_at: Date;
}

interface WorkerLeaseRow extends QueryResultRow {
  id: string;
  worker_id: string;
  lease_key: string;
  acquired_at: Date;
  expires_at: Date;
  heartbeat_at: Date;
  fencing_token: string | number;
}

interface WorkerCheckpointRow extends QueryResultRow {
  id: string;
  lease_key: string;
  symbol_id: string;
  timeframe: Timeframe;
  checkpoint_data: Record<string, unknown>;
  updated_at: Date;
}

function mapSignalEvent(row: SignalEventRow): SignalEventRecord {
  return {
    id: row.id,
    signalId: row.signal_id,
    symbolId: row.symbol_id,
    timeframe: row.timeframe,
    direction: row.direction,
    signalPayload: row.signal_payload,
    detectedAt: row.detected_at,
    createdAt: row.created_at,
  };
}

function mapMonitoredPair(row: MonitoredPairRow): MonitoredPairRecord {
  return {
    id: row.id,
    userId: row.user_id,
    symbolId: row.symbol_id,
    timeframe: row.timeframe,
    enabled: row.enabled,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapPushSubscription(row: PushSubscriptionRow): PushSubscriptionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    endpoint: row.endpoint,
    subscriptionData: row.subscription_data,
    disabledAt: row.disabled_at,
    disabledReason: row.disabled_reason,
    lastFailureAt: row.last_failure_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapDelivery(row: NotificationDeliveryRow): NotificationDeliveryRecord {
  return {
    id: row.id,
    userId: row.user_id,
    signalEventId: row.signal_event_id,
    pushSubscriptionId: row.push_subscription_id,
    status: row.status,
    attempts: row.attempts,
    lastAttemptAt: row.last_attempt_at,
    deliveredAt: row.delivered_at,
    nextAttemptAt: row.next_attempt_at,
    lastErrorCode: row.last_error_code,
    lastErrorAt: row.last_error_at,
    claimToken: row.claim_token,
    claimExpiresAt: row.claim_expires_at,
    createdAt: row.created_at,
  };
}

function mapClaimedDelivery(
  row: ClaimedNotificationDeliveryRow
): ClaimedNotificationDelivery {
  return {
    id: row.id,
    userId: row.user_id,
    signalEventId: row.signal_event_id,
    pushSubscriptionId: row.push_subscription_id,
    status: row.status,
    attempts: row.attempts,
    claimToken: row.claim_token,
    claimExpiresAt: row.claim_expires_at,
    endpoint: row.endpoint,
    subscriptionData: row.subscription_data,
    signalId: row.signal_id,
    symbolId: row.symbol_id,
    timeframe: row.timeframe,
    direction: row.direction,
    signalPayload: row.signal_payload,
    detectedAt: row.detected_at,
  };
}

function mapLease(row: WorkerLeaseRow): WorkerLeaseRecord {
  return {
    id: row.id,
    workerId: row.worker_id,
    leaseKey: row.lease_key,
    acquiredAt: row.acquired_at,
    expiresAt: row.expires_at,
    heartbeatAt: row.heartbeat_at,
    fencingToken: Number(row.fencing_token),
  };
}

function mapCheckpoint(row: WorkerCheckpointRow): WorkerCheckpointRecord {
  return {
    id: row.id,
    leaseKey: row.lease_key,
    symbolId: row.symbol_id,
    timeframe: row.timeframe,
    checkpointData: row.checkpoint_data,
    updatedAt: row.updated_at,
  };
}

function expiryFor(now: Date, ttlSeconds: number): Date {
  return new Date(now.getTime() + ttlSeconds * 1000);
}

export class PersistenceStore {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  public static fromConnectionString(connectionString: string): PersistenceStore {
    return new PersistenceStore(new Pool({ connectionString }));
  }

  public static fromEnv(env: NodeJS.ProcessEnv = process.env): PersistenceStore {
    const url = env.DATABASE_URL;
    if (typeof url !== 'string' || url.trim().length === 0) {
      throw new Error('DATABASE_URL is required for durable persistence');
    }
    return PersistenceStore.fromConnectionString(url);
  }

  public async close(): Promise<void> {
    await this.pool.end();
  }

  public async ping(): Promise<void> {
    await this.pool.query('select 1');
  }

  /** Run a callback in a single PostgreSQL transaction. */
  public async withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      const result = await fn(client);
      await client.query('commit');
      return result;
    } catch (error) {
      try {
        await client.query('rollback');
      } catch {
        // Preserve the original failure; the connection is released below.
      }
      throw error;
    } finally {
      client.release();
    }
  }

  // ---------------------------------------------------------------------
  // Signal events
  // ---------------------------------------------------------------------

  /**
   * Idempotently store one accepted engine signal. The unique engine identity
   * (`signal_id`) is the deduplication key; a duplicate returns the existing
   * row with `inserted: false`. Invalid or non-engine payloads are rejected
   * before any SQL is sent.
   */
  public async insertSignalEvent(
    event: GeneratedSignalEvent,
    client?: PoolClient
  ): Promise<InsertSignalEventResult> {
    const trusted = normalizeSignalEvent(event);
    const db = client ?? this.pool;
    const result = await db.query<SignalEventInsertRow>(
      `with inserted as (
         insert into public.signal_events
           (signal_id, symbol_id, timeframe, direction, signal_payload, detected_at)
         values ($1, $2, $3, $4, $5::jsonb, $6)
         on conflict (signal_id) do nothing
         returning id, signal_id, symbol_id, timeframe, direction,
                   signal_payload, detected_at, created_at
       )
       select true as inserted, id, signal_id, symbol_id, timeframe, direction,
              signal_payload, detected_at, created_at
       from inserted
       union all
       select false as inserted, e.id, e.signal_id, e.symbol_id, e.timeframe,
              e.direction, e.signal_payload, e.detected_at, e.created_at
       from public.signal_events e
       where e.signal_id = $1
         and not exists (select 1 from inserted)
       limit 1`,
      [
        trusted.signalId,
        trusted.symbolId,
        trusted.timeframe,
        trusted.direction,
        JSON.stringify(trusted.signalPayload),
        trusted.detectedAt,
      ]
    );

    const row = result.rows[0];
    if (!row) {
      throw new Error(`signal event insert returned no row for ${trusted.signalId}`);
    }

    if (
      row.symbol_id !== trusted.symbolId ||
      row.timeframe !== trusted.timeframe ||
      row.direction !== trusted.direction
    ) {
      throw new PersistenceValidationError(
        'identity-mismatch',
        `existing signal identity has conflicting pair/direction: ${trusted.signalId}`
      );
    }

    return { inserted: row.inserted, event: mapSignalEvent(row) };
  }

  // ---------------------------------------------------------------------
  // User monitoring configuration
  // ---------------------------------------------------------------------

  public async upsertMonitoredPair(
    input: MonitoredPairInput,
    client?: PoolClient
  ): Promise<MonitoredPairRecord> {
    const userId = assertUserId(input.userId);
    const symbolId = assertSymbolId(input.symbolId);
    const timeframe = assertTimeframe(input.timeframe);
    const enabled = input.enabled ?? true;
    if (typeof enabled !== 'boolean') {
      throw new PersistenceValidationError('invalid-event', 'enabled must be a boolean');
    }

    const db = client ?? this.pool;
    const result = await db.query<MonitoredPairRow>(
      `insert into public.monitored_pairs (user_id, symbol_id, timeframe, enabled)
       values ($1, $2, $3, $4)
       on conflict (user_id, symbol_id, timeframe)
       do update set enabled = excluded.enabled
       returning id, user_id, symbol_id, timeframe, enabled, created_at, updated_at`,
      [userId, symbolId, timeframe, enabled]
    );

    return mapMonitoredPair(result.rows[0]);
  }

  public async listMonitoredPairs(
    userId: string,
    options: { enabledOnly?: boolean; client?: PoolClient } = {}
  ): Promise<MonitoredPairRecord[]> {
    const id = assertUserId(userId);
    const db = options.client ?? this.pool;
    const result = await db.query<MonitoredPairRow>(
      `select id, user_id, symbol_id, timeframe, enabled, created_at, updated_at
       from public.monitored_pairs
       where user_id = $1
         and ($2::boolean = false or enabled = true)
       order by created_at, id`,
      [id, options.enabledOnly === true]
    );
    return result.rows.map(mapMonitoredPair);
  }

  /**
   * Worker entry point: every enabled pair across all users, in a stable order.
   *
   * This intentionally does not take a user id. It is server-only and exists so
   * the future background worker can load its monitoring workload efficiently;
   * browser code must never call it.
   */
  public async listEnabledMonitoredPairs(
    client?: PoolClient
  ): Promise<MonitoredPairRecord[]> {
    const db = client ?? this.pool;
    const result = await db.query<MonitoredPairRow>(
      `select id, user_id, symbol_id, timeframe, enabled, created_at, updated_at
       from public.monitored_pairs
       where enabled = true
       order by symbol_id, timeframe, user_id, id`
    );
    return result.rows.map(mapMonitoredPair);
  }

  public async setMonitoredPairEnabled(
    userId: string,
    monitoredPairId: string,
    enabled: boolean,
    client?: PoolClient
  ): Promise<MonitoredPairRecord | null> {
    const id = assertUserId(userId);
    const pairId = assertUuid(monitoredPairId, 'monitored_pair_id');
    if (typeof enabled !== 'boolean') {
      throw new PersistenceValidationError('invalid-event', 'enabled must be a boolean');
    }

    const db = client ?? this.pool;
    const result = await db.query<MonitoredPairRow>(
      `update public.monitored_pairs
       set enabled = $3
       where id = $1 and user_id = $2
       returning id, user_id, symbol_id, timeframe, enabled, created_at, updated_at`,
      [pairId, id, enabled]
    );
    return result.rows[0] ? mapMonitoredPair(result.rows[0]) : null;
  }

  public async deleteMonitoredPair(
    userId: string,
    monitoredPairId: string,
    client?: PoolClient
  ): Promise<boolean> {
    const id = assertUserId(userId);
    const pairId = assertUuid(monitoredPairId, 'monitored_pair_id');
    const db = client ?? this.pool;
    const result = await db.query(
      `delete from public.monitored_pairs where id = $1 and user_id = $2 returning id`,
      [pairId, id]
    );
    return (result.rowCount ?? 0) > 0;
  }

  // ---------------------------------------------------------------------
  // Push subscriptions
  // ---------------------------------------------------------------------

  public async upsertPushSubscription(
    input: PushSubscriptionInput,
    client?: PoolClient
  ): Promise<PushSubscriptionRecord> {
    const userId = assertUserId(input.userId);
    const endpoint = assertEndpoint(input.endpoint);
    const subscriptionData = assertJsonObject(input.subscriptionData, 'subscription_data');

    const db = client ?? this.pool;
    const result = await db.query<PushSubscriptionRow>(
      `insert into public.push_subscriptions (user_id, endpoint, subscription_data)
       values ($1, $2, $3::jsonb)
       on conflict (endpoint)
       do update set subscription_data = excluded.subscription_data,
                     disabled_at = null,
                     disabled_reason = null,
                     last_failure_at = null
       where public.push_subscriptions.user_id = excluded.user_id
       returning id, user_id, endpoint, subscription_data, disabled_at,
                 disabled_reason, last_failure_at, created_at, updated_at`,
      [userId, endpoint, JSON.stringify(subscriptionData)]
    );

    const row = result.rows[0];
    if (!row) {
      throw new PersistenceValidationError(
        'identity-mismatch',
        'push endpoint is already registered to a different user'
      );
    }
    return mapPushSubscription(row);
  }

  public async listPushSubscriptions(
    userId: string,
    client?: PoolClient
  ): Promise<PushSubscriptionRecord[]> {
    const id = assertUserId(userId);
    const db = client ?? this.pool;
    const result = await db.query<PushSubscriptionRow>(
      `select id, user_id, endpoint, subscription_data, disabled_at,
              disabled_reason, last_failure_at, created_at, updated_at
       from public.push_subscriptions
       where user_id = $1
         and disabled_at is null
       order by created_at, id`,
      [id]
    );
    return result.rows.map(mapPushSubscription);
  }

  public async deletePushSubscription(
    userId: string,
    subscriptionId: string,
    client?: PoolClient
  ): Promise<boolean> {
    const id = assertUserId(userId);
    const subId = assertUuid(subscriptionId, 'push_subscription_id');
    const db = client ?? this.pool;
    const result = await db.query(
      `delete from public.push_subscriptions where id = $1 and user_id = $2 returning id`,
      [subId, id]
    );
    return (result.rowCount ?? 0) > 0;
  }

  public async deletePushSubscriptionByEndpoint(
    userId: string,
    endpoint: string,
    client?: PoolClient
  ): Promise<boolean> {
    const id = assertUserId(userId);
    const target = assertEndpoint(endpoint);
    const db = client ?? this.pool;
    const result = await db.query(
      `delete from public.push_subscriptions
       where endpoint = $1 and user_id = $2
       returning id`,
      [target, id]
    );
    return (result.rowCount ?? 0) > 0;
  }

  /**
   * Permanently invalid endpoints are disabled rather than deleted so audit
   * history is preserved. Every non-delivered delivery for that subscription is
   * expired in the same transaction; an in-flight worker claim then fails its
   * token check on completion.
   */
  public async deactivatePushSubscription(
    subscriptionId: string,
    reasonCode: string,
    now: Date = new Date(),
    client?: PoolClient
  ): Promise<boolean> {
    const subId = assertUuid(subscriptionId, 'push_subscription_id');
    const reason = assertErrorCode(reasonCode);
    const at = assertDate(now, 'now');

    const deactivate = async (db: PoolClient): Promise<boolean> => {
      const disabled = await db.query(
        `update public.push_subscriptions
         set disabled_at = $2,
             disabled_reason = $3,
             last_failure_at = $2
         where id = $1
           and disabled_at is null
         returning id`,
        [subId, at, reason]
      );
      if ((disabled.rowCount ?? 0) === 0) return false;

      await db.query(
        `update public.notification_deliveries
         set status = 'expired',
             delivered_at = null,
             next_attempt_at = null,
             last_error_code = $2,
             last_error_at = $3,
             claim_token = null,
             claim_expires_at = null
         where push_subscription_id = $1
           and status in ('pending', 'processing', 'failed')`,
        [subId, reason, at]
      );
      return true;
    };

    if (client) return deactivate(client);
    return this.withTransaction(deactivate);
  }

  // ---------------------------------------------------------------------
  // Notification deliveries
  // ---------------------------------------------------------------------

  /**
   * Create idempotent delivery rows for one signal event and a set of
   * subscriptions. The whole batch runs in one transaction; any invalid target
   * rolls the batch back. Existing `(signal_event_id, push_subscription_id)`
   * pairs are returned without duplication.
   */
  public async createNotificationDeliveries(
    signalEventId: string,
    targets: readonly DeliveryTarget[],
    client?: PoolClient
  ): Promise<NotificationDeliveryRecord[]> {
    const eventId = assertUuid(signalEventId, 'signal_event_id');
    const normalized = new Map<string, DeliveryTarget>();
    for (const target of targets) {
      const userId = assertUserId(target.userId);
      const subscriptionId = assertUuid(
        target.pushSubscriptionId,
        'push_subscription_id'
      );
      normalized.set(`${userId}:${subscriptionId}`, {
        userId,
        pushSubscriptionId: subscriptionId,
      });
    }

    if (client) {
      return this.createDeliveriesOn(client, eventId, [...normalized.values()]);
    }
    return this.withTransaction((tx) =>
      this.createDeliveriesOn(tx, eventId, [...normalized.values()])
    );
  }

  private async createDeliveriesOn(
    db: PoolClient,
    signalEventId: string,
    targets: readonly DeliveryTarget[]
  ): Promise<NotificationDeliveryRecord[]> {
    const rows: NotificationDeliveryRecord[] = [];
    for (const target of targets) {
      const result = await db.query<NotificationDeliveryInsertRow>(
        `with inserted as (
           insert into public.notification_deliveries
             (user_id, signal_event_id, push_subscription_id)
           values ($1, $2, $3)
           on conflict (signal_event_id, push_subscription_id) do nothing
           returning id, user_id, signal_event_id, push_subscription_id,
                     status, attempts, last_attempt_at, delivered_at,
                     next_attempt_at, last_error_code, last_error_at,
                     claim_token, claim_expires_at, created_at
         )
         select true as inserted, id, user_id, signal_event_id,
                push_subscription_id, status, attempts, last_attempt_at,
                delivered_at, next_attempt_at, last_error_code, last_error_at,
                claim_token, claim_expires_at, created_at
         from inserted
         union all
         select false as inserted, d.id, d.user_id, d.signal_event_id,
                d.push_subscription_id, d.status, d.attempts,
                d.last_attempt_at, d.delivered_at, d.next_attempt_at,
                d.last_error_code, d.last_error_at, d.claim_token,
                d.claim_expires_at, d.created_at
         from public.notification_deliveries d
         where d.signal_event_id = $2
           and d.push_subscription_id = $3
           and not exists (select 1 from inserted)
         limit 1`,
        [target.userId, signalEventId, target.pushSubscriptionId]
      );

      const row = result.rows[0];
      if (!row) {
        throw new Error(
          `notification delivery upsert returned no row for ${target.pushSubscriptionId}`
        );
      }
      if (row.user_id !== target.userId) {
        throw new PersistenceValidationError(
          'identity-mismatch',
          `existing delivery belongs to a different user: ${target.pushSubscriptionId}`
        );
      }
      rows.push(mapDelivery(row));
    }
    return rows;
  }

  public async listNotificationDeliveries(
    userId: string,
    options: { signalEventId?: string; client?: PoolClient } = {}
  ): Promise<NotificationDeliveryRecord[]> {
    const id = assertUserId(userId);
    const eventId = options.signalEventId
      ? assertUuid(options.signalEventId, 'signal_event_id')
      : null;
    const db = options.client ?? this.pool;
    const result = await db.query<NotificationDeliveryRow>(
      `select id, user_id, signal_event_id, push_subscription_id, status,
              attempts, last_attempt_at, delivered_at, next_attempt_at,
              last_error_code, last_error_at, claim_token, claim_expires_at,
              created_at
       from public.notification_deliveries
       where user_id = $1
         and ($2::uuid is null or signal_event_id = $2)
       order by created_at, id`,
      [id, eventId]
    );
    return result.rows.map(mapDelivery);
  }

  public async markDeliveryDelivered(
    deliveryId: string,
    client?: PoolClient
  ): Promise<NotificationDeliveryRecord | null> {
    const id = assertUuid(deliveryId, 'delivery_id');
    const db = client ?? this.pool;
    const result = await db.query<NotificationDeliveryRow>(
      `update public.notification_deliveries
       set status = 'delivered',
           attempts = attempts + 1,
           last_attempt_at = now(),
           delivered_at = now(),
           next_attempt_at = null,
           last_error_code = null,
           last_error_at = null,
           claim_token = null,
           claim_expires_at = null
       where id = $1
         and status in ('pending', 'processing', 'failed')
       returning id, user_id, signal_event_id, push_subscription_id, status,
                 attempts, last_attempt_at, delivered_at, next_attempt_at,
                 last_error_code, last_error_at, claim_token, claim_expires_at,
                 created_at`,
      [id]
    );
    return result.rows[0] ? mapDelivery(result.rows[0]) : null;
  }

  /**
   * Claim due deliveries for one worker pass. Rows are locked with
   * `FOR UPDATE SKIP LOCKED` and receive a fresh UUID fencing token and a short
   * claim deadline. Expired `processing` claims from crashed workers become
   * claimable again. Disabled subscriptions are never claimed.
   */
  public async claimNotificationDeliveries(
    input: ClaimNotificationDeliveriesInput,
    client?: PoolClient
  ): Promise<ClaimedNotificationDelivery[]> {
    const limit = assertPositiveInteger(input.limit, 'limit');
    const maxAttempts = assertPositiveInteger(input.maxAttempts, 'maxAttempts');
    const claimTtlSeconds = assertTtlSeconds(input.claimTtlSeconds);
    const now = assertDate(input.now ?? new Date(), 'now');
    const claimExpiresAt = expiryFor(now, claimTtlSeconds);
    const db = client ?? this.pool;

    const result = await db.query<ClaimedNotificationDeliveryRow>(
      `with due as (
         select delivery.id
         from public.notification_deliveries delivery
         join public.push_subscriptions subscription
           on subscription.id = delivery.push_subscription_id
          and subscription.user_id = delivery.user_id
         where subscription.disabled_at is null
           and delivery.attempts < $2
           and (
             (
               delivery.status in ('pending', 'failed')
               and coalesce(delivery.next_attempt_at, delivery.created_at) <= $4
             )
             or (
               delivery.status = 'processing'
               and delivery.claim_expires_at is not null
               and delivery.claim_expires_at <= $4
             )
           )
         order by delivery.created_at, delivery.id
         limit $1
         for update of delivery skip locked
       ),
       claimed as (
         update public.notification_deliveries delivery
         set status = 'processing',
             attempts = delivery.attempts + 1,
             last_attempt_at = $4,
             next_attempt_at = null,
             claim_token = gen_random_uuid(),
             claim_expires_at = $3
         from due
         where delivery.id = due.id
         returning delivery.id, delivery.user_id, delivery.signal_event_id,
                   delivery.push_subscription_id, delivery.status,
                   delivery.attempts, delivery.last_attempt_at,
                   delivery.delivered_at, delivery.next_attempt_at,
                   delivery.last_error_code, delivery.last_error_at,
                   delivery.claim_token, delivery.claim_expires_at,
                   delivery.created_at
       )
       select claimed.id, claimed.user_id, claimed.signal_event_id,
              claimed.push_subscription_id, claimed.status, claimed.attempts,
              claimed.last_attempt_at, claimed.delivered_at,
              claimed.next_attempt_at, claimed.last_error_code,
              claimed.last_error_at, claimed.claim_token,
              claimed.claim_expires_at, claimed.created_at,
              subscription.endpoint, subscription.subscription_data,
              event.signal_id, event.symbol_id, event.timeframe,
              event.direction, event.signal_payload, event.detected_at
       from claimed
       join public.push_subscriptions subscription
         on subscription.id = claimed.push_subscription_id
        and subscription.user_id = claimed.user_id
       join public.signal_events event
         on event.id = claimed.signal_event_id
       order by claimed.created_at, claimed.id`,
      [limit, maxAttempts, claimExpiresAt, now]
    );

    return result.rows.map(mapClaimedDelivery);
  }

  /**
   * Complete a claimed delivery only when the caller still holds the current
   * claim token. A stale worker whose claim expired and was re-claimed gets no
   * row back, so it cannot overwrite the newer attempt's outcome.
   */
  public async completeNotificationDelivery(
    input: CompleteNotificationDeliveryInput,
    client?: PoolClient
  ): Promise<NotificationDeliveryRecord | null> {
    const deliveryId = assertUuid(input.deliveryId, 'delivery_id');
    const claimToken = assertUuid(input.claimToken, 'claim_token');
    if (
      input.status !== 'delivered' &&
      input.status !== 'failed' &&
      input.status !== 'expired'
    ) {
      throw new PersistenceValidationError(
        'invalid-event',
        'delivery completion status must be delivered, failed, or expired'
      );
    }
    const errorCode =
      input.errorCode === undefined || input.errorCode === null
        ? null
        : assertErrorCode(input.errorCode);
    const nextAttemptAt = assertOptionalDate(
      input.nextAttemptAt,
      'next_attempt_at'
    );
    const now = assertDate(input.now ?? new Date(), 'now');
    const db = client ?? this.pool;

    const result = await db.query<NotificationDeliveryRow>(
      `update public.notification_deliveries
       set status = $3,
           delivered_at = case when $3 = 'delivered' then $4::timestamptz else null end,
           next_attempt_at = case when $3 = 'delivered' then null else $6::timestamptz end,
           last_error_code = case when $3 = 'delivered' then null else $5 end,
           last_error_at = case when $3 = 'delivered' then null else $4::timestamptz end,
           claim_token = null,
           claim_expires_at = null
       where id = $1
         and claim_token = $2
         and status = 'processing'
       returning id, user_id, signal_event_id, push_subscription_id, status,
                 attempts, last_attempt_at, delivered_at, next_attempt_at,
                 last_error_code, last_error_at, claim_token, claim_expires_at,
                 created_at`,
      [deliveryId, claimToken, input.status, now, errorCode, nextAttemptAt]
    );
    return result.rows[0] ? mapDelivery(result.rows[0]) : null;
  }

  // ---------------------------------------------------------------------
  // Worker leases
  // ---------------------------------------------------------------------

  /**
   * Atomically acquire a lease. A single INSERT ... ON CONFLICT statement makes
   * this safe under concurrent attempts: the conflict update only succeeds when
   * the existing lease is expired or owned by the same worker. An unexpired
   * lease owned by another worker returns `null`.
   *
   * Every successful acquisition receives a new fencing token from the database
   * sequence. Callers must present that token for heartbeat, checkpoint, and
   * release operations; older tokens stop working immediately after takeover.
   */
  public async acquireLease(
    input: AcquireLeaseInput,
    client?: PoolClient
  ): Promise<WorkerLeaseRecord | null> {
    const workerId = assertWorkerId(input.workerId);
    const leaseKey = assertLeaseKey(input.leaseKey);
    const ttlSeconds = assertTtlSeconds(input.ttlSeconds);
    const now = assertDate(input.now ?? new Date(), 'now');
    const expiresAt = expiryFor(now, ttlSeconds);
    const db = client ?? this.pool;

    const result = await db.query<WorkerLeaseRow>(
      `insert into public.worker_leases as lease
         (worker_id, lease_key, acquired_at, expires_at, heartbeat_at)
       values ($1, $2, $3, $4, $3)
       on conflict (lease_key) do update
         set worker_id = excluded.worker_id,
             acquired_at = excluded.acquired_at,
             expires_at = excluded.expires_at,
             heartbeat_at = excluded.heartbeat_at,
             fencing_token = nextval('public.worker_lease_fencing_seq')
         where lease.expires_at <= excluded.acquired_at
            or lease.worker_id = excluded.worker_id
       returning id, worker_id, lease_key, acquired_at, expires_at, heartbeat_at,
                 fencing_token`,
      [workerId, leaseKey, now, expiresAt]
    );

    return result.rows[0] ? mapLease(result.rows[0]) : null;
  }

  /**
   * Explicit recovery entry point. Expired leases are recovered by the same
   * atomic conflict path as normal acquisition; this method exists so callers
   * can name that intent without duplicating unsafe read-then-write logic.
   */
  public async recoverExpiredLease(
    input: AcquireLeaseInput,
    client?: PoolClient
  ): Promise<WorkerLeaseRecord | null> {
    return this.acquireLease(input, client);
  }

  /**
   * Renew a lease only while the caller still owns the unexpired lease and
   * presents its current fencing token. A stale owner/token returns `null`.
   */
  public async heartbeatLease(
    input: HeartbeatLeaseInput,
    client?: PoolClient
  ): Promise<WorkerLeaseRecord | null> {
    const workerId = assertWorkerId(input.workerId);
    const leaseKey = assertLeaseKey(input.leaseKey);
    const fencingToken = assertFencingToken(input.fencingToken);
    const ttlSeconds = assertTtlSeconds(input.ttlSeconds);
    const now = assertDate(input.now ?? new Date(), 'now');
    const expiresAt = expiryFor(now, ttlSeconds);
    const db = client ?? this.pool;

    const result = await db.query<WorkerLeaseRow>(
      `update public.worker_leases
       set heartbeat_at = $3,
           expires_at = $4
       where lease_key = $1
         and worker_id = $2
         and fencing_token = $5
         and expires_at > $3
       returning id, worker_id, lease_key, acquired_at, expires_at, heartbeat_at,
                 fencing_token`,
      [leaseKey, workerId, now, expiresAt, fencingToken]
    );

    return result.rows[0] ? mapLease(result.rows[0]) : null;
  }

  /**
   * Release only the exact worker/lease/fencing-token triple. A stale worker
   * cannot delete a lease that has been transferred to another worker.
   */
  public async releaseLease(
    workerId: string,
    leaseKey: string,
    fencingToken: number,
    client?: PoolClient
  ): Promise<boolean> {
    const worker = assertWorkerId(workerId);
    const key = assertLeaseKey(leaseKey);
    const token = assertFencingToken(fencingToken);
    const db = client ?? this.pool;
    const result = await db.query(
      `delete from public.worker_leases
       where lease_key = $1 and worker_id = $2 and fencing_token = $3
       returning id`,
      [key, worker, token]
    );
    return (result.rowCount ?? 0) > 0;
  }

  public async getLease(
    leaseKey: string,
    client?: PoolClient
  ): Promise<WorkerLeaseRecord | null> {
    const key = assertLeaseKey(leaseKey);
    const db = client ?? this.pool;
    const result = await db.query<WorkerLeaseRow>(
      `select id, worker_id, lease_key, acquired_at, expires_at, heartbeat_at,
              fencing_token
       from public.worker_leases
       where lease_key = $1`,
      [key]
    );
    return result.rows[0] ? mapLease(result.rows[0]) : null;
  }

  // ---------------------------------------------------------------------
  // Worker checkpoints
  // ---------------------------------------------------------------------

  /**
   * Write a checkpoint only when the caller owns an unexpired lease and presents
   * its current fencing token. The ownership check and write are one statement,
   * so stale workers cannot overwrite a newer owner's progress.
   */
  public async upsertCheckpoint(
    input: CheckpointInput,
    client?: PoolClient
  ): Promise<WorkerCheckpointRecord> {
    const leaseKey = assertLeaseKey(input.leaseKey);
    const symbolId = assertSymbolId(input.symbolId);
    const timeframe = assertTimeframe(input.timeframe);
    const checkpointData = assertJsonObject(input.checkpointData, 'checkpoint_data');
    const workerId = assertWorkerId(input.workerId);
    const fencingToken = assertFencingToken(input.fencingToken);
    const now = assertDate(input.now ?? new Date(), 'now');
    const db = client ?? this.pool;

    const result = await db.query<WorkerCheckpointRow>(
      `insert into public.worker_checkpoints
         (lease_key, symbol_id, timeframe, checkpoint_data, updated_at)
       select $1, $2, $3, $4::jsonb, $5
       from public.worker_leases lease
       where lease.lease_key = $1
         and lease.worker_id = $6
         and lease.fencing_token = $7
         and lease.expires_at > $5
       on conflict (lease_key, symbol_id, timeframe)
       do update set checkpoint_data = excluded.checkpoint_data,
                     updated_at = excluded.updated_at
       returning id, lease_key, symbol_id, timeframe, checkpoint_data, updated_at`,
      [
        leaseKey,
        symbolId,
        timeframe,
        JSON.stringify(checkpointData),
        now,
        workerId,
        fencingToken,
      ]
    );

    if (!result.rows[0]) {
      throw new LeaseOwnershipError(leaseKey);
    }
    return mapCheckpoint(result.rows[0]);
  }

  public async getCheckpoint(
    leaseKey: string,
    symbolId: string,
    timeframe: Timeframe,
    client?: PoolClient
  ): Promise<WorkerCheckpointRecord | null> {
    const key = assertLeaseKey(leaseKey);
    const symbol = assertSymbolId(symbolId);
    const tf = assertTimeframe(timeframe);
    const db = client ?? this.pool;
    const result = await db.query<WorkerCheckpointRow>(
      `select id, lease_key, symbol_id, timeframe, checkpoint_data, updated_at
       from public.worker_checkpoints
       where lease_key = $1 and symbol_id = $2 and timeframe = $3`,
      [key, symbol, tf]
    );
    return result.rows[0] ? mapCheckpoint(result.rows[0]) : null;
  }

  public async listCheckpoints(
    leaseKey: string,
    client?: PoolClient
  ): Promise<WorkerCheckpointRecord[]> {
    const key = assertLeaseKey(leaseKey);
    const db = client ?? this.pool;
    const result = await db.query<WorkerCheckpointRow>(
      `select id, lease_key, symbol_id, timeframe, checkpoint_data, updated_at
       from public.worker_checkpoints
       where lease_key = $1
       order by symbol_id, timeframe`,
      [key]
    );
    return result.rows.map(mapCheckpoint);
  }
}
