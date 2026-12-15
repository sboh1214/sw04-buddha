import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccountHandshake } from './account-handshake';
import type { LiveConnection } from './connection';

function setup() {
  const publish = vi.fn<(connection: LiveConnection | null) => void>();
  const socket = { connected: true, id: 'first', disconnect: vi.fn(), connect: vi.fn() };
  const recover = vi.fn();
  const mismatch = vi.fn<(retry: (() => void) | null) => void>();
  const guard = createAccountHandshake(socket, 'buyer', publish, { recover, mismatch });
  socket.disconnect.mockImplementation(guard.reset);
  const reply = (matched: boolean) => guard.onReply({ socketId: socket.id, matched });
  return { socket, guard, publish, reply, recover, mismatch };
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

  it('defers private snapshots and user events until the exact socket is verified', () => {
    const { guard, reply, recover, mismatch, socket } = setup();
    expect(guard.isVerified()).toBe(false);
    reply(true);
    expect(guard.isVerified()).toBe(true);
    expect(recover).not.toHaveBeenCalled(); // ordinary bootstrap
    guard.reset();
    for (const id of ['two', 'three', 'four']) {
      socket.id = id;
      guard.requestRecovery(); // reconnect
      reply(false);
      reply(false);
      guard.requestRecovery(); // missed events signal
      guard.onReply({ socketId: 'first', matched: true });
      expect(guard.isVerified()).toBe(false);
      expect(recover).not.toHaveBeenCalled();
      vi.runAllTimers();
    }
    expect(mismatch).toHaveBeenCalledTimes(3);
    reply(true);
    expect(guard.isVerified()).toBe(true);
    expect(recover).toHaveBeenCalledTimes(1);
    guard.requestRecovery();
    expect(recover).toHaveBeenCalledTimes(2);
    socket.id = 'replacement';
    expect(guard.isVerified()).toBe(false);
  });

  it('drops early user payloads, replacing them with a fresh read only on a match', () => {
    const { guard, reply, recover } = setup();
    expect(guard.acceptEvent()).toBe(false);
    expect(guard.acceptEvent()).toBe(false);
    expect(recover).not.toHaveBeenCalled();
    reply(true);
    expect(recover).toHaveBeenCalledTimes(1);
    expect(guard.acceptEvent()).toBe(true);
    reply(false);
    expect(guard.acceptEvent()).toBe(false);
    expect(recover).toHaveBeenCalledTimes(1);
  });

  it('offers one manual verification per failure after the automatic retries', () => {
    const { guard, socket, reply, mismatch, recover } = setup();
    for (const id of ['one', 'two']) {
      socket.id = id;
      reply(false);
      expect(mismatch).toHaveBeenLastCalledWith(null);
      vi.runAllTimers();
    }
    socket.id = 'third';
    reply(false);
    const manual = mismatch.mock.calls.at(-1)![0]!;
    manual();
    manual();
    expect(socket.connect).toHaveBeenCalledTimes(3);
    expect(guard.isVerified()).toBe(false);
    expect(recover).not.toHaveBeenCalled();
    socket.id = 'fourth';
    reply(false);
    vi.runAllTimers();
    const stale = mismatch.mock.calls.at(-1)![0]!;
    reply(true);
    stale();
    expect(socket.connect).toHaveBeenCalledTimes(3);
    expect(guard.isVerified()).toBe(true);
  });

  it('revokes a manual retry on session change even if the socket id has not changed yet', () => {
    const { guard, socket, reply, mismatch } = setup();
    for (const id of ['one', 'two', 'three']) {
      socket.id = id;
      reply(false);
      vi.runAllTimers();
    }
    const retry = mismatch.mock.calls.at(-1)![0]!;
    guard.reset();
    retry();
    expect(socket.connect).toHaveBeenCalledTimes(2);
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
