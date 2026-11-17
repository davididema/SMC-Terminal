/**
 * Phase 7 pending-delivery processor.
 *
 * The processor consumes the existing `notification_deliveries` rows created by
 * the Phase 6 monitoring worker. It never inserts signal events, never changes
 * checkpoint progress, and never evaluates strategy. Delivery work is isolated:
 * any provider failure is recorded on the delivery row and returned to the
 * caller as a count, so the monitoring/checkpoint path is unaffected.
 *
 * Duplicate protection is layered:
 * - the database unique key is one delivery per (signal event, subscription);
 * - a worker claims each row with a fencing token and an expiring claim;
 * - completion only succeeds for the current claim token;
 * - the service worker uses the engine signal id as the notification tag.
 */

import type { NotificationDeliveryRecord } from '../persistence/store';
import type { SignalOutput } from '../signals/signal-engine';
import { buildPushMessage, type PushMessagePayload } from './message';
import {
  PushDeliveryError,
  classifyPushFailure,
  type PushProvider,
} from './provider';
import {
  normalizePushSubscription,
  PushSubscriptionValidationError,
  type NormalizedPushSubscription,
} from './subscription';

export interface DeliveryWorkItem {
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
  timeframe: string;
  direction: 'LONG' | 'SHORT';
  signalPayload: SignalOutput;
  detectedAt: Date;
}

export interface ClaimDeliveryOptions {
  limit: number;
  maxAttempts: number;
  claimTtlSeconds: number;
  now?: Date;
}

export interface CompleteDeliveryInput {
  deliveryId: string;
  claimToken: string;
  status: 'delivered' | 'failed' | 'expired';
  errorCode?: string | null;
  nextAttemptAt?: Date | null;
  now?: Date;
}

export interface PushDeliveryStore {
  claimNotificationDeliveries(
    options: ClaimDeliveryOptions
  ): Promise<DeliveryWorkItem[]>;
  completeNotificationDelivery(
    input: CompleteDeliveryInput
  ): Promise<NotificationDeliveryRecord | null>;
  deactivatePushSubscription(
    subscriptionId: string,
    reasonCode: string,
    now?: Date
  ): Promise<boolean>;
}

export interface DeliveryLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export const consoleDeliveryLogger: DeliveryLogger = {
  info: (message) => console.log(`[push] ${message}`),
  warn: (message) => console.warn(`[push] ${message}`),
  error: (message) => console.error(`[push] ${message}`),
};

export interface DeliveryProcessorOptions {
  store: PushDeliveryStore;
  provider: PushProvider;
  logger?: DeliveryLogger;
  now?: () => Date;
  batchSize?: number;
  maxBatches?: number;
  maxAttempts?: number;
  claimTtlSeconds?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
}

export interface DeliveryProcessSummary {
  claimed: number;
  delivered: number;
  failed: number;
  expired: number;
  deactivated: number;
}

function positiveInt(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

function retryDelayMs(attempts: number, baseMs: number, maxMs: number): number {
  const exponent = Math.min(Math.max(attempts - 1, 0), 10);
  return Math.min(baseMs * 2 ** exponent, maxMs);
}

function errorCode(error: unknown): string {
  if (error instanceof PushDeliveryError) return error.code;
  if (error instanceof PushSubscriptionValidationError) return error.code;
  return 'unknown-error';
}

export class DeliveryProcessor {
  private readonly store: PushDeliveryStore;
  private readonly provider: PushProvider;
  private readonly logger: DeliveryLogger;
  private readonly now: () => Date;
  private readonly batchSize: number;
  private readonly maxBatches: number;
  private readonly maxAttempts: number;
  private readonly claimTtlSeconds: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;

  constructor(options: DeliveryProcessorOptions) {
    this.store = options.store;
    this.provider = options.provider;
    this.logger = options.logger ?? consoleDeliveryLogger;
    this.now = options.now ?? (() => new Date());
    this.batchSize = positiveInt(options.batchSize ?? 20, 'batchSize');
    this.maxBatches = positiveInt(options.maxBatches ?? 5, 'maxBatches');
    this.maxAttempts = positiveInt(options.maxAttempts ?? 5, 'maxAttempts');
    this.claimTtlSeconds = positiveInt(
      options.claimTtlSeconds ?? 300,
      'claimTtlSeconds'
    );
    this.retryBaseMs = positiveInt(options.retryBaseMs ?? 30_000, 'retryBaseMs');
    this.retryMaxMs = positiveInt(options.retryMaxMs ?? 15 * 60_000, 'retryMaxMs');
    if (this.retryMaxMs < this.retryBaseMs) {
      throw new Error('retryMaxMs must be at least retryBaseMs');
    }
  }

  public async processPending(): Promise<DeliveryProcessSummary> {
    const summary: DeliveryProcessSummary = {
      claimed: 0,
      delivered: 0,
      failed: 0,
      expired: 0,
      deactivated: 0,
    };

    for (let batch = 0; batch < this.maxBatches; batch += 1) {
      const items = await this.store.claimNotificationDeliveries({
        limit: this.batchSize,
        maxAttempts: this.maxAttempts,
        claimTtlSeconds: this.claimTtlSeconds,
        now: this.now(),
      });
      if (items.length === 0) break;
      summary.claimed += items.length;

      for (const item of items) {
        const outcome = await this.processItem(item);
        if (outcome === 'delivered') summary.delivered += 1;
        else if (outcome === 'failed') summary.failed += 1;
        else if (outcome === 'expired') summary.expired += 1;
        else if (outcome === 'deactivated') {
          summary.deactivated += 1;
          summary.expired += 1;
        }
      }
    }

    return summary;
  }

  private async processItem(
    item: DeliveryWorkItem
  ): Promise<'delivered' | 'failed' | 'expired' | 'deactivated' | 'none'> {
    let subscription: NormalizedPushSubscription;
    try {
      subscription = normalizePushSubscription(
        { ...item.subscriptionData, endpoint: item.endpoint },
        { requireAllowedHost: true }
      );
    } catch (error) {
      const code = errorCode(error);
      this.logger.warn(
        `delivery ${item.id} rejected stored subscription code=${code}`
      );
      await this.deactivate(item, code);
      return 'deactivated';
    }

    let message: PushMessagePayload;
    try {
      message = buildPushMessage({
        signalId: item.signalId,
        symbolId: item.symbolId,
        timeframe: item.timeframe,
        signal: item.signalPayload,
      });
    } catch (error) {
      const code = errorCode(error);
      this.logger.warn(`delivery ${item.id} rejected signal code=${code}`);
      await this.complete(item, {
        status: 'failed',
        errorCode: 'invalid-signal',
        nextAttemptAt: null,
      });
      return 'failed';
    }

    try {
      await this.provider.send(subscription, message);
      await this.complete(item, {
        status: 'delivered',
        errorCode: null,
        nextAttemptAt: null,
      });
      this.logger.info(`delivery ${item.id} delivered`);
      return 'delivered';
    } catch (error) {
      const failure = classifyPushFailure(error);
      if (failure.kind === 'invalid-subscription') {
        this.logger.warn(
          `delivery ${item.id} subscription invalid code=${failure.code}`
        );
        await this.deactivate(item, failure.code);
        return 'deactivated';
      }

      const terminal =
        failure.kind === 'permanent' || item.attempts >= this.maxAttempts;
      const nextAttemptAt = terminal
        ? null
        : new Date(
            this.now().getTime() +
              retryDelayMs(item.attempts, this.retryBaseMs, this.retryMaxMs)
          );

      await this.complete(item, {
        status: 'failed',
        errorCode: failure.code,
        nextAttemptAt,
      });
      this.logger.warn(
        `delivery ${item.id} failed code=${failure.code} attempts=${item.attempts}` +
          (terminal ? ' terminal=true' : ' retry-scheduled=true')
      );
      return 'failed';
    }
  }

  private async deactivate(
    item: DeliveryWorkItem,
    reasonCode: string
  ): Promise<void> {
    try {
      const deactivated = await this.store.deactivatePushSubscription(
        item.pushSubscriptionId,
        reasonCode,
        this.now()
      );
      if (!deactivated) {
        await this.complete(item, {
          status: 'expired',
          errorCode: reasonCode,
          nextAttemptAt: null,
        });
      }
    } catch (error) {
      this.logger.error(
        `delivery ${item.id} subscription deactivation failed code=${errorCode(error)}`
      );
    }
  }

  private async complete(
    item: DeliveryWorkItem,
    input: Omit<CompleteDeliveryInput, 'deliveryId' | 'claimToken'>
  ): Promise<void> {
    try {
      await this.store.completeNotificationDelivery({
        deliveryId: item.id,
        claimToken: item.claimToken,
        ...input,
        now: this.now(),
      });
    } catch (error) {
      this.logger.error(
        `delivery ${item.id} completion failed code=${errorCode(error)}`
      );
    }
  }
}
