'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import type { MonitoredPairRecord } from '@/lib/persistence/store';
import { getPersistenceStore } from '@/lib/persistence/server';
import { createClient } from '@/lib/supabase/server';
import { MonitoringConfigValidationError } from '@/lib/monitoring/config';
import { logMonitoringDiagnostic } from '@/lib/monitoring/diagnostics';
import {
  addMonitoringPair,
  removeMonitoringPair,
  setMonitoringPairEnabled,
} from '@/lib/monitoring/service';

async function requireUserId(): Promise<string> {
  let userId: string | null = null;
  try {
    const supabase = await createClient();
    const { data } = await supabase.auth.getUser();
    userId = data.user?.id ?? null;
  } catch {
    redirect('/login?error=configuration');
  }
  if (!userId) redirect('/login?next=%2Fmonitoring');
  return userId;
}

function monitoringStore() {
  try {
    return getPersistenceStore();
  } catch {
    redirect('/monitoring?error=configuration');
  }
}

export async function addMonitoredPairAction(formData: FormData): Promise<void> {
  const userId = await requireUserId();
  const store = monitoringStore();

  try {
    await addMonitoringPair(store, userId, {
      symbolId: formData.get('symbolId'),
      timeframe: formData.get('timeframe'),
      enabled: true,
    });
  } catch (error) {
    if (error instanceof MonitoringConfigValidationError) {
      redirect('/monitoring?error=invalid');
    }
    logMonitoringDiagnostic('monitoring_save', error);
    redirect('/monitoring?error=save');
  }

  revalidatePath('/monitoring');
  redirect('/monitoring?status=added');
}

export async function setMonitoredPairEnabledAction(
  formData: FormData
): Promise<void> {
  const userId = await requireUserId();
  const store = monitoringStore();

  let updated: MonitoredPairRecord | null = null;
  try {
    updated = await setMonitoringPairEnabled(
      store,
      userId,
      formData.get('pairId'),
      formData.get('enabled')
    );
  } catch (error) {
    if (error instanceof MonitoringConfigValidationError) {
      redirect('/monitoring?error=invalid');
    }
    logMonitoringDiagnostic('monitoring_save', error);
    redirect('/monitoring?error=save');
  }

  if (!updated) redirect('/monitoring?error=not-found');
  revalidatePath('/monitoring');
  redirect('/monitoring?status=updated');
}

export async function removeMonitoredPairAction(
  formData: FormData
): Promise<void> {
  const userId = await requireUserId();
  const store = monitoringStore();

  let removed = false;
  try {
    removed = await removeMonitoringPair(store, userId, formData.get('pairId'));
  } catch (error) {
    if (error instanceof MonitoringConfigValidationError) {
      redirect('/monitoring?error=invalid');
    }
    logMonitoringDiagnostic('monitoring_save', error);
    redirect('/monitoring?error=save');
  }

  if (!removed) redirect('/monitoring?error=not-found');
  revalidatePath('/monitoring');
  redirect('/monitoring?status=removed');
}
