/**
 * MarketPublisher against the docker `test` profile Redis (TEST_REDIS_URL). A second ioredis
 * client subscribes exactly the way the M4 gateway will, so this pins the channel names and
 * the wire format (JSON of the @buddha/shared event schemas).
 */
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { Logger } from '@nestjs/common';
import { marketChannel, notificationEvent, realtimeEventSchema, userChannel } from '@buddha/shared';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  REDIS,
  REDIS_COMMAND_TIMEOUT_MS,
  REDIS_SOCKET_TIMEOUT_MS,
  createRedisClient,
} from '../infra/redis/redis.provider.js';
import { createTestApp, type TestApp } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';
import { sleep, waitForMessages } from '../test/wait.js';
import { MarketPublisher } from './market-publisher.js';

const MARKET_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

/** RESP arrays → argv; enough for the ioredis handshake and PUBLISH. */
function parseResp(buffer: Buffer): { commands: string[][]; rest: Buffer } {
  const commands: string[][] = [];
  let offset = 0;
  while (offset < buffer.length) {
    const lineEnd = buffer.indexOf('\r\n', offset);
    if (lineEnd < 0) break;
    const count = Number(buffer.toString('latin1', offset + 1, lineEnd));
    let pos = lineEnd + 2;
    const args: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const lenEnd = buffer.indexOf('\r\n', pos);
      if (lenEnd < 0) return { commands, rest: buffer.subarray(offset) };
      const len = Number(buffer.toString('latin1', pos + 1, lenEnd));
      const start = lenEnd + 2;
      if (buffer.length < start + len + 2) return { commands, rest: buffer.subarray(offset) };
      args.push(buffer.toString('utf8', start, start + len));
      pos = start + len + 2;
    }
    commands.push(args);
    offset = pos;
  }
  return { commands, rest: buffer.subarray(offset) };
}

/**
 * A Redis that completes the handshake (+OK to HELLO, CLIENT SETINFO and the INFO ready check)
 * and then answers nothing from the first PUBLISH on — a live server that stopped serving.
 * Records the channels it was asked to publish on, in wire order.
 */
function listenStalledRedis(): Promise<{
  port: number;
  publishes: string[];
  connections: () => number;
  close(): Promise<void>;
}> {
  const publishes: string[] = [];
  const sockets = new Set<Socket>();
  let connections = 0;
  const server = createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    let buffer: Buffer = Buffer.alloc(0);
    let stalled = false;
    socket.on('data', (chunk: Buffer) => {
      const parsed = parseResp(Buffer.concat([buffer, chunk]));
      buffer = parsed.rest;
      for (const [name = '', channel = ''] of parsed.commands) {
        if (name.toUpperCase() === 'PUBLISH') {
          stalled = true;
          publishes.push(channel);
        } else if (!stalled) {
          socket.write('+OK\r\n');
        }
      }
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: (server.address() as AddressInfo).port,
        publishes,
        connections: () => connections,
        close: () =>
          new Promise((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          }),
      }),
    ),
  );
}

/**
 * One client event as a promise. Not `events.once`: ioredis emits `error` on every failed
 * (re)connect, which `events.once` turns into a rejection.
 */
function nextEvent(client: Redis, event: 'ready' | 'close'): Promise<void> {
  return new Promise((resolve) => client.once(event, () => resolve()));
}

describe('MarketPublisher: a failed publish', () => {
  it('logs a member’s by its kind, once per event, never naming the member (#54)', async () => {
    // A reply error whose message names the channel, as Redis 7.2's ACL refusal does.
    const members = ['member-a-7f3c', 'member-b-91d2', 'member-c-0aa1'];
    const refusing = {
      publish: (channel: string) =>
        Promise.reject(
          new Error(`NOPERM User default has no permissions to access the '${channel}' channel`),
        ),
    } as unknown as Redis;
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const publisher = new MarketPublisher(refusing);
      const at = new Date('2026-11-22T00:00:00.000Z');
      await publisher.publishBook([MARKET_ID], at);
      await Promise.all(members.map((id) => publisher.publishUser(id, notificationEvent(at))));
      // The next event is a line of its own.
      await publisher.publishUser(members[0]!, notificationEvent(new Date(at.getTime() + 1)));
      const lines = warn.mock.calls.map(([message]) => String(message));
      expect(lines).toEqual([
        // A market's channel as it is.
        `publish to ${marketChannel(MARKET_ID)} failed (market:book): Error: NOPERM User default ` +
          `has no permissions to access the '${marketChannel(MARKET_ID)}' channel`,
        'publish to user failed (user:notification): Error: NOPERM User default has no ' +
          "permissions to access the 'user:<member>' channel",
        'publish to user failed (user:notification): Error: NOPERM User default has no ' +
          "permissions to access the 'user:<member>' channel",
      ]);
      for (const id of members) expect(lines.join('\n')).not.toContain(id);
    } finally {
      warn.mockRestore();
    }
  });
});

describe.skipIf(!hasTestInfra)('MarketPublisher (integration)', () => {
  let t: TestApp;
  let subscriber: Redis;

  beforeAll(async () => {
    t = await createTestApp();
    subscriber = new Redis(process.env.TEST_REDIS_URL!, { maxRetriesPerRequest: 1 });
    await subscriber.subscribe(marketChannel(MARKET_ID), userChannel('user-1'));
  });
  afterAll(async () => {
    await subscriber?.quit();
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });

  it('publishes market and user events as JSON on the PLAN 8 channels', async () => {
    const received: { channel: string; message: string }[] = [];
    subscriber.on('message', (channel, message) => received.push({ channel, message }));
    const publisher = t.app.get(MarketPublisher);
    const ts = new Date().toISOString();

    await publisher.publishMarket(MARKET_ID, {
      type: 'market:tick',
      marketId: MARKET_ID,
      fillId: '7',
      quantity: 100,
      lastPrice: 52,
      volumeCoin: '5125',
      tradeCount: 1,
      traderCount: 3,
      statsRevision: '1',
      ts,
    });
    await publisher.publishUser('user-1', {
      type: 'user:balance',
      availableCoin: '4875',
      lockedCoin: '0',
      ledgerEntryId: '2',
      ts,
    });

    await new Promise<void>((resolve, reject) => {
      const started = Date.now();
      const poll = () => {
        if (received.length >= 2) return resolve();
        if (Date.now() - started > 5_000) return reject(new Error('events not received'));
        setTimeout(poll, 20);
      };
      poll();
    });

    expect(received.map((r) => r.channel)).toEqual([
      marketChannel(MARKET_ID),
      userChannel('user-1'),
    ]);
    // The gateway and the browser parse with the shared schema: the wire format is the DTO.
    for (const { message } of received) {
      expect(realtimeEventSchema.safeParse(JSON.parse(message)).success).toBe(true);
    }
    expect(JSON.parse(received[0]!.message)).toMatchObject({ type: 'market:tick', lastPrice: 52 });
  });

  it('publishes market:book once per market however often it is named, and nothing for none (#179)', async () => {
    const other = '3f2504e0-4f89-41d3-9a0c-0305e82c3302';
    const received: { channel: string; message: string }[] = [];
    const listener = (channel: string, message: string) => received.push({ channel, message });
    await subscriber.subscribe(marketChannel(other));
    subscriber.on('message', listener);
    try {
      const publisher = t.app.get(MarketPublisher);
      const at = new Date('2026-05-01T00:00:00.000Z');
      await publisher.publishBook([], at);
      const before = Date.now();
      await publisher.publishBook([MARKET_ID, other, MARKET_ID], at);
      const after = Date.now();
      await waitForMessages(received, 2, 'market:book');
      await sleep(100);
      expect(
        received.map(({ channel, message }) => [channel, JSON.parse(message) as unknown]),
      ).toEqual(
        [MARKET_ID, other].map((marketId) => [
          marketChannel(marketId),
          {
            type: 'market:book',
            marketId,
            ts: at.toISOString(),
            confirmedAt: expect.stringMatching(
              /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
            ) as string,
          },
        ]),
      );
      for (const { message } of received) {
        const event = realtimeEventSchema.parse(JSON.parse(message));
        if (event.type !== 'market:book') throw new Error('Expected book signal');
        expect(Date.parse(event.confirmedAt!)).toBeGreaterThanOrEqual(before);
        expect(Date.parse(event.confirmedAt!)).toBeLessThanOrEqual(after);
      }
    } finally {
      subscriber.off('message', listener);
      await subscriber.unsubscribe(marketChannel(other));
    }
  });

  it('timestamps a public trade at publication without overwriting its execution time', async () => {
    const received: string[] = [];
    const listener = (_channel: string, message: string) => received.push(message);
    subscriber.on('message', listener);
    const trade = {
      type: 'market:trade' as const,
      marketId: MARKET_ID,
      fillId: '21',
      outcome: 'YES' as const,
      priceCoin: 52,
      yesPriceCoin: 52,
      qty: 3,
      amountCoin: '156',
      ts: '2026-05-01T10:00:00.123Z',
    };
    try {
      const before = Date.now();
      await t.app.get(MarketPublisher).publishMarket(MARKET_ID, trade);
      const after = Date.now();
      await waitForMessages(received, 1, 'market:trade');
      const message: unknown = JSON.parse(received[0]!);
      const event = realtimeEventSchema.parse(message);
      if (event.type !== 'market:trade') throw new Error('Expected trade signal');
      const stamp = Date.parse(event.confirmedAt!);
      expect(stamp).toBeGreaterThanOrEqual(before);
      expect(stamp).toBeLessThanOrEqual(after);
      expect(message).toEqual({ ...trade, confirmedAt: new Date(stamp).toISOString() });
      expect(trade).not.toHaveProperty('confirmedAt');
    } finally {
      subscriber.off('message', listener);
    }
  });

  it('never throws after the transaction has committed: a dead Redis is logged, not raised', async () => {
    const dead = new Redis('redis://127.0.0.1:1', {
      maxRetriesPerRequest: 0,
      enableOfflineQueue: false,
      lazyConnect: true,
    });
    dead.on('error', () => undefined);
    const publisher = new MarketPublisher(dead);
    await expect(
      publisher.publishUser('user-2', {
        type: 'user:balance',
        availableCoin: '1',
        lockedCoin: '0',
        ledgerEntryId: '1',
        ts: new Date().toISOString(),
      }),
    ).resolves.toBeUndefined();
    await expect(publisher.publishBook([MARKET_ID], new Date())).resolves.toBeUndefined();
    dead.disconnect();
  });

  it('bounds the wait when Redis keeps the connection but stops answering (commandTimeout)', async () => {
    // A server that accepts and never replies — not even to the ready check — so the PUBLISH
    // sits in the offline queue: the bound covers that queue as well as a reply that never
    // comes on a ready connection. Neither connectTimeout nor maxRetriesPerRequest ends this
    // wait; before commandTimeout the publish (and the HTTP response behind it) hung forever.
    const server = createServer((socket) => socket.on('data', () => undefined));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const stalled = createRedisClient(`redis://127.0.0.1:${String(port)}`, {
      // Long enough that this test measures `commandTimeout` alone: the socket bound is the
      // next test's subject.
      commandTimeoutMs: 300,
      socketTimeoutMs: 5_000,
    });
    const publisher = new MarketPublisher(stalled);
    const started = Date.now();
    try {
      await expect(
        publisher.publishUser('user-3', {
          type: 'user:balance',
          availableCoin: '1',
          lockedCoin: '0',
          ledgerEntryId: '1',
          ts: new Date().toISOString(),
        }),
      ).resolves.toBeUndefined();
      const elapsed = Date.now() - started;
      expect(elapsed).toBeGreaterThanOrEqual(250); // the timer, not an immediate rejection
      expect(elapsed).toBeLessThan(2_000);
    } finally {
      stalled.disconnect();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    // The app's shared client carries the production bound.
    expect(t.app.get<Redis>(REDIS).options.commandTimeout).toBe(REDIS_COMMAND_TIMEOUT_MS);
  });

  it('bounds a PUBLISH whose reply never comes on a ready connection, once per batch', async () => {
    // The connection stays 'ready' (a timeout rejects the caller, not the socket), and the
    // services' shape — events issued back to back, awaited together — pays one bound for
    // the batch while the wire keeps the call order.
    const server = await listenStalledRedis();
    const stalled = createRedisClient(`redis://127.0.0.1:${String(server.port)}`, {
      commandTimeoutMs: 300,
      socketTimeoutMs: 5_000,
    });
    try {
      await new Promise<void>((resolve) => stalled.once('ready', resolve));
      const publisher = new MarketPublisher(stalled);
      const ts = new Date().toISOString();
      const balance = {
        type: 'user:balance' as const,
        availableCoin: '1',
        lockedCoin: '0',
        ledgerEntryId: '1',
        ts,
      };

      let started = Date.now();
      await expect(publisher.publishUser('user-3', balance)).resolves.toBeUndefined();
      let elapsed = Date.now() - started;
      expect(elapsed).toBeGreaterThanOrEqual(250);
      expect(elapsed).toBeLessThan(1_500);
      expect(stalled.status).toBe('ready');

      started = Date.now();
      await Promise.all([
        publisher.publishMarket(MARKET_ID, {
          type: 'market:tick',
          marketId: MARKET_ID,
          fillId: '7',
          quantity: 100,
          lastPrice: 52,
          volumeCoin: '5125',
          tradeCount: 1,
          traderCount: 3,
          statsRevision: '1',
          ts,
        }),
        publisher.publishUser('user-3', balance),
        publisher.publishUser('user-4', balance),
      ]);
      elapsed = Date.now() - started;
      expect(elapsed).toBeLessThan(700); // one bound, not three
      expect(server.publishes).toEqual([
        userChannel('user-3'),
        marketChannel(MARKET_ID),
        userChannel('user-3'),
        userChannel('user-4'),
      ]);
    } finally {
      stalled.disconnect();
      await server.close();
    }
  });

  it('drops the stalled backlog by closing the socket, and does not republish it', async () => {
    // `commandTimeout` frees the caller but not the queue entry: it leaves `commandQueue`
    // only when a reply arrives or the socket closes, so on a connection that answered the
    // handshake and then went silent every later publish added one more (each holding its
    // event). `socketTimeout` closes such a connection, and `autoResendUnfulfilledCommands:
    // false` is the other half of that decision — the default replays the timed-out
    // PUBLISHes on the new socket, and a client listing `market:trade` rows would have to drop
    // each repeat by its `fillId` (`market:book` carries no key at all).
    const server = await listenStalledRedis();
    const stalled = createRedisClient(`redis://127.0.0.1:${String(server.port)}`, {
      commandTimeoutMs: 200,
      socketTimeoutMs: 600,
    });
    try {
      await nextEvent(stalled, 'ready');
      const publisher = new MarketPublisher(stalled);
      const ts = new Date().toISOString();
      // One fill's worth of market events, issued back to back as a publisher issues them.
      await Promise.all([
        publisher.publishMarket(MARKET_ID, {
          type: 'market:tick',
          marketId: MARKET_ID,
          fillId: '7',
          quantity: 100,
          lastPrice: 52,
          volumeCoin: '5125',
          tradeCount: 1,
          traderCount: 3,
          statsRevision: '1',
          ts,
        }),
        publisher.publishMarket(MARKET_ID, {
          type: 'market:trade',
          marketId: MARKET_ID,
          fillId: '7',
          outcome: 'NO',
          priceCoin: 48,
          yesPriceCoin: 52,
          qty: 100,
          amountCoin: '4800',
          ts,
        }),
      ]);
      expect(server.publishes).toHaveLength(2);

      // The silent socket is dropped and the client comes back on a new one. On HEAD this
      // never resolves: the connection stays 'ready' with the two entries still queued.
      await nextEvent(stalled, 'close');
      await nextEvent(stalled, 'ready');
      stalled.disconnect(); // stop the loop before asserting: the mock stays silent
      expect(server.connections()).toBeGreaterThanOrEqual(2);
      // The reconnect does not replay them — that would be two duplicate market events.
      expect(server.publishes).toHaveLength(2);
      expect((stalled as unknown as { commandQueue: { length: number } }).commandQueue.length).toBe(
        0,
      );
    } finally {
      stalled.disconnect();
      await server.close();
    }
  });

  it('leaves an idle connection alone and carries both bounds on the shared client', async () => {
    // The socket bound is armed only while a command is outstanding and cleared by any byte
    // that arrives, so an idle client — and, in M4, a subscriber waiting for messages — is
    // never dropped by it.
    const idle = createRedisClient(process.env.TEST_REDIS_URL!, {
      commandTimeoutMs: 300,
      socketTimeoutMs: 300,
    });
    try {
      await nextEvent(idle, 'ready');
      await sleep(1_000);
      expect(idle.status).toBe('ready');
      expect(await idle.ping()).toBe('PONG');
    } finally {
      await idle.quit();
    }

    const shared = t.app.get<Redis>(REDIS).options;
    expect(shared.socketTimeout).toBe(REDIS_SOCKET_TIMEOUT_MS);
    expect(shared.autoResendUnfulfilledCommands).toBe(false);
    // A slow reply must fail on the caller's own bound and leave the connection up.
    expect(REDIS_SOCKET_TIMEOUT_MS).toBeGreaterThan(REDIS_COMMAND_TIMEOUT_MS);
  });
});
