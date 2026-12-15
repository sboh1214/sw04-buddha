'use client';

import { onlineManager } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { useLiveConnection, type LiveConnection } from '@/components/realtime/connection';

const listen = (notify: () => void) => onlineManager.subscribe(notify);
const online = () => onlineManager.isOnline() && globalThis.navigator?.onLine !== false;

/** A visitor can inspect the book too, but sending requires this account's socket. */
export function orderConnectionReady(
  connection: LiveConnection | null,
  identity: string | null | undefined,
  available: boolean,
) {
  return available && connection !== null && connection.identity === identity;
}

/** UI state and the last check at the actual button press. Neither can send anything. */
export function useOrderConnection(identity: string | null | undefined) {
  const connection = useLiveConnection();
  const available = useSyncExternalStore(listen, online, () => false);
  const canSend = useCallback(
    () =>
      typeof identity === 'string' &&
      orderConnectionReady(connection, identity, online()) &&
      connection?.isConnected() === true,
    [connection, identity],
  );
  return { connected: orderConnectionReady(connection, identity, available), canSend };
}
