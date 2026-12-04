import '../server-only';

const SAFE_ERROR_FIELDS = [
  'name',
  'code',
  'severity',
  'syscall',
  'table',
  'column',
  'constraint',
  'routine',
] as const;

type SafeErrorField = (typeof SAFE_ERROR_FIELDS)[number];

function readSafeField(
  error: unknown,
  field: SafeErrorField
): string | number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  try {
    const value = (error as Record<string, unknown>)[field];
    return typeof value === 'string' || typeof value === 'number'
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

export function logMonitoringDiagnostic(
  operation: 'monitoring_read' | 'monitoring_save',
  error: unknown
): void {
  try {
    const record: Record<string, string | number> = { operation };
    for (const field of SAFE_ERROR_FIELDS) {
      const value = readSafeField(error, field);
      if (value !== undefined) record[field] = value;
    }
    console.error('[monitoring-diagnostic]', JSON.stringify(record));
  } catch {
    return;
  }
}
