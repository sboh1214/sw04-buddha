import type { LiveConnection } from './connection';

// A failed gateway lookup can leave an otherwise healthy public connection
// open. Each reconnect also refreshes public data, so bound retries per
// account and reset the allowance only on a verified match.
const RETRY_MS = [1_000, 4_000] as const;

interface HandshakeSocket {
  id: string | undefined;
  connected: boolean;
  disconnect(): void;
  connect(): void;
}

export function createAccountHandshake(
  socket: HandshakeSocket,
  identity: string,
  publish: (connection: LiveConnection | null) => void,
  account: {
    recover: () => void;
    mismatch: (retry: (() => void) | null) => void;
  },
) {
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: LiveConnection | null = null;
  let failed: (() => void) | null = null;
  let owed = false;

  const isVerified = () => active?.isConnected() === true;

  // Coalesce gaps during verification. No identity-specific HTTP reads
  // until this socket is known to belong to the tab's account.
  function requestRecovery() {
    owed = !isVerified();
    if (!owed) account.recover();
  }

  function reset() {
    clearTimeout(timer);
    timer = undefined;
    active = null;
    failed = null;
    owed = false;
  }

  function onReply(reply: unknown) {
    const id = socket.id;
    if (
      !socket.connected ||
      !id ||
      !reply ||
      typeof reply !== 'object' ||
      !('socketId' in reply) ||
      reply.socketId !== id ||
      !('matched' in reply) ||
      typeof reply.matched !== 'boolean'
    )
      return;

    if (reply.matched) {
      const recover = owed;
      reset();
      attempt = 0;
      const verified: LiveConnection = {
        identity,
        isConnected: () => active === verified && socket.connected && socket.id === id,
      };
      active = verified;
      if (recover) account.recover();
      publish(verified);
      return;
    }

    if (failed) return;
    active = null;
    owed = true;
    publish(null);
    const delay = RETRY_MS[attempt];
    // A manual press after the bounded retries reopens only this socket
    // once. It never restores the automatic budget or replays an order.
    const retry = () => {
      if (failed !== retry || !socket.connected || socket.id !== id) return;
      failed = null;
      if (delay !== undefined) attempt++;
      socket.disconnect();
      socket.connect();
    };
    failed = retry;
    if (delay !== undefined) timer = setTimeout(retry, delay);
    account.mismatch(delay === undefined ? retry : null);
  }

  // A user event between joining a room and receiving the match cannot
  // be replayed safely. Re-read once after verification instead.
  function acceptEvent() {
    if (isVerified()) return true;
    owed = true;
    return false;
  }

  return { onReply, reset, isVerified, requestRecovery, acceptEvent };
}
