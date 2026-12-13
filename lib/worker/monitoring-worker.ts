/**
 * Phase 6 background monitoring worker lifecycle.
 *
 * The worker is a coordinator only. It loads enabled monitoring configuration,
 * acquires/renews the worker lease, reconciles the monitored pair set, wires the
 * existing live runtime, and persists accepted candidates through the existing
 * persistence store. It never re-implements strategy, market data, or delivery.
 */

import { hostname } from 'node:os';

import { LeaseOwnershipError, type PersistenceStore } from '../persistence/store';
import {
  listEnabledMonitoringPairs,
  type EnabledMonitoringWorkload,
  type MonitoringConfigDiagnostic,
} from '../monitoring/service';
import { signalPairKey } from '../signals/signal-history';
import type { Timeframe } from '../deriv/candles';
import type { MonitoredPair, MonitoringObservation } from '../monitoring/live-acquisition';
import type {
  MonitoringRuntime,
  MonitoringRuntimeFactory,
  WorkerCandidate,
} from './live-runtime';
import type { DeliveryProcessSummary } from '../push/delivery';

export type WorkerStore = Pick<
  PersistenceStore,
  | 'listEnabledMonitoredPairs'
  | 'listPushSubscriptions'
  | 'insertSignalEvent'
  | 'createNotificationDeliveries'
  | 'withTransaction'
  | 'acquireLease'
  | 'heartbeatLease'
  | 'releaseLease'
  | 'getCheckpoint'
  | 'upsertCheckpoint'
>;

export type WorkerWorkloadLoader = (
  store: Pick<WorkerStore, 'listEnabledMonitoredPairs'>
) => Promise<EnabledMonitoringWorkload>;

export interface WorkerLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export const consoleWorkerLogger: WorkerLogger = {
  info: (message) => console.log(`[worker] ${message}`),
  warn: (message) => console.warn(`[worker] ${message}`),
  error: (message) => console.error(`[worker] ${message}`),
};

export interface DeliveryProcessorLike {
  processPending(): Promise<DeliveryProcessSummary>;
}

export interface MonitoringWorkerOptions {
  store: WorkerStore;
  createRuntime: MonitoringRuntimeFactory;
  workerId: string;
  leaseKey?: string;
  leaseTtlSeconds?: number;
  heartbeatIntervalMs?: number;
  reconcileIntervalMs?: number;
  historyCount?: number;
  loadWorkload?: WorkerWorkloadLoader;
  /** Optional Phase 7 background delivery pass; failures never block signals. */
  deliveries?: DeliveryProcessorLike;
  deliveryIntervalMs?: number;
  logger?: WorkerLogger;
  now?: () => Date;
  onLeaseLost?: (message: string) => void;
}

export interface MonitoringWorkerStatus {
  running: boolean;
  workerId: string;
  leaseKey: string;
  fencingToken: number | null;
  activePairCount: number;
  monitoredUserPairCount: number;
  diagnosticCount: number;
}

interface ActivePair {
  symbolId: string;
  timeframe: Timeframe;
  pairKey: string;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 300);
}

function validEpoch(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : null;
}

export class MonitoringWorker {
  private readonly store: WorkerStore;
  private readonly createRuntime: MonitoringRuntimeFactory;
  private readonly workerId: string;
  private readonly leaseKey: string;
  private readonly leaseTtlSeconds: number;
  private readonly heartbeatIntervalMs: number;
  private readonly reconcileIntervalMs: number;
  private readonly historyCount: number;
  private readonly loadWorkload: WorkerWorkloadLoader;
  private readonly deliveries: DeliveryProcessorLike | null;
  private readonly deliveryIntervalMs: number;
  private readonly logger: WorkerLogger;
  private readonly now: () => Date;
  private readonly onLeaseLost: ((message: string) => void) | undefined;

  private running = false;
  private lease: Awaited<ReturnType<WorkerStore['acquireLease']>> = null;
  private runtime: MonitoringRuntime | null = null;
  private observationCleanup: (() => void) | null = null;
  private activeSignature: string | null = null;
  private activePairs = new Map<string, ActivePair>();
  private pairUsers = new Map<string, Set<string>>();
  private lastDiagnostics: MonitoringConfigDiagnostic[] = [];
  private lastCheckpointEpoch = new Map<string, number>();
  private pendingCandidateEpochs = new Set<string>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconcileTimer: ReturnType<typeof setInterval> | null = null;
  private deliveryTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatInFlight = false;
  private reconcileInFlight = false;
  private deliveryTask: Promise<void> | null = null;
  private deliveryInFlight = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: MonitoringWorkerOptions) {
    const leaseTtlSeconds = options.leaseTtlSeconds ?? 60;
    if (!Number.isSafeInteger(leaseTtlSeconds) || leaseTtlSeconds <= 0) {
      throw new Error('leaseTtlSeconds must be a positive integer');
    }
    const heartbeatIntervalMs =
      options.heartbeatIntervalMs ?? Math.max(100, Math.floor((leaseTtlSeconds * 1000) / 3));
    if (!Number.isSafeInteger(heartbeatIntervalMs) || heartbeatIntervalMs <= 0) {
      throw new Error('heartbeatIntervalMs must be a positive integer');
    }
    if (heartbeatIntervalMs >= leaseTtlSeconds * 1000) {
      throw new Error('heartbeatIntervalMs must be shorter than the lease TTL');
    }
    const reconcileIntervalMs = options.reconcileIntervalMs ?? 60_000;
    if (!Number.isSafeInteger(reconcileIntervalMs) || reconcileIntervalMs <= 0) {
      throw new Error('reconcileIntervalMs must be a positive integer');
    }
    const historyCount = options.historyCount ?? 100;
    if (!Number.isSafeInteger(historyCount) || historyCount <= 0) {
      throw new Error('historyCount must be a positive integer');
    }
    const deliveryIntervalMs = options.deliveryIntervalMs ?? 30_000;
    if (!Number.isSafeInteger(deliveryIntervalMs) || deliveryIntervalMs <= 0) {
      throw new Error('deliveryIntervalMs must be a positive integer');
    }

    this.store = options.store;
    this.createRuntime = options.createRuntime;
    this.workerId = options.workerId;
    this.leaseKey = options.leaseKey ?? 'monitor:all';
    this.leaseTtlSeconds = leaseTtlSeconds;
    this.heartbeatIntervalMs = heartbeatIntervalMs;
    this.reconcileIntervalMs = reconcileIntervalMs;
    this.historyCount = historyCount;
    this.loadWorkload = options.loadWorkload ?? listEnabledMonitoringPairs;
    this.deliveries = options.deliveries ?? null;
    this.deliveryIntervalMs = deliveryIntervalMs;
    this.logger = options.logger ?? consoleWorkerLogger;
    this.now = options.now ?? (() => new Date());
    this.onLeaseLost = options.onLeaseLost;
  }

  public async start(): Promise<boolean> {
    if (this.running) return true;

    const now = this.now();
    const leaseAcquireArgs = {
      workerId: this.workerId,
      leaseKey: this.leaseKey,
      ttlSeconds: this.leaseTtlSeconds,
      now,
    };
    this.logger.info(
      `[diagnostic] lease-acquire-attempt ${JSON.stringify({
        jsNowIso: leaseAcquireArgs.now.toISOString(),
        jsNowMs: leaseAcquireArgs.now.getTime(),
        dateNowMs: Date.now(),
        workerId: leaseAcquireArgs.workerId,
        leaseKey: leaseAcquireArgs.leaseKey,
        leaseTtlSeconds: leaseAcquireArgs.ttlSeconds,
        processPid: process.pid,
        hostname: hostname(),
      })}`
    );

    const lease = await this.store.acquireLease(leaseAcquireArgs);
    if (!lease) {
      this.logger.warn(`lease "${this.leaseKey}" is owned by another worker`);
      return false;
    }

    this.lease = lease;
    this.running = true;
    this.logger.info(
      `lease acquired key="${this.leaseKey}" fencingToken=${lease.fencingToken}`
    );
    this.heartbeatTimer = setInterval(() => {
      void this.runHeartbeat();
    }, this.heartbeatIntervalMs);

    try {
      await this.reconcile();
      if (!this.running) return false;
      this.reconcileTimer = setInterval(() => {
        void this.runReconcile();
      }, this.reconcileIntervalMs);
      if (this.deliveries && !this.deliveryTimer) {
        this.deliveryTimer = setInterval(() => {
          this.requestDeliveryProcessing();
        }, this.deliveryIntervalMs);
      }
      this.requestDeliveryProcessing();
      return true;
    } catch (error) {
      this.logger.error(`initial reconciliation failed: ${errorMessage(error)}`);
      await this.stop();
      throw error;
    }
  }

  public async stop(): Promise<void> {
    const lease = this.lease;
    const wasRunning = this.running;

    this.running = false;
    this.clearTimers();

    if (this.observationCleanup) {
      try {
        this.observationCleanup();
      } catch {
        // Listener teardown is best-effort.
      }
      this.observationCleanup = null;
    }
    this.stopRuntime();

    await this.flush();
    if (this.deliveryTask) {
      try {
        await this.deliveryTask;
      } catch {
        // Delivery failures are already logged and never fail shutdown.
      }
    }

    this.lease = null;
    if (lease) {
      try {
        const released = await this.store.releaseLease(
          this.workerId,
          this.leaseKey,
          lease.fencingToken
        );
        if (released) {
          this.logger.info(`lease released key="${this.leaseKey}"`);
        } else {
          this.logger.warn(`lease release did not match key="${this.leaseKey}"`);
        }
      } catch (error) {
        this.logger.warn(`lease release failed: ${errorMessage(error)}`);
      }
    }

    if (wasRunning) {
      this.logger.info('monitoring worker stopped');
    }
  }

  public async heartbeat(): Promise<void> {
    const lease = this.lease;
    if (!this.running || !lease) return;

    const renewed = await this.store.heartbeatLease({
      workerId: this.workerId,
      leaseKey: this.leaseKey,
      fencingToken: lease.fencingToken,
      ttlSeconds: this.leaseTtlSeconds,
      now: this.now(),
    });

    if (!this.running) return;
    if (!renewed) {
      this.handleLeaseLoss('lease heartbeat failed: ownership was lost');
      return;
    }
    this.lease = renewed;
  }

  public async reconcile(): Promise<void> {
    if (!this.running || !this.lease) return;

    const workload = await this.loadWorkload(this.store);
    if (!this.running || !this.lease) return;

    this.lastDiagnostics = workload.diagnostics;
    if (workload.diagnostics.length > 0) {
      this.logger.warn(
        `configuration diagnostics: ${workload.diagnostics.length} persisted row(s) skipped`
      );
    }

    const nextPairUsers = new Map<string, Set<string>>();
    const uniquePairs = new Map<string, ActivePair>();

    for (const row of workload.pairs) {
      const pairKey = signalPairKey(row.symbolId, row.timeframe);
      const users = nextPairUsers.get(pairKey) ?? new Set<string>();
      users.add(row.userId);
      nextPairUsers.set(pairKey, users);

      if (!uniquePairs.has(pairKey)) {
        uniquePairs.set(pairKey, {
          symbolId: row.symbolId,
          timeframe: row.timeframe,
          pairKey,
        });
      }
    }

    this.pairUsers = nextPairUsers;

    const pairs = [...uniquePairs.values()].sort(
      (a, b) =>
        compareText(a.symbolId, b.symbolId) ||
        compareText(a.timeframe, b.timeframe)
    );
    const signature = pairs.map((pair) => pair.pairKey).join('|');

    if (signature === this.activeSignature && this.runtime) {
      return;
    }

    this.stopRuntime();

    if (pairs.length === 0) {
      this.logger.info('no enabled monitoring pairs; acquisition is idle');
      return;
    }

    const restoredEpochs = await this.loadCheckpoints(pairs);
    if (!this.running || !this.lease) return;

    this.activePairs = new Map(pairs.map((pair) => [pair.pairKey, pair]));
    this.activeSignature = signature;

    const monitoredPairs: MonitoredPair[] = pairs.map((pair) => ({
      symbolId: pair.symbolId,
      timeframe: pair.timeframe,
    }));

    try {
      const runtime = this.createRuntime({
        pairs: monitoredPairs,
        historyCount: this.historyCount,
        restoredEpochs,
        onCandidate: (candidate) => this.handleCandidate(candidate),
        onDiagnostic: (event) => {
          this.logger.warn(`[diagnostic] recovery-incomplete ${JSON.stringify(event)}`);
        },
      });

      this.runtime = runtime;
      this.observationCleanup = runtime.onObservation((observation) =>
        this.handleObservation(observation)
      );
      runtime.start();
      this.logger.info(`monitoring started pairs=${pairs.length}`);
    } catch (error) {
      this.stopRuntime();
      throw error;
    }
  }

  public async flush(): Promise<void> {
    let pending: Promise<void>;
    do {
      pending = this.queue;
      await pending;
    } while (pending !== this.queue);
  }

  public getStatus(): MonitoringWorkerStatus {
    return {
      running: this.running,
      workerId: this.workerId,
      leaseKey: this.leaseKey,
      fencingToken: this.lease?.fencingToken ?? null,
      activePairCount: this.activePairs.size,
      monitoredUserPairCount: [...this.pairUsers.values()].reduce(
        (count, users) => count + users.size,
        0
      ),
      diagnosticCount: this.lastDiagnostics.length,
    };
  }

  private async runHeartbeat(): Promise<void> {
    if (this.heartbeatInFlight) return;
    this.heartbeatInFlight = true;
    try {
      await this.heartbeat();
    } catch (error) {
      this.logger.error(`heartbeat failed: ${errorMessage(error)}`);
      const lease = this.lease;
      if (lease && this.now().getTime() >= lease.expiresAt.getTime()) {
        this.handleLeaseLoss('lease expired after a heartbeat failure');
      }
    } finally {
      this.heartbeatInFlight = false;
    }
  }

  private async runReconcile(): Promise<void> {
    if (this.reconcileInFlight) return;
    this.reconcileInFlight = true;
    try {
      await this.reconcile();
    } catch (error) {
      this.logger.error(`configuration reconciliation failed: ${errorMessage(error)}`);
    } finally {
      this.reconcileInFlight = false;
    }
  }

  /**
   * Delivery is a separate best-effort pass. It is intentionally not awaited by
   * signal persistence or checkpoint writes: a push provider outage can never
   * stall market-data processing or regress a checkpoint.
   */
  private requestDeliveryProcessing(): void {
    const processor = this.deliveries;
    if (!processor || this.deliveryInFlight) return;
    if (!this.running || !this.lease) return;

    this.deliveryInFlight = true;
    const task = (async () => {
      try {
        const summary = await processor.processPending();
        if (summary.claimed > 0) {
          this.logger.info(
            `delivery pass claimed=${summary.claimed} delivered=${summary.delivered} ` +
              `failed=${summary.failed} expired=${summary.expired} ` +
              `deactivated=${summary.deactivated}`
          );
        }
      } catch (error) {
        this.logger.warn(`delivery pass failed: ${errorMessage(error)}`);
      } finally {
        this.deliveryInFlight = false;
        this.deliveryTask = null;
      }
    })();

    this.deliveryTask = task;
  }

  private async loadCheckpoints(
    pairs: readonly ActivePair[]
  ): Promise<Array<{ symbolId: string; timeframe: Timeframe; epoch: number }>> {
    const restored: Array<{ symbolId: string; timeframe: Timeframe; epoch: number }> = [];

    for (const pair of pairs) {
      try {
        const checkpoint = await this.store.getCheckpoint(
          this.leaseKey,
          pair.symbolId,
          pair.timeframe
        );
        if (!checkpoint) continue;

        const epoch = validEpoch(checkpoint.checkpointData.lastEvaluatedEpoch);
        if (epoch === null) {
          this.logger.warn(
            `checkpoint for pair ${pair.pairKey} is malformed and was ignored`
          );
          continue;
        }

        restored.push({
          symbolId: pair.symbolId,
          timeframe: pair.timeframe,
          epoch,
        });
        const previous = this.lastCheckpointEpoch.get(pair.pairKey);
        if (previous === undefined || epoch > previous) {
          this.lastCheckpointEpoch.set(pair.pairKey, epoch);
        }
      } catch (error) {
        this.logger.warn(
          `checkpoint read failed for pair ${pair.pairKey}: ${errorMessage(error)}`
        );
      }
    }

    return restored;
  }

  private handleObservation(observation: MonitoringObservation): void {
    switch (observation.type) {
      case 'connection':
        this.logger.info(`connection status=${observation.status}`);
        return;
      case 'feed':
        if (observation.state === 'CLOSED' || observation.state === 'UNAVAILABLE') {
          this.logger.warn(
            `feed ${observation.symbolId} state=${observation.state}`
          );
        }
        return;
      case 'history':
        if (
          observation.outcome === 'failure' ||
          observation.outcome === 'abandoned' ||
          observation.outcome === 'recovery-incomplete'
        ) {
          this.logger.warn(
            `history ${observation.pairKey} outcome=${observation.outcome}`
          );
        }
        return;
      case 'evaluation': {
        const pair = this.activePairs.get(observation.pairKey);
        const candidateKey = `${observation.pairKey}:${observation.epoch}`;
        if (pair && !this.pendingCandidateEpochs.has(candidateKey)) {
          this.enqueueCheckpoint(pair, observation.epoch);
        }
        return;
      }
      case 'error':
        this.logger.error(
          `acquisition error pair=${observation.pairKey ?? '-'} stage=${observation.stage}`
        );
        return;
      default:
        return;
    }
  }

  private handleCandidate(candidate: WorkerCandidate): void {
    const userIds = [...(this.pairUsers.get(candidate.pairKey) ?? [])].sort(
      compareText
    );
    const pair = this.activePairs.get(candidate.pairKey);
    const candidateKey = `${candidate.pairKey}:${candidate.confirmingCandleEpoch}`;
    this.pendingCandidateEpochs.add(candidateKey);

    this.enqueue(async () => {
      try {
        if (!this.lease) return;

        const targets: Array<{ userId: string; pushSubscriptionId: string }> = [];
        for (const userId of userIds) {
          try {
            const subscriptions = await this.store.listPushSubscriptions(userId);
            for (const subscription of subscriptions) {
              targets.push({
                userId,
                pushSubscriptionId: subscription.id,
              });
            }
          } catch (error) {
            this.logger.warn(
              `push-subscription read failed for pair ${candidate.pairKey}: ${errorMessage(error)}`
            );
          }
        }

        if (!this.lease) return;

        let persisted = false;
        try {
          if (targets.length === 0) {
            const stored = await this.store.insertSignalEvent(candidate.event);
            persisted = true;
            this.logger.info(
              `signal ${stored.inserted ? 'stored' : 'already stored'} pair=${candidate.pairKey} deliveries=0`
            );
          } else {
            const result = await this.store.withTransaction(async (client) => {
              const stored = await this.store.insertSignalEvent(
                candidate.event,
                client
              );
              const deliveries = await this.store.createNotificationDeliveries(
                stored.event.id,
                targets,
                client
              );
              return { stored, deliveryCount: deliveries.length };
            });

            persisted = true;
            this.logger.info(
              `signal ${result.stored.inserted ? 'stored' : 'already stored'} pair=${candidate.pairKey} deliveries=${result.deliveryCount}`
            );
          }
        } catch (error) {
          this.logger.error(
            `signal persistence failed for pair ${candidate.pairKey}: ${errorMessage(error)}`
          );
        }

        if (persisted && pair) {
          this.enqueueCheckpoint(pair, candidate.confirmingCandleEpoch);
        }
        if (persisted) {
          this.requestDeliveryProcessing();
        }
      } finally {
        this.pendingCandidateEpochs.delete(candidateKey);
      }
    });
  }

  private enqueueCheckpoint(pair: ActivePair, epoch: number): void {
    if (validEpoch(epoch) === null) return;

    this.enqueue(async () => {
      const lease = this.lease;
      if (!lease) return;

      const previous = this.lastCheckpointEpoch.get(pair.pairKey);
      if (previous !== undefined && epoch <= previous) return;

      try {
        await this.store.upsertCheckpoint({
          leaseKey: this.leaseKey,
          symbolId: pair.symbolId,
          timeframe: pair.timeframe,
          checkpointData: {
            lastEvaluatedEpoch: epoch,
            status: 'live',
          },
          workerId: this.workerId,
          fencingToken: lease.fencingToken,
          now: this.now(),
        });
        this.lastCheckpointEpoch.set(pair.pairKey, epoch);
      } catch (error) {
        if (error instanceof LeaseOwnershipError) {
          this.handleLeaseLoss('checkpoint rejected: lease ownership was lost');
          return;
        }
        this.logger.warn(
          `checkpoint write failed for pair ${pair.pairKey}: ${errorMessage(error)}`
        );
      }
    });
  }

  private enqueue(task: () => Promise<void>): void {
    this.queue = this.queue.then(task).catch((error) => {
      this.logger.error(`worker persistence task failed: ${errorMessage(error)}`);
    });
  }

  private handleLeaseLoss(message: string): void {
    if (!this.running) return;
    this.logger.error(message);
    this.running = false;
    this.lease = null;
    this.clearTimers();
    if (this.observationCleanup) {
      try {
        this.observationCleanup();
      } catch {
        // Listener teardown is best-effort.
      }
      this.observationCleanup = null;
    }
    this.stopRuntime();
    try {
      this.onLeaseLost?.(message);
    } catch {
      // Lease-loss handling in the caller must not throw back into the worker.
    }
  }

  private clearTimers(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = null;
    }
    if (this.deliveryTimer) {
      clearInterval(this.deliveryTimer);
      this.deliveryTimer = null;
    }
  }

  private stopRuntime(): void {
    if (this.runtime) {
      try {
        this.runtime.stop();
      } catch (error) {
        this.logger.warn(`runtime stop failed: ${errorMessage(error)}`);
      }
    }
    this.runtime = null;
    this.activeSignature = null;
    this.activePairs.clear();
  }
}
