import type { LiveConnection } from './connection';

// A failed gateway lookup can leave an otherwise healthy public connection
// open. Each new handshake also resnapshots the tab, so bound retries per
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
) {
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: LiveConnection | null = null;

  function reset() {
    clearTimeout(timer);
    timer = undefined;
    active = null;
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
      reset();
      attempt = 0;
      const verified: LiveConnection = {
        identity,
        isConnected: () => active === verified && socket.connected && socket.id === id,
      };
      active = verified;
      publish(verified);
      return;
    }

    active = null;
    publish(null);
    const delay = RETRY_MS[attempt];
    if (timer !== undefined || delay === undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (!socket.connected || socket.id !== id) return;
      attempt++;
      socket.disconnect();
      socket.connect();
    }, delay);
  }

  return { onReply, reset };
}
