'use client';

import { createContext, useContext } from 'react';
import type { SessionIdentity } from '@/components/auth/session-cache-guard';

// Independent of the room registry. Joining a market or having no resnapshot
// pending does not mean the socket has completed its first handshake.
export type LiveConnection = {
  identity: SessionIdentity;
  // Recheck on the action itself, even before a disconnect has rendered.
  isConnected: () => boolean;
};
export const ConnectionContext = createContext<LiveConnection | null>(null);

// Separate from live status: a retryable socket is still disconnected for orders.
export const ConnectionRetryContext = createContext<(() => void) | null>(null);

export function useLiveConnection() {
  return useContext(ConnectionContext);
}
