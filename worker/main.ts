/**
 * Phase 6 independent monitoring worker entrypoint.
 *
 * Run with `npm run worker` (tsx) or build with `npm run worker:build` and run
 * `npm run worker:start`. It uses only Node.js, the existing Deriv client, the
 * existing monitoring pipeline, and PostgreSQL persistence.
 */

import { hostname } from 'node:os';

import { PersistenceStore } from '../lib/persistence/store';
import {
  MonitoringWorker,
  consoleWorkerLogger,
} from '../lib/worker/monitoring-worker';
import { createLiveMonitoringRuntime } from '../lib/worker/live-runtime';
import { DeliveryProcessor } from '../lib/push/delivery';
import { createWebPushProviderFromEnv } from '../lib/push/provider';
import { hasVapidConfig } from '../lib/push/vapid';

function positiveInt(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

async function main(): Promise<void> {
  const logger = consoleWorkerLogger;

  if (typeof globalThis.WebSocket !== 'function') {
    throw new Error(
      'global WebSocket is unavailable; use a Node.js release with WebSocket support'
    );
  }

  const store = PersistenceStore.fromEnv();
  const workerId =
    process.env.SMC_WORKER_ID?.trim() || `${hostname()}:${process.pid}`;
  const leaseTtlSeconds = positiveInt('SMC_WORKER_LEASE_TTL_SECONDS', 60);

  let deliveries: DeliveryProcessor | undefined;
  if (hasVapidConfig()) {
    deliveries = new DeliveryProcessor({
      store,
      provider: createWebPushProviderFromEnv(),
      logger,
      batchSize: positiveInt('SMC_WORKER_PUSH_BATCH', 20),
      maxAttempts: positiveInt('SMC_WORKER_PUSH_MAX_ATTEMPTS', 5),
      claimTtlSeconds: positiveInt('SMC_WORKER_PUSH_CLAIM_TTL_SECONDS', 300),
      retryBaseMs: positiveInt('SMC_WORKER_PUSH_RETRY_BASE_MS', 30_000),
      retryMaxMs: positiveInt('SMC_WORKER_PUSH_RETRY_MAX_MS', 900_000),
    });
  } else {
    logger.warn(
      'VAPID push configuration is incomplete; background push delivery is disabled'
    );
  }

  const worker = new MonitoringWorker({
    store,
    createRuntime: createLiveMonitoringRuntime,
    workerId,
    leaseKey: process.env.SMC_WORKER_LEASE_KEY?.trim() || 'monitor:all',
    leaseTtlSeconds,
    heartbeatIntervalMs: process.env.SMC_WORKER_HEARTBEAT_MS?.trim()
      ? positiveInt('SMC_WORKER_HEARTBEAT_MS', 20_000)
      : Math.max(100, Math.floor((leaseTtlSeconds * 1000) / 3)),
    reconcileIntervalMs: positiveInt('SMC_WORKER_RECONCILE_MS', 60_000),
    historyCount: positiveInt('SMC_WORKER_HISTORY_COUNT', 100),
    deliveries,
    deliveryIntervalMs: positiveInt('SMC_WORKER_PUSH_INTERVAL_MS', 30_000),
    logger,
    onLeaseLost: () => {
      void shutdown('lease-lost', 1);
    },
  });

  let shutdownPromise: Promise<void> | null = null;

  const shutdown = async (reason: string, exitCode: number): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      logger.info(`shutting down (${reason})`);
      await worker.stop();
      await store.close();
      process.exit(exitCode);
    })();
    return shutdownPromise;
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT', 0);
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM', 0);
  });

  const started = await worker.start();
  if (!started) {
    logger.error('monitoring worker did not acquire the lease');
    await store.close();
    process.exitCode = 1;
    return;
  }

  logger.info(`monitoring worker is running id="${workerId}"`);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[worker] fatal startup error: ${message}`);
  process.exit(1);
});
