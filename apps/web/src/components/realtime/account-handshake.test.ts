import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccountHandshake } from './account-handshake';
import type { LiveConnection } from './connection';

function setup() {
  const publish = vi.fn<(connection: LiveConnection | null) => void>();
  const socket = { connected: true, id: 'first', disconnect: vi.fn(), connect: vi.fn() };
  const guard = createAccountHandshake(socket, 'buyer', publish);
  socket.disconnect.mockImplementation(guard.reset);
  const reply = (matched: boolean) => guard.onReply({ socketId: socket.id, matched });
  return { socket, guard, publish, reply };
}

describe('order account handshake (#463)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries anonymous admission but waits for a positive reply on the new connection', () => {
    const { guard, publish, socket, reply } = setup();
    reply(false);
    reply(false);
    vi.advanceTimersByTime(999);
    expect(socket.disconnect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(socket.disconnect).toHaveBeenCalledTimes(1);
    expect(socket.connect).toHaveBeenCalledTimes(1);
    socket.id = 'next';
    guard.onReply({ socketId: 'first', matched: true });
    guard.onReply({ socketId: 'next', matched: 'true' });
    expect(publish.mock.calls.every(([connection]) => connection === null)).toBe(true);
    reply(true);
    const live = publish.mock.calls.at(-1)?.[0];
    expect(live?.identity).toBe('buyer');
    expect(live?.isConnected()).toBe(true);
    socket.id = 'other';
    expect(live?.isConnected()).toBe(false);
  });

  it('bounds retries across disconnects and only restores them after verification', () => {
    const { publish, socket, reply } = setup();
    for (const id of ['one', 'two', 'three', 'four']) {
      socket.id = id;
      reply(false);
      vi.runAllTimers();
    }
    expect(socket.connect).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenLastCalledWith(null);
    reply(true);
    const live = publish.mock.calls.at(-1)?.[0];
    expect(live?.isConnected()).toBe(true);
    reply(false);
    expect(live?.isConnected()).toBe(false);
    vi.runAllTimers();
    expect(socket.connect).toHaveBeenCalledTimes(3);
  });

  it('cancels retries on a match, disconnect or account change', () => {
    const { guard, socket, publish, reply } = setup();
    reply(false);
    reply(true);
    vi.runAllTimers();
    expect(publish.mock.calls.at(-1)?.[0]?.isConnected()).toBe(true);
    reply(false);
    guard.reset();
    vi.runAllTimers();
    reply(false);
    socket.id = 'new';
    vi.runAllTimers();
    socket.connected = false;
    reply(true);
    expect(publish).toHaveBeenLastCalledWith(null);
    expect(socket.disconnect).not.toHaveBeenCalled();
    expect(socket.connect).not.toHaveBeenCalled();
  });
});
