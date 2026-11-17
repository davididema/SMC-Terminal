/**
 * Pure validation for user monitoring configuration.
 *
 * The browser may submit arbitrary symbol/timeframe values, so every server
 * action normalizes them against the application's authoritative registries
 * before touching persistence.
 */

import { TIMEFRAMES, type Timeframe } from '../deriv/candles';
import { getSymbolConfig } from '../deriv/symbols';

export type MonitoringConfigErrorCode =
  | 'invalid-symbol'
  | 'invalid-timeframe'
  | 'invalid-enabled'
  | 'invalid-pair';

export class MonitoringConfigValidationError extends Error {
  public readonly code: MonitoringConfigErrorCode;

  constructor(code: MonitoringConfigErrorCode, message: string) {
    super(message);
    this.name = 'MonitoringConfigValidationError';
    this.code = code;
  }
}

export interface MonitoredPairConfig {
  symbolId: string;
  timeframe: Timeframe;
  enabled: boolean;
}

const TIMEFRAME_SET = new Set<string>(TIMEFRAMES);

export function normalizeMonitoringEnabled(value: unknown): boolean {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  throw new MonitoringConfigValidationError(
    'invalid-enabled',
    'enabled must be true or false'
  );
}

export function normalizeMonitoredPairId(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 100) {
    throw new MonitoringConfigValidationError(
      'invalid-pair',
      'monitored pair id must be a non-empty string'
    );
  }
  return value.trim();
}

export function normalizeMonitoredPairConfig(input: {
  symbolId: unknown;
  timeframe: unknown;
  enabled?: unknown;
}): MonitoredPairConfig {
  const symbolId =
    typeof input.symbolId === 'string' ? input.symbolId.trim() : '';
  if (!getSymbolConfig(symbolId)) {
    throw new MonitoringConfigValidationError(
      'invalid-symbol',
      'symbolId must be one of the supported instruments'
    );
  }

  const timeframe =
    typeof input.timeframe === 'string' ? input.timeframe.trim() : '';
  if (!TIMEFRAME_SET.has(timeframe)) {
    throw new MonitoringConfigValidationError(
      'invalid-timeframe',
      `timeframe must be one of: ${TIMEFRAMES.join(', ')}`
    );
  }

  const enabled =
    input.enabled === undefined
      ? true
      : normalizeMonitoringEnabled(input.enabled);

  return { symbolId, timeframe: timeframe as Timeframe, enabled };
}
