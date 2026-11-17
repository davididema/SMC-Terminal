/**
 * Server-side monitoring configuration operations.
 *
 * The authenticated user id always comes from a verified server session. The
 * store methods also scope every write by that user id, so browser-supplied
 * identifiers can never mutate another account's configuration.
 */

import '../server-only';

import type {
  MonitoredPairInput,
  MonitoredPairRecord,
} from '../persistence/store';
import {
  MonitoringConfigValidationError,
  normalizeMonitoredPairConfig,
  normalizeMonitoredPairId,
  normalizeMonitoringEnabled,
} from './config';

export interface MonitoringStore {
  listMonitoredPairs(userId: string): Promise<MonitoredPairRecord[]>;
  listEnabledMonitoredPairs(): Promise<MonitoredPairRecord[]>;
  upsertMonitoredPair(input: MonitoredPairInput): Promise<MonitoredPairRecord>;
  setMonitoredPairEnabled(
    userId: string,
    monitoredPairId: string,
    enabled: boolean
  ): Promise<MonitoredPairRecord | null>;
  deleteMonitoredPair(userId: string, monitoredPairId: string): Promise<boolean>;
}

export async function listMonitoringPairs(
  store: MonitoringStore,
  userId: string
): Promise<MonitoredPairRecord[]> {
  return store.listMonitoredPairs(userId);
}

export async function addMonitoringPair(
  store: MonitoringStore,
  userId: string,
  input: { symbolId: unknown; timeframe: unknown; enabled?: unknown }
): Promise<MonitoredPairRecord> {
  const config = normalizeMonitoredPairConfig(input);
  return store.upsertMonitoredPair({ userId, ...config });
}

export type MonitoringConfigDiagnosticCode =
  | 'invalid-symbol'
  | 'invalid-timeframe'
  | 'malformed-record';

/**
 * Structured, non-sensitive report for a persisted pair that was skipped.
 *
 * Only validated UUID identifiers and a static message are included. Raw column
 * values are never echoed, so diagnostics cannot leak configuration contents or
 * be used for log injection.
 */
export interface MonitoringConfigDiagnostic {
  monitoredPairId: string;
  userId: string;
  code: MonitoringConfigDiagnosticCode;
  message: string;
}

export interface EnabledMonitoringWorkload {
  pairs: MonitoredPairRecord[];
  diagnostics: MonitoringConfigDiagnostic[];
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DIAGNOSTIC_MESSAGES: Record<MonitoringConfigDiagnosticCode, string> = {
  'invalid-symbol': 'monitored pair references an unsupported symbol and was skipped',
  'invalid-timeframe': 'monitored pair references an unsupported timeframe and was skipped',
  'malformed-record': 'monitored pair is malformed and was skipped',
};

function diagnosticId(value: unknown): string {
  return typeof value === 'string' && UUID_PATTERN.test(value) ? value : 'unknown';
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePairs(a: MonitoredPairRecord, b: MonitoredPairRecord): number {
  return (
    compareText(a.symbolId, b.symbolId) ||
    compareText(a.timeframe, b.timeframe) ||
    compareText(a.userId, b.userId) ||
    compareText(a.id, b.id)
  );
}

/**
 * Worker workload loader: all enabled pairs for every user. This is server-only
 * and never accepts a user id, so it cannot be used to read one user's settings
 * by guessing another identity.
 *
 * Persisted rows are revalidated against the supported registries so a corrupt
 * row cannot make the worker monitor an unsupported pair. Invalid or malformed
 * rows are excluded and reported as structured diagnostics instead of aborting
 * the entire load, so one user's bad configuration cannot starve other users.
 * Disabled rows are excluded silently. Deterministic ordering is applied after
 * filtering.
 */
export async function listEnabledMonitoringPairs(
  store: Pick<MonitoringStore, 'listEnabledMonitoredPairs'>
): Promise<EnabledMonitoringWorkload> {
  const rows = await store.listEnabledMonitoredPairs();
  const pairs: MonitoredPairRecord[] = [];
  const diagnostics: MonitoringConfigDiagnostic[] = [];

  for (const row of rows as unknown[]) {
    if (typeof row !== 'object' || row === null) {
      diagnostics.push({
        monitoredPairId: 'unknown',
        userId: 'unknown',
        code: 'malformed-record',
        message: DIAGNOSTIC_MESSAGES['malformed-record'],
      });
      continue;
    }

    const record = row as Record<string, unknown>;
    const monitoredPairId = diagnosticId(record.id);
    const userId = diagnosticId(record.userId);

    if (
      monitoredPairId === 'unknown' ||
      userId === 'unknown' ||
      typeof record.symbolId !== 'string' ||
      typeof record.timeframe !== 'string' ||
      typeof record.enabled !== 'boolean'
    ) {
      diagnostics.push({
        monitoredPairId,
        userId,
        code: 'malformed-record',
        message: DIAGNOSTIC_MESSAGES['malformed-record'],
      });
      continue;
    }

    if (record.enabled === false) {
      continue;
    }

    try {
      normalizeMonitoredPairConfig({
        symbolId: record.symbolId,
        timeframe: record.timeframe,
        enabled: true,
      });
    } catch (error) {
      if (!(error instanceof MonitoringConfigValidationError)) {
        throw error;
      }
      const code: MonitoringConfigDiagnosticCode =
        error.code === 'invalid-symbol' || error.code === 'invalid-timeframe'
          ? error.code
          : 'malformed-record';
      diagnostics.push({
        monitoredPairId,
        userId,
        code,
        message: DIAGNOSTIC_MESSAGES[code],
      });
      continue;
    }

    pairs.push(row as MonitoredPairRecord);
  }

  pairs.sort(comparePairs);
  diagnostics.sort(
    (a, b) =>
      compareText(a.monitoredPairId, b.monitoredPairId) ||
      compareText(a.code, b.code)
  );
  return { pairs, diagnostics };
}

export async function setMonitoringPairEnabled(
  store: MonitoringStore,
  userId: string,
  monitoredPairId: unknown,
  enabledValue: unknown
): Promise<MonitoredPairRecord | null> {
  const pairId = normalizeMonitoredPairId(monitoredPairId);
  const enabled = normalizeMonitoringEnabled(enabledValue);
  return store.setMonitoredPairEnabled(userId, pairId, enabled);
}

export async function removeMonitoringPair(
  store: MonitoringStore,
  userId: string,
  monitoredPairId: unknown
): Promise<boolean> {
  const pairId = normalizeMonitoredPairId(monitoredPairId);
  return store.deleteMonitoredPair(userId, pairId);
}
