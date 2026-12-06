'use client';

/**
 * Background push opt-in/opt-out for the authenticated dashboard.
 *
 * Browser permission is requested only from `enablePush`, which the UI calls
 * from a user click. An existing browser subscription is re-synced on mount so
 * a returning device with a still-valid session stays deliverable.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  disablePushNotifications,
  enablePushNotifications,
  getExistingPushSubscription,
  getNotificationPermission,
  isPushSupported,
  PushClientError,
  savePushSubscription,
  subscriptionToJSON,
} from '@/lib/push/client';

export type PushUiState =
  | 'checking'
  | 'unsupported'
  | 'unavailable'
  | 'denied'
  | 'disabled'
  | 'enabling'
  | 'disabling'
  | 'enabled'
  | 'error';

export interface UsePushNotificationsResult {
  state: PushUiState;
  supported: boolean;
  busy: boolean;
  enable: () => Promise<void>;
  disable: () => Promise<void>;
}

async function fetchVapidPublicKey(): Promise<string | null> {
  const response = await fetch('/api/push/vapid', { cache: 'no-store' });
  if (!response.ok) return null;
  const body = (await response.json()) as { publicKey?: unknown };
  return typeof body.publicKey === 'string' && body.publicKey.length > 0
    ? body.publicKey
    : null;
}

export function usePushNotifications(): UsePushNotificationsResult {
  const [state, setState] = useState<PushUiState>('checking');
  const [supported, setSupported] = useState(false);
  const mountedRef = useRef(false);
  const busyRef = useRef(false);
  const vapidKeyRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;

    if (!isPushSupported()) {
      setSupported(false);
      setState('unsupported');
      return () => {
        mountedRef.current = false;
      };
    }
    setSupported(true);

    const initialise = async () => {
      try {
        const publicKey = await fetchVapidPublicKey();
        if (!mountedRef.current) return;
        vapidKeyRef.current = publicKey;
        if (!publicKey) {
          setState('unavailable');
          return;
        }
        if (getNotificationPermission() === 'denied') {
          setState('denied');
          return;
        }

        const existing = await getExistingPushSubscription();
        if (!mountedRef.current) return;
        if (!existing) {
          setState('disabled');
          return;
        }

        await savePushSubscription(subscriptionToJSON(existing));
        if (mountedRef.current) setState('enabled');
      } catch {
        if (mountedRef.current) setState('error');
      }
    };

    void initialise();

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const enable = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setState('enabling');
    // Use the key prefetched on mount so the permission prompt still runs
    // within the click's transient user activation.
    const publicKey = vapidKeyRef.current ?? (await fetchVapidPublicKey());
    vapidKeyRef.current = publicKey;
    try {
      if (!publicKey) {
        setState('unavailable');
        return;
      }
      await enablePushNotifications(publicKey);
      if (mountedRef.current) setState('enabled');
    } catch (error) {
      if (!mountedRef.current) return;
      if (error instanceof PushClientError && error.code === 'permission-denied') {
        setState('denied');
      } else if (error instanceof PushClientError && error.code === 'unsupported') {
        setState('unsupported');
      } else {
        setState('error');
      }
    } finally {
      busyRef.current = false;
    }
  }, []);

  const disable = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setState('disabling');
    try {
      await disablePushNotifications();
      if (mountedRef.current) setState('disabled');
    } catch {
      if (mountedRef.current) setState('error');
    } finally {
      busyRef.current = false;
    }
  }, []);

  return {
    state,
    supported,
    busy:
      state === 'checking' ||
      state === 'enabling' ||
      state === 'disabling',
    enable,
    disable,
  };
}
