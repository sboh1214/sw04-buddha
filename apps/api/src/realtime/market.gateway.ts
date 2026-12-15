import { Inject, Logger, type OnApplicationShutdown, UseFilters } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  type OnGatewayConnection,
  type OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import {
  MARKET_CHANNEL_PATTERN,
  RATE_LIMIT_WINDOW_SECONDS,
  REALTIME_MESSAGES_PER_WINDOW,
  REALTIME_NAMESPACE,
  REALTIME_ROOMS_MAX,
  RESYNC_EVENT,
  ACCOUNT_MATCH_EVENT,
  USER_CHANNEL_PATTERN,
  REALTIME_EXCEPTION_EVENT,
  errorEnvelope,
  marketChannel,
  marketBookEventSchema,
  marketRealtimeEventSchema,
  subscribeBodySchema,
  userChannel,
  userRealtimeEventSchema,
  type MarketBookEvent,
  type RealtimeEvent,
  type SubscribeBody,
} from '@buddha/shared';
import { fromNodeHeaders } from 'better-auth/node';
import { type Redis } from 'ioredis';
import { type DefaultEventsMap, type Namespace, type Socket } from 'socket.io';
import { AUTH, type Auth } from '../auth/auth.js';
import { AppError } from '../common/errors/app-error.js';
import { REDIS_SUBSCRIBER } from '../infra/redis/redis.provider.js';
import { OrderBookService } from '../trades/order-book.service.js';
import { RealtimeExceptionFilter } from './realtime-exception.filter.js';
import { RealtimeLatencyService } from './realtime-latency.service.js';

/** Keep-alive on the subscriber connection; unref'd so it never holds the process open. */
const PING_INTERVAL_MS = 30_000;
/** Delay before a rejected `psubscribe` is retried; exported so a test can wait one out. */
export const ARM_RETRY_MS = 1_000;
/**
 * How many times a handshake asks for the session before it gives up and admits the socket as
 * anonymous. Exported so a test can count the attempts rather than guess at them.
 *
 * Two, not more: the cost is paid on the ERROR path only (see `authenticate`), and a handshake
 * that waits is a screen that stays blank — this runs before Nest binds the socket's handlers.
 */
export const SESSION_LOOKUP_ATTEMPTS = 2;

/** Per-socket state. Every field is set by the handshake middleware, before any handler. */
interface RealtimeSocketData {
  /** From the handshake session; undefined for an anonymous socket (PLAN 8 admits those). */
  userId?: string;
  /** The `market:<id>` rooms this socket holds, for the REALTIME_ROOMS_MAX cap. */
  marketRooms: Set<string>;
  /** Messages counted in the window that ends at `windowEndsAt` (REALTIME_MESSAGES_PER_WINDOW). */
  messages: number;
  /** Epoch millis at which the message window rolls over and `messages` resets to zero. */
  windowEndsAt: number;
}

/**
 * Counts one message against this socket's window and answers how long the caller must wait,
 * or `null` while it is inside the bound (A-M4-5).
 *
 * A fixed window, like the Redis-backed limits: the first message of a window arms the next
 * boundary, and everything until then is counted against it. `Date.now()` is the right clock
 * here and the one place in this file it is — there is nothing to order against a database
 * write, only elapsed wall time on this process, and a monotonic reading would not survive the
 * socket outliving a clock step any better.
 */
export function overMessageRate(data: RealtimeSocketData, now: number): number | null {
  if (now >= data.windowEndsAt) {
    data.messages = 0;
    data.windowEndsAt = now + RATE_LIMIT_WINDOW_SECONDS * 1_000;
  }
  data.messages += 1;
  if (data.messages <= REALTIME_MESSAGES_PER_WINDOW) return null;
  return Math.max(1, Math.ceil((data.windowEndsAt - now) / 1_000));
}

/**
 * PLAN 7.5's `RATE_LIMITED` on the socket — the code the room cap deliberately did NOT use,
 * because it was reserved for this (A-M4-5).
 *
 * A socket.io PACKET middleware, not a check at the top of each handler, and that placement is
 * the whole point: a `@MessageBody({ schema })` parameter is validated by the global pipe
 * BEFORE the handler body runs, so a handler-level check would count only well-formed messages
 * and leave the flood this bound exists for — malformed payloads, whose validation is the
 * expensive part (A-M4-5's quadratic NUL sweep) — entirely uncounted.
 *
 * A refused packet is DROPPED (no `next()`) and answered on the existing refusal channel rather
 * than through `next(error)`, which socket.io turns into a socket-level `error` and a
 * disconnect: the connection has to survive, or a client that merely talked too fast would also
 * lose the public ticks it was quietly receiving.
 */
function installMessageRateLimit(client: RealtimeSocket): void {
  const message = `At most ${String(REALTIME_MESSAGES_PER_WINDOW)} messages per ${String(
    RATE_LIMIT_WINDOW_SECONDS,
  )} seconds`;
  client.use((_packet, next) => {
    const retryAfterSeconds = overMessageRate(client.data, Date.now());
    if (retryAfterSeconds === null) {
      next();
      return;
    }
    client.emit(
      REALTIME_EXCEPTION_EVENT,
      errorEnvelope('RATE_LIMITED', message, { retryAfterSeconds }),
    );
  });
}

type RealtimeSocket = Socket<
  DefaultEventsMap,
  DefaultEventsMap,
  DefaultEventsMap,
  RealtimeSocketData
>;
type RealtimeNamespace = Namespace<
  DefaultEventsMap,
  DefaultEventsMap,
  DefaultEventsMap,
  RealtimeSocketData
>;

/** One in-flight read and at most one trailing signal per watched room. */
interface BookRead {
  current: MarketBookEvent | undefined;
  pending: { signal: MarketBookEvent; room: Set<string> } | undefined;
}

/**
 * PLAN 8's consumer side: the API publishes an event to Redis after a status or balance change
 * commits (MarketPublisher, M3), and this gateway forwards it to the Socket.IO rooms of the
 * `/ws` namespace. Both paths coexist, and the whole multi-instance contract is one invariant:
 *
 *   EVERY emit driven by the domain Redis subscription is `.local`; only an emit from a
 *   request or a lifecycle context goes through the Redis adapter.
 *
 * Each instance holds the same two patterns, so each already has every event. Republishing one
 * through the adapter would deliver it N times to a client on N instances and cost N^2 adapter
 * messages per publish — and it is silent in single-instance dev, which is why the no-duplicate
 * test in market.gateway.test.ts pins it directly.
 *
 * Two fixed patterns rather than one SUBSCRIBE per room: joining a room stays a synchronous
 * in-process operation, so a `subscribe` never waits on a Redis round trip that could reject on
 * `commandTimeout`, and the reconnect re-arm of Q-M3-7 is two idempotent commands instead of a
 * rebuilt subscription set. The cost — every instance receives every market's events — is paid
 * back by the `adapter.rooms.get(channel)` check below, which drops a message for a market
 * nobody here watches for one Map lookup, before JSON.parse.
 */
@UseFilters(RealtimeExceptionFilter)
// A non-integer first argument sets PORT_METADATA 0, so the server attaches to the existing
// Fastify raw server instead of opening a second port.
@WebSocketGateway({ namespace: REALTIME_NAMESPACE })
export class MarketGateway
  implements
    OnGatewayInit<RealtimeNamespace>,
    OnGatewayConnection<RealtimeSocket>,
    OnApplicationShutdown
{
  private readonly logger = new Logger(MarketGateway.name);
  private namespace?: RealtimeNamespace;
  private ping?: NodeJS.Timeout;
  private retry?: NodeJS.Timeout;
  private armed = false;
  private arming = false;
  /** An arm has been rejected since the last successful one, so events were missed. */
  private gap = false;
  /** Shutdown has run; no further psubscribe and no further retry. */
  private stopped = false;
  private readonly bookReads = new Map<string, BookRead>();

  constructor(
    @Inject(AUTH) private readonly auth: Auth,
    @Inject(REDIS_SUBSCRIBER) private readonly subscriber: Redis,
    @Inject(OrderBookService) private readonly books: Pick<OrderBookService, 'book'>,
    @Inject(RealtimeLatencyService)
    private readonly latency: Pick<RealtimeLatencyService, 'record'>,
  ) {}

  afterInit(namespace: RealtimeNamespace): void {
    this.namespace = namespace;
    // A namespace middleware, not an async handleConnection: socket.io runs it before the
    // socket joins the namespace and before any packet is dispatched, so socket.data is
    // populated before a handler can read it. An async handleConnection returns at its first
    // await and would race a client that emits `subscribe` in the same tick.
    namespace.use((socket, next) => {
      void this.authenticate(socket, next);
    });
    // `/ws` is the only namespace this API speaks; a client that connects to the default one
    // is refused rather than left holding a socket that can never receive anything.
    namespace.server.of('/').use((_socket, next) => {
      next(new Error('unknown namespace'));
    });

    this.subscriber.on('pmessage', this.onChannelMessage);
    this.subscriber.on('close', this.discardBookReads);
    // ioredis re-issues CONFIRMED subscriptions on reconnect, but a psubscribe lost in flight
    // is dropped rather than resent (autoResendUnfulfilledCommands: false). Re-arming on every
    // `ready` is idempotent and covers exactly that gap (Q-M3-7).
    this.subscriber.on('ready', this.arm);
    this.arm();
    // socketTimeout arms only while a command is outstanding (A-M3-28), so a half-open
    // subscriber connection would otherwise stop delivering forever with nothing noticing.
    // PING is legal in subscriber mode; unref'd so it holds neither the process nor vitest open.
    this.ping = setInterval(() => {
      void this.subscriber.ping().catch(() => undefined);
    }, PING_INTERVAL_MS);
    this.ping.unref();
  }

  onApplicationShutdown(): void {
    // First, because clearing the timer is not enough on its own: an arm in flight right now
    // rejects AFTER this runs (on `commandTimeout`, or on the flush when RedisModule quits the
    // client), and an unguarded catch would then schedule a retry against a client whose status
    // is `end` — which ioredis rejects synchronously, scheduling another: one psubscribe and one
    // warning per ARM_RETRY_MS for the life of the process.
    this.stopped = true;
    this.discardBookReads();
    if (this.ping) clearInterval(this.ping);
    this.clearRetry();
    // RedisModule quits the connection itself; drop the listeners so a message arriving during
    // shutdown cannot emit into a namespace that is already closing.
    this.subscriber.off('pmessage', this.onChannelMessage);
    this.subscriber.off('close', this.discardBookReads);
    this.subscriber.off('ready', this.arm);
  }

  /** A pending retry must outlive neither the shutdown nor an arm that made it unnecessary. */
  private clearRetry(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
  }

  /**
   * `ready` alone is not enough: `commandTimeout` can reject a PSUBSCRIBE on a live-but-silent
   * Redis with no later `ready`, and the gateway would stay deaf for the life of the process.
   * A bounded retry closes that. Whenever an arm lands on a gap — the subscription was down
   * while the publisher (another connection, and under multi-instance another process) kept
   * publishing — the clients are told to re-read their REST snapshots (A-M3-19); `.local`,
   * because this runs on every instance.
   */
  private readonly arm = (): void => {
    if (this.stopped) return;
    // One arm in flight at a time. The eager arm above is queued when the client is still
    // connecting, and ioredis flushes that queue and THEN emits `ready` (setStatus defers the
    // emit a tick), so without this guard every boot would psubscribe twice and the second
    // completion would announce a gap that never existed. A rejected arm clears the flag, so
    // the retry below is unaffected — and an arm dropped by a reconnect is settled by
    // `commandTimeout` (redis.provider.ts), never left pending forever.
    if (this.arming) return;
    this.arming = true;
    void this.subscriber
      .psubscribe(MARKET_CHANNEL_PATTERN, USER_CHANNEL_PATTERN)
      .then(() => {
        this.arming = false;
        if (this.stopped) return;
        // The patterns are live again, so a retry queued by an earlier rejection has nothing
        // left to repair. Left pending it would psubscribe a second time and announce a gap
        // this arm has already closed — a duplicate resync storm from every client at once.
        this.clearRetry();
        // Two different gaps, and the flag pair is not redundant. `armed` catches the one a
        // reconnect makes: the first arm succeeded, the subscription was later lost, and this
        // is the re-arm. `gap` catches its mirror — a FAILED arm since the last successful one
        // (including a failed FIRST arm, where `armed` is still false). `app.init()` returns
        // whether or not the eager arm succeeded and `app.listen()` follows immediately, so
        // sockets connect and take their snapshots during the retry window; those are exactly
        // the clients that missed events, and `armed` alone would suppress their resync.
        if (this.armed || this.gap) {
          this.discardBookReads();
          this.namespace?.local.emit(RESYNC_EVENT);
        }
        this.gap = false;
        this.armed = true;
      })
      .catch((error: unknown) => {
        this.arming = false;
        // A rejection after shutdown is our own doing (RedisModule quits the client) and needs
        // neither a warning nor a retry: see onApplicationShutdown.
        if (this.stopped) return;
        // Whatever is published between here and the next successful arm is lost; that arm is
        // the only place that can say so.
        this.gap = true;
        this.discardBookReads();
        this.logger.warn(`psubscribe failed, retrying: ${String(error)}`);
        this.retry = setTimeout(this.arm, ARM_RETRY_MS);
        this.retry.unref();
      });
  };

  /**
   * The handshake's one and only reading of who this socket is. `handleConnection` joins
   * `user:<id>` from it and nothing re-reads it afterwards, so what this decides holds for the
   * life of the connection.
   *
   * A failed lookup is RETRIED before it degrades, and the reason is that the degradation is
   * silent and permanent. A signed-in socket admitted as anonymous never joins `user:<id>`,
   * `onChannelMessage` drops every balance and position event for it (`rooms.has(channel)` is
   * false), and nothing re-authenticates: the client opens one handshake per IDENTITY
   * (realtime-provider.tsx), and a session refetch that answers the same account rebuilds
   * nothing. The tab stays connected, stays subscribed, and quietly stops being told about its
   * own money until the transport itself drops.
   *
   * The retry is free for a visitor who is not signed in. better-auth reads the session cookie
   * FIRST and returns null without touching the adapter when there is none
   * (api/routes/session.mjs), so an anonymous handshake cannot reach this catch at all — every
   * socket that does presented a signed session cookie and is claiming an account.
   *
   * It still DEGRADES rather than refusing, and that is not timidity: `next(error)` on a
   * namespace middleware is a CONNECT_ERROR, and socket.io-client answers one with
   * `destroy()` — "clean subscriptions to avoid reconnections" (socket.js) — so the tab would
   * lose public ticks too, permanently, with no retry of its own. Refusing trades a silent
   * partial loss for a silent total one. PLAN 8 admits anonymous sockets; this keeps that true
   * while making it the answer of last resort.
   */
  private readonly authenticate = async (
    socket: RealtimeSocket,
    next: (error?: Error) => void,
  ): Promise<void> => {
    socket.data.marketRooms = new Set();
    socket.data.messages = 0;
    socket.data.windowEndsAt = 0;
    for (let attempt = 1; attempt <= SESSION_LOOKUP_ATTEMPTS; attempt += 1) {
      try {
        // The exact call SessionGuard makes; fromNodeHeaders is a pure loop over
        // IncomingHttpHeaders and needs no request object.
        const session = await this.auth.api.getSession({
          headers: fromNodeHeaders(socket.handshake.headers),
        });
        socket.data.userId = session?.user.id;
        break;
      } catch (error) {
        // The last attempt is the one that degrades; the earlier ones say so and try again.
        if (attempt < SESSION_LOOKUP_ATTEMPTS) {
          this.logger.warn(`handshake session lookup failed, retrying: ${String(error)}`);
          continue;
        }
        // `error`, not `warn`: every socket that reaches here presented a session cookie, so
        // this line means a signed-in account is about to stop being told about its own money
        // for the life of this connection. It is the only record that it happened.
        this.logger.error(`handshake session lookup failed, admitting anonymous: ${String(error)}`);
      }
    }
    next();
  };

  /**
   * Synchronous, so it completes before Nest binds this socket's message handlers: the
   * connection handler calls it and `subscribeMessages(...)` in one tick, so no message can
   * precede the join.
   */
  handleConnection(client: RealtimeSocket): void {
    installMessageRateLimit(client);
    const userId = client.data.userId;
    // Only the cookie-derived identity chooses a room. A claimed identity
    // can request a comparison, never a subscription or another user's data.
    if (userId !== undefined) void client.join(userChannel(userId));
    const expected: unknown = client.handshake.auth?.expectedAccountId;
    if (typeof expected === 'string') {
      client.emit(ACCOUNT_MATCH_EVENT, { socketId: client.id, matched: userId === expected });
    }
  }

  private readonly onChannelMessage = (pattern: string, channel: string, message: string): void => {
    const namespace = this.namespace;
    if (!namespace || this.stopped) return;
    // marketChannel()/userChannel() produce the Redis channel AND the room name, so the room is
    // known before the parse. `adapter.rooms` is the local room map even under the Redis adapter.
    const room = namespace.adapter.rooms.get(channel);
    if (!room) return;

    let payload: unknown;
    try {
      payload = JSON.parse(message);
    } catch {
      this.logger.warn(`dropped a non-JSON message on ${channel}`);
      return;
    }

    // Only this gateway may supply a book snapshot. Discard even a malformed
    // one before parsing the Redis signal, so it cannot suppress a fresh read.
    if (payload && typeof payload === 'object' && 'snapshot' in payload) delete payload.snapshot;

    // Parsing per family IS the authorization check: a `user:balance` published on a market
    // channel would otherwise be broadcast to every subscriber of that public room, and an
    // unvalidated `event.type` is an attacker-chosen emit name (socket.io throws on a reserved
    // one).
    const parsed =
      pattern === MARKET_CHANNEL_PATTERN
        ? marketRealtimeEventSchema.safeParse(payload)
        : userRealtimeEventSchema.safeParse(payload);
    if (!parsed.success) {
      this.logger.warn(`dropped a malformed ${pattern} event on ${channel}`);
      return;
    }

    const event = parsed.data;
    if (
      pattern === MARKET_CHANNEL_PATTERN &&
      'marketId' in event &&
      marketChannel(event.marketId) !== channel
    ) {
      this.logger.warn(`dropped a mismatched market event on ${channel}`);
      return;
    }
    if (event.type === 'market:book') {
      this.queueBook(namespace, channel, room, event);
      return;
    }
    // A status change forces a REST resync. An older in-flight read must
    // never restore executable depth after a pause or a close.
    if (event.type === 'market:status') this.discardBookRead(channel);
    // `.local`: see the invariant at the top of this file. Every event goes out reliably, the
    // tick included (#121, ADR-0116 10-6; A-M4-7 sent it volatile). Socket.IO drops a volatile
    // packet whenever the transport is not writable: over websocket while the packet before it is
    // still being written, over polling from the moment a packet answers the waiting GET until
    // the client's next one. An intake that fills publishes its tick beside its reliable
    // `market:book` and `market:trade`s, and Redis hands this subscriber a whole read in one
    // loop, so a volatile tick that followed another event of the read was lost on both
    // transports (on polling every time once it was deferred behind the book signal) — and the
    // tick is the one event that refreshes the statistics.
    // It is absolute and keyed by `tradeCount`, so a late or repeated one changes nothing.
    this.emitRoom(namespace, channel, event);
  };

  private emitRoom(namespace: RealtimeNamespace, channel: string, event: RealtimeEvent): void {
    namespace.local.to(channel).emit(event.type, event);
    if (event.type === 'market:trade') this.latency.record('trade', event.confirmedAt);
    if (event.type === 'market:book') this.latency.record('book', event.confirmedAt);
  }

  // Invalidate a stale result without releasing its in-flight slot. Even
  // across reconnects and replacement rooms, only one query can be running.
  private discardBookRead(channel: string): void {
    const read = this.bookReads.get(channel);
    if (!read) return;
    read.current = undefined;
    read.pending = undefined;
  }

  private readonly discardBookReads = (): void => {
    for (const channel of this.bookReads.keys()) this.discardBookRead(channel);
  };

  /**
   * #431. Read once for all local watchers. Signals can arrive late and
   * timestamps can tie. Serialize the actual reads and collapse signals
   * during each read into a single follow-up, so a burst stays bounded
   * and continuous trading still delivers updates.
   */
  private queueBook(
    namespace: RealtimeNamespace,
    channel: string,
    room: Set<string>,
    signal: MarketBookEvent,
  ): void {
    const active = this.bookReads.get(channel);
    if (active) {
      active.pending = { signal, room };
      return;
    }
    const read: BookRead = { current: undefined, pending: { signal, room } };
    this.bookReads.set(channel, read);
    void this.sendBooks(namespace, channel, read).catch(() => {
      this.logger.warn(`book delivery failed on ${channel}`);
    });
  }

  private async sendBooks(
    namespace: RealtimeNamespace,
    channel: string,
    read: BookRead,
  ): Promise<void> {
    try {
      while (read.pending) {
        const { signal, room } = read.pending;
        read.current = signal;
        read.pending = undefined;
        if (namespace.adapter.rooms.get(channel) !== room) continue;
        let event = signal;
        try {
          const snapshot = await this.books.book(signal.marketId);
          event = marketBookEventSchema.parse({ ...signal, snapshot });
        } catch {
          // Legacy signal-only fallback asks clients to resync. Never forward
          // database errors or internal order data through a public room.
          this.logger.warn(`book snapshot unavailable on ${channel}`);
        }
        // A gap, status change or shutdown invalidates the read. A room
        // emptied and rejoined under the same name has a different Set.
        if (read.current !== signal || namespace.adapter.rooms.get(channel) !== room) continue;
        this.emitRoom(namespace, channel, event);
      }
    } finally {
      if (this.bookReads.get(channel) === read) this.bookReads.delete(channel);
    }
  }

  /**
   * Joins the `market:<id>` rooms of the payload. No ack and no return value: the handler
   * answers only when it refuses, through RealtimeExceptionFilter's `exception` event.
   *
   * The schema rides on the parameter rather than being parsed inside the handler, because the
   * global `ApiValidationPipe` runs first either way: with no schema attached it passes the
   * value through and its NUL sweep is then the one place in the app that walks an unvalidated,
   * attacker-shaped structure — and that walk is quadratic in depth (it copies the path array at
   * every level), so 4 KB of nesting from an anonymous socket costs ~30 ms of blocked event loop
   * against ~0.02 ms for a legitimate 100-uuid body. Validating first bounds what the sweep can
   * ever see to those 100 ids; the pre-validation walk the pipe still does (`stripProtoKeys`) is
   * linear, and is what every REST body already pays. The refusal is unchanged: the pipe's
   * `exceptionFactory` (createValidationPipe) builds the same AppError with the PLAN 7.4 code
   * and the same `details` shape this handler used to build itself.
   *
   * `subscribeBodySchema` lower-cases the ids — A-M3-17's third boundary: an upper-case uuid
   * would join a room no publisher ever writes to, and the socket would sit silent rather than
   * fail.
   */
  @SubscribeMessage('subscribe')
  handleSubscribe(
    @ConnectedSocket() client: RealtimeSocket,
    @MessageBody({ schema: subscribeBodySchema }) body: SubscribeBody,
  ): void {
    // A dedicated Set, not socket.rooms: that one also holds the socket's own id room and the
    // user room, and a repeated marketId would double-count against the cap.
    const rooms = client.data.marketRooms;
    for (const marketId of body.marketIds) {
      const room = marketChannel(marketId);
      if (rooms.has(room)) continue;
      if (rooms.size >= REALTIME_ROOMS_MAX) {
        // VALIDATION_ERROR, still not RATE_LIMITED now that M6 has brought that code to the
        // socket: this is a bound on WHAT one connection may hold, not on how fast it asks.
        // Waiting does not help — the caller has to unsubscribe — and `details` naming the
        // field is what tells it so.
        throw new AppError('VALIDATION_ERROR', {
          message: `At most ${String(REALTIME_ROOMS_MAX)} markets per socket`,
          details: [{ path: ['marketIds'], message: 'subscription limit reached' }],
        });
      }
      void client.join(room); // in-memory and synchronous under both adapters
      rooms.add(room);
    }
  }

  /** Same payload and the same pipe-first reasoning as `handleSubscribe` above. */
  @SubscribeMessage('unsubscribe')
  handleUnsubscribe(
    @ConnectedSocket() client: RealtimeSocket,
    @MessageBody({ schema: subscribeBodySchema }) body: SubscribeBody,
  ): void {
    const rooms = client.data.marketRooms;
    for (const marketId of body.marketIds) {
      const room = marketChannel(marketId);
      if (!rooms.delete(room)) continue;
      void client.leave(room);
    }
  }
}
