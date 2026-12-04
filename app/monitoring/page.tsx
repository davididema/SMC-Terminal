import Link from 'next/link';
import { redirect } from 'next/navigation';

import {
  MonitoringConfig,
  type MonitoringPairView,
} from '@/components/MonitoringConfig';
import { SignOutButton } from '@/components/SignOutButton';
import { TIMEFRAMES } from '@/lib/deriv/candles';
import { SUPPORTED_SYMBOLS, getSymbolConfig } from '@/lib/deriv/symbols';
import { getPersistenceStore, hasPersistenceConfiguration } from '@/lib/persistence/server';
import { logMonitoringDiagnostic } from '@/lib/monitoring/diagnostics';
import { listMonitoringPairs } from '@/lib/monitoring/service';
import { createClient } from '@/lib/supabase/server';
import {
  addMonitoredPairAction,
  removeMonitoredPairAction,
  setMonitoredPairEnabledAction,
} from './actions';

export const dynamic = 'force-dynamic';

const ERROR_MESSAGES: Record<string, string> = {
  invalid: 'Choose a supported instrument and timeframe.',
  save: 'The monitoring configuration could not be saved. Try again.',
  'not-found': 'That monitored pair no longer exists for this account.',
  configuration:
    'Monitoring storage is not configured. Contact the site administrator.',
};

const STATUS_MESSAGES: Record<string, string> = {
  added: 'Monitored pair added.',
  updated: 'Monitored pair updated.',
  removed: 'Monitored pair removed.',
};

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

interface MonitoringPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function MonitoringPage({ searchParams }: MonitoringPageProps) {
  const params = await searchParams;

  let userId: string | null = null;
  let userEmail = '';
  try {
    const supabase = await createClient();
    const { data } = await supabase.auth.getUser();
    userId = data.user?.id ?? null;
    userEmail = data.user?.email ?? '';
  } catch {
    userId = null;
  }
  if (!userId) redirect('/login?next=%2Fmonitoring');

  let pairs: MonitoringPairView[] = [];
  let loadError: string | null = null;

  if (!hasPersistenceConfiguration()) {
    loadError = ERROR_MESSAGES.configuration;
  } else {
    try {
      const records = await listMonitoringPairs(getPersistenceStore(), userId);
      pairs = records
        .map((record) => ({
          id: record.id,
          symbolId: record.symbolId,
          displayName:
            getSymbolConfig(record.symbolId)?.displayName ?? record.symbolId,
          timeframe: record.timeframe,
          enabled: record.enabled,
        }))
        .sort((a, b) => {
          const symbolOrder = a.displayName.localeCompare(b.displayName);
          return symbolOrder !== 0 ? symbolOrder : a.timeframe.localeCompare(b.timeframe);
        });
    } catch (error) {
      logMonitoringDiagnostic('monitoring_read', error);
      loadError = ERROR_MESSAGES.save;
    }
  }

  const errorCode = first(params.error);
  const statusCode = first(params.status);

  return (
    <main className="monitoring-shell">
      <header className="monitoring-header">
        <div className="monitoring-header-left">
          <Link href="/dashboard" className="monitoring-back">
            ← TERMINAL
          </Link>
          <h1>MONITORING CONFIGURATION</h1>
        </div>
        <div className="monitoring-header-right">
          {userEmail ? <span className="monitoring-email">{userEmail}</span> : null}
          <SignOutButton />
        </div>
      </header>

      <MonitoringConfig
        pairs={pairs}
        symbols={SUPPORTED_SYMBOLS.map((symbol) => ({
          id: symbol.id,
          displayName: symbol.displayName,
        }))}
        timeframes={TIMEFRAMES}
        actions={{
          add: addMonitoredPairAction,
          setEnabled: setMonitoredPairEnabledAction,
          remove: removeMonitoredPairAction,
        }}
        error={loadError ?? (errorCode ? ERROR_MESSAGES[errorCode] ?? null : null)}
        status={statusCode ? STATUS_MESSAGES[statusCode] ?? null : null}
      />
    </main>
  );
}
