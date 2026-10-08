import pg from 'pg';
import type { Pool } from 'pg';
import { LiveTopic, type LiveSignal } from '@liveattendance/shared';
import type { Push } from './push.service.js';

/**
 * The live channel — telling an OPEN console that something it is showing has changed.
 *
 * WHAT WAS MISSING. Everything cross-person in this product is a database row, a push,
 * and a badge polled once a minute. The push reaches a phone in a pocket; the poll
 * reaches a badge within sixty seconds; and the list somebody is actually looking at is
 * reached by neither — an owner sitting on Requests saw a new leave request only by
 * reloading the page. This is the third channel: the one for a screen that is open.
 *
 * A SIGNAL, NEVER THE DATA — see LiveTopic in the shared package. Nothing below carries
 * a name, a date or a count, so nothing below needs an RLS policy of its own: a console
 * told "requests changed" re-reads its list through the route it always used.
 *
 * THREE PIECES, AND WHY THEY ARE SEPARATE.
 *
 *   publish   one `pg_notify`. Any process holding a pool can do it — the API, and the
 *             sync worker, which raises a shared-device alert from a drained punch and
 *             has no browsers connected to it at all.
 *   listen    one dedicated connection per API process, LISTENing on the channel.
 *   hub       this process's open streams, and who each one belongs to.
 *
 * POSTGRES IS THE BUS, NOT REDIS, and that is a choice rather than a convenience. Every
 * process that can change a row is already connected to it; Redis is optional here and
 * absent on a single box (cacheBus.ts). And every event on this channel is ABOUT a row in
 * that database, so the one outage that silences the channel is the outage during which
 * there is nothing to announce.
 *
 * It is also low-rate by construction, which is what makes NOTIFY acceptable: these are
 * things people do — file leave, approve a request, post a notice — not punches. NOTHING
 * ON THE PUNCH PATH PUBLISHES HERE unless a punch raised an alert, and that is a handful
 * a day (invariant 11 is about exactly this kind of temptation).
 *
 * EVERY PUBLISH IS BEST-EFFORT, like a push and for the same reason: the row is the
 * record. A console that misses a signal is a minute behind — the shells still poll —
 * never wrong.
 */

/** Namespaced like the cache channel, so a shared cluster cannot collide with another app. */
const CHANNEL = 'liveattendance_live';

/**
 * Who a signal is for.
 *
 *   'owner'     the owner's console — the owner, and any delegate granted the screen the
 *               topic belongs to
 *   'everyone'  every open console in the company
 *   string[]    these users, by id
 */
export type LiveAudience = 'owner' | 'everyone' | readonly string[];

export interface LiveEvent {
  companyId: string;
  to: LiveAudience;
  topic: LiveTopic;
}

export interface LivePublisher {
  /** Fire-and-forget. Never throws and never rejects — see the note on best-effort above. */
  publish(event: LiveEvent): void;
}

/** Who is on the other end of one open stream. Everything here came from a verified token. */
export interface LiveViewer {
  companyId: string;
  userId: string;
  role: 'owner' | 'employee' | 'viewer';
  /** A delegate's granted areas. Absent for a real user. */
  permissions?: readonly string[];
}

export interface LiveHub {
  /**
   * @param evict Called when this stream must go so another can take its place — see
   *   MAX_STREAMS_PER_USER. The caller ends the stream and then unsubscribes as usual.
   * @returns Unsubscribe. Idempotent.
   */
  subscribe(
    viewer: LiveViewer,
    deliver: (signal: LiveSignal) => void,
    evict: () => void,
  ): () => void;
  /** @returns How many open streams were told. */
  dispatch(event: LiveEvent): number;
  /** Tells every stream to re-read everything: this process may have missed events. */
  resyncAll(): void;
  /** Open streams on this process. */
  readonly size: number;
}

/**
 * How many streams one account may hold on one API process.
 *
 * A console holds exactly one per visible tab, so six is a person with the app open on
 * a phone and a desk and several tabs besides. Past that it is a loop, or somebody
 * collecting sockets, and the OLDEST is closed rather than the newest refused: the
 * newest is the tab in front of a person, and a closed stream simply reconnects.
 */
export const MAX_STREAMS_PER_USER = 6;

/**
 * A list of recipients longer than this is sent as 'everyone' instead.
 *
 * NOTIFY refuses a payload over 8000 bytes and a uuid is 36 of them, so a notice to a
 * thousand named people cannot name them. Falling back to the whole company costs the
 * people it was not for one re-read that finds nothing new, and tells them only that
 * something changed — which is all this channel ever says.
 */
const MAX_ADDRESSED = 150;

/**
 * The console area a delegate must hold to be told about a topic.
 *
 * Only the three the owner's console waits on. The rest are about the caller's own
 * record, which a delegate does not have — so a topic missing here reaches no delegate.
 */
const TOPIC_AREA: Partial<Record<LiveTopic, string>> = {
  requests: 'requests',
  notices: 'announcements',
  attendance: 'attendance',
};

/**
 * How long the consoles just told should take, between them, to react.
 *
 * ZERO FOR A FEW, and that is nearly every event: one owner, one employee. A broadcast
 * is the exception — a notice to five thousand staff would otherwise be five thousand
 * identical reads in the same second, against a pool of twenty. Ten milliseconds a
 * head caps that at about a hundred a second, and the ceiling keeps "immediately" honest
 * for the largest company: nobody waits more than half a minute for a notice.
 */
export function spreadFor(recipients: number): number {
  if (recipients <= 20) return 0;
  return Math.min(30_000, recipients * 10);
}

interface Entry {
  viewer: LiveViewer;
  deliver: (signal: LiveSignal) => void;
  evict: () => void;
}

/** One company's open streams — never shared between two (invariant 10). */
interface Room {
  byUser: Map<string, Set<Entry>>;
  /** Owner and delegate streams, so an 'owner' event does not walk the whole workforce. */
  console: Set<Entry>;
}

function mayHear(viewer: LiveViewer, topic: LiveTopic): boolean {
  if (viewer.role === 'owner') return true;
  if (viewer.role !== 'viewer') return false;
  const area = TOPIC_AREA[topic];
  return area !== undefined && (viewer.permissions?.includes(area) ?? false);
}

export function createLiveHub(): LiveHub {
  const rooms = new Map<string, Room>();
  let size = 0;

  /** A stream that throws while being written to must not cost its neighbours theirs. */
  const tell = (entry: Entry, signal: LiveSignal) => {
    try {
      entry.deliver(signal);
    } catch {
      // The stream is broken; its own close handler unsubscribes it.
    }
  };

  return {
    get size() {
      return size;
    },

    subscribe(viewer, deliver, evict) {
      const room = rooms.get(viewer.companyId) ?? { byUser: new Map(), console: new Set() };
      rooms.set(viewer.companyId, room);

      const mine = room.byUser.get(viewer.userId) ?? new Set<Entry>();
      room.byUser.set(viewer.userId, mine);

      // A Set iterates in insertion order, so the first entry is the oldest stream.
      if (mine.size >= MAX_STREAMS_PER_USER) {
        const oldest = mine.values().next().value;
        oldest?.evict();
      }

      const entry: Entry = { viewer, deliver, evict };
      mine.add(entry);
      if (viewer.role !== 'employee') room.console.add(entry);
      size += 1;

      let live = true;
      return () => {
        if (!live) return;
        live = false;
        size -= 1;
        mine.delete(entry);
        room.console.delete(entry);
        if (mine.size === 0) room.byUser.delete(viewer.userId);
        // The room goes with its last stream, or a company that signed up and left would
        // sit in this map for as long as the process runs.
        if (room.byUser.size === 0) rooms.delete(viewer.companyId);
      };
    },

    dispatch(event) {
      const room = rooms.get(event.companyId);
      if (!room) return 0;

      const targets: Entry[] = [];
      if (event.to === 'owner') {
        for (const entry of room.console) {
          if (mayHear(entry.viewer, event.topic)) targets.push(entry);
        }
      } else if (event.to === 'everyone') {
        for (const entries of room.byUser.values()) targets.push(...entries);
      } else {
        for (const userId of event.to) {
          const entries = room.byUser.get(userId);
          if (entries) targets.push(...entries);
        }
      }

      const signal: LiveSignal = {
        type: 'change',
        topic: event.topic,
        spreadMs: spreadFor(targets.length),
      };
      for (const entry of targets) tell(entry, signal);
      return targets.length;
    },

    resyncAll() {
      const signal: LiveSignal = { type: 'resync', spreadMs: spreadFor(size) };
      for (const room of rooms.values()) {
        for (const entries of room.byUser.values()) {
          for (const entry of entries) tell(entry, signal);
        }
      }
    },
  };
}

/** Defensive: this payload arrived over a connection from another process. */
export function parseLiveEvent(payload: string): LiveEvent | null {
  try {
    const parsed: unknown = JSON.parse(payload);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { companyId, to, topic } = parsed as Record<string, unknown>;

    if (typeof companyId !== 'string' || companyId.length === 0) return null;
    const known = LiveTopic.safeParse(topic);
    if (!known.success) return null;

    if (to === 'owner' || to === 'everyone') return { companyId, to, topic: known.data };
    if (Array.isArray(to) && to.every((id): id is string => typeof id === 'string')) {
      return { companyId, to, topic: known.data };
    }
    return null;
  } catch {
    return null;
  }
}

type Log = (message: string, meta?: Record<string, unknown>) => void;

/**
 * The publishing half on its own — all the sync worker needs.
 *
 * `pool.query` rather than a client the caller is holding: by the time anything is
 * announced the work it describes has committed and its connection has gone back.
 */
export function createLivePublisher(pool: Pool, log: Log): LivePublisher {
  return {
    publish(event) {
      const to =
        typeof event.to !== 'string' && event.to.length > MAX_ADDRESSED ? 'everyone' : event.to;
      // Nobody to tell. An empty list is what "this notice has no recipients yet" looks
      // like, and it must not widen into a broadcast.
      if (typeof to !== 'string' && to.length === 0) return;

      const payload = JSON.stringify({ companyId: event.companyId, to, topic: event.topic });
      void pool.query('SELECT pg_notify($1, $2)', [CHANNEL, payload]).catch((err: unknown) => {
        log('could not announce a live event; open consoles catch up on their next poll', {
          err: String(err),
          topic: event.topic,
        });
      });
    },
  };
}

export interface LiveListener {
  close(): Promise<void>;
}

/**
 * This process's ear on the channel: ONE connection, held for as long as it runs.
 *
 * NOT FROM THE POOL. A pooled client goes back after every query, and LISTEN is a
 * property of the session — the registration would be handed to the next request and
 * the notifications delivered to whoever happened to be holding it.
 *
 * IT RECONNECTS, AND SAYS SO. Restarting PostgreSQL drops this like every other
 * connection, and anything announced while it was down is gone: NOTIFY keeps nothing for
 * a listener that was not there. So on the way back `onReconnect` fires, and the hub
 * tells every console to re-read — the only honest answer to "what did I miss" when the
 * answer is unknowable.
 */
export function startLiveListener(opts: {
  connectionString: string;
  onEvent(event: LiveEvent): void;
  onReconnect(): void;
  log: Log;
}): LiveListener {
  let stopped = false;
  let current: pg.Client | null = null;
  let timer: NodeJS.Timeout | null = null;
  let attempt = 0;
  let everListening = false;

  const retry = () => {
    if (stopped || timer) return;
    const delay = Math.min(15_000, 500 * 2 ** attempt);
    attempt += 1;
    timer = setTimeout(() => {
      timer = null;
      void connect();
    }, delay);
    // A reconnect loop must not be what keeps a test run or a shutdown alive.
    timer.unref();
  };

  const connect = async (): Promise<void> => {
    if (stopped) return;

    const client = new pg.Client({
      connectionString: opts.connectionString,
      // Distinct in pg_stat_activity: an idle connection that never runs a query looks
      // like a leak unless it is labelled as the one that is supposed to.
      application_name: 'liveattendance-live',
      keepAlive: true,
      connectionTimeoutMillis: 5_000,
    });

    let dropped = false;
    const drop = (err?: unknown) => {
      if (dropped) return;
      dropped = true;
      if (current === client) current = null;
      void client.end().catch(() => {});
      if (stopped) return;
      opts.log('live feed lost its database connection; reconnecting', {
        ...(err ? { err: String(err) } : {}),
      });
      retry();
    };

    // Both, and guarded: an unhandled 'error' on an EventEmitter throws, and a server
    // that goes away cleanly emits 'end' with no error at all.
    client.on('error', drop);
    client.on('end', () => drop());
    client.on('notification', (message) => {
      if (message.channel !== CHANNEL || !message.payload) return;
      const event = parseLiveEvent(message.payload);
      // Malformed is dropped rather than thrown: this runs outside any request, so a
      // throw here has no error boundary.
      if (event) opts.onEvent(event);
    });

    try {
      await client.connect();
      await client.query(`LISTEN ${CHANNEL}`);
    } catch (err) {
      drop(err);
      return;
    }

    if (stopped) {
      void client.end().catch(() => {});
      return;
    }

    current = client;
    attempt = 0;
    if (everListening) opts.onReconnect();
    everListening = true;
  };

  void connect();

  return {
    async close() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      const client = current;
      current = null;
      if (client) await client.end().catch(() => {});
    },
  };
}

export interface Live extends LivePublisher {
  readonly hub: LiveHub;
  close(): Promise<void>;
}

/**
 * All three pieces, for a process that has browsers connected to it — the API.
 *
 * A published event is delivered to this process's own streams by the same route as
 * everybody else's: out through NOTIFY and back in through the listener. One path rather
 * than a local shortcut plus a remote one, so a single instance and ten behave
 * identically and there is no "did I already deliver this" to keep track of.
 */
export function createLive(opts: { pool: Pool; connectionString: string; log: Log }): Live {
  const hub = createLiveHub();
  const publisher = createLivePublisher(opts.pool, opts.log);
  const listener = startLiveListener({
    connectionString: opts.connectionString,
    onEvent: (event) => void hub.dispatch(event),
    onReconnect: () => hub.resyncAll(),
    log: opts.log,
  });

  return {
    hub,
    publish: (event) => publisher.publish(event),
    close: () => listener.close(),
  };
}

/**
 * A push sender that also tells the open consoles.
 *
 * THIS IS THE SEAM, and it is why the feature is small. Every cross-person event in the
 * product already ends in `push.notify` or `push.notifyOwner`, called after its work has
 * committed, with exactly the audience that needs to know. Wrapping the sender means
 * every one of those call sites is live without being edited — and a new one cannot be
 * written that buzzes a phone and forgets the screen.
 *
 * The signal goes out whether or not push is CONFIGURED. With no VAPID keypair the
 * sender underneath is the inert one that logs and returns, and an open console is then
 * the only place the news can arrive at all.
 */
export function withLive(push: Push, live: LivePublisher): Push {
  return {
    enabled: push.enabled,
    publicKey: push.publicKey,
    notify(companyId, userIds, message) {
      live.publish({ companyId, to: userIds, topic: message.topic });
      return push.notify(companyId, userIds, message);
    },
    notifyOwner(companyId, message) {
      live.publish({ companyId, to: 'owner', topic: message.topic });
      return push.notifyOwner(companyId, message);
    },
  };
}
