/**
 * Default live runtime for the Phase 6 background monitoring worker.
 *
 * It only wires the existing production pieces together. It does not evaluate
 * candles, detect signals, persist data, or deliver notifications itself:
 * `MonitoringCore` owns evaluation/detection and `LiveAcquisitionAdapter` owns
 * the Deriv connection, candle closes, and history recovery.
 */

import type { Timeframe } from '../deriv/candles';
import { DerivWebSocketClient } from '../deriv/websocket';
import {
  LiveAcquisitionAdapter,
  type MonitoringObservation,
  type MonitoredPair,
  type RecoveryDiagnosticEvent,
} from '../monitoring/live-acquisition';
import {
  MonitoringCore,
  type PairEvaluationReport,
} from '../monitoring/headless-core';
import type { GeneratedSignalEvent } from '../notifications/types';

export interface RestoredPairEpoch {
  symbolId: string;
  timeframe: Timeframe;
  epoch: number;
}

export interface WorkerCandidate {
  event: GeneratedSignalEvent;
  pairKey: string;
  confirmingCandleEpoch: number;
}

export interface MonitoringRuntime {
  start(): void;
  stop(): void;
  onObservation(listener: (observation: MonitoringObservation) => void): () => void;
}

export interface MonitoringRuntimeOptions {
  pairs: MonitoredPair[];
  historyCount: number;
  restoredEpochs: RestoredPairEpoch[];
  onCandidate: (candidate: WorkerCandidate) => void;
  /** Optional bounded diagnostic sink for incomplete recovery attempts. */
  onDiagnostic?: (event: RecoveryDiagnosticEvent) => void;
}

export type MonitoringRuntimeFactory = (options: MonitoringRuntimeOptions) => MonitoringRuntime;

/**
 * Build the real read-only Deriv runtime. A global WebSocket constructor is
 * required (Node.js 22+ provides one); no alternative transport is introduced.
 */
export function createLiveMonitoringRuntime(
  options: MonitoringRuntimeOptions
): MonitoringRuntime {
  if (typeof globalThis.WebSocket !== 'function') {
    throw new Error(
      'global WebSocket is unavailable; the monitoring worker requires Node.js with WebSocket support'
    );
  }

  const core = new MonitoringCore();
  const target = {
    candleManager: core.candleManager,
    evaluatePair(symbolId: string, timeframe: Timeframe): PairEvaluationReport {
      const report = core.evaluatePair(symbolId, timeframe);
      if (report.candidate && report.confirmingCandleEpoch !== null) {
        options.onCandidate({
          event: report.candidate,
          pairKey: report.pairKey,
          confirmingCandleEpoch: report.confirmingCandleEpoch,
        });
      }
      return report;
    },
  };

  const adapter = new LiveAcquisitionAdapter(
    new DerivWebSocketClient(),
    target,
    {
      pairs: options.pairs.map((pair) => ({ ...pair })),
      historyCount: options.historyCount,
      onDiagnostic: options.onDiagnostic,
    }
  );

  for (const restored of options.restoredEpochs) {
    adapter.restoreLastEvaluatedEpoch(
      restored.symbolId,
      restored.timeframe,
      restored.epoch
    );
  }

  return {
    start: () => adapter.start(),
    stop: () => adapter.stop(),
    onObservation: (listener) => adapter.onObservation(listener),
  };
}
