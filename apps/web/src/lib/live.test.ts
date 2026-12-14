import { LIVE_CLOSE, LIVE_SIGNED_OUT } from "@tishu/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POLL_MS } from "./changes";
import {
  type LiveSocket,
  liveUrl,
  MAX_RETRY_MS,
  PING_MS,
  reconnectDelay,
  REFRESH_DELAY_MS,
  SAFETY_POLL_MS,
  startLive,
  type Timers,
} from "./live";

class FakeSocket implements LiveSocket {
  sent: string[] = [];
  closedWith: number | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  send(data: string) {
    this.sent.push(data);
  }
  close(code = 1000) {
    this.closedWith = code;
  }
  /** The server side: up, a message, down. */
  up() {
    this.onopen?.();
  }
  say(data: unknown) {
    this.onmessage?.({ data });
  }
  drop(code = 1006) {
    this.onclose?.({ code });
  }
}

const timers: Timers = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  setInterval: (run, ms) => setInterval(run, ms),
  clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
};

function setUp() {
  const sockets: FakeSocket[] = [];
  const changes: number[] = [];
  const states: boolean[] = [];
  const connection = startLive({
    open: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    onChange: () => changes.push(Date.now()),
    onStateChange: (connected) => states.push(connected),
    timers,
    random: () => 1,
  });
  const latest = () => {
    const socket = sockets.at(-1);
    if (!socket) throw new Error("No socket");
    return socket;
  };
  return { sockets, changes, states, connection, latest };
}

const EVENT = JSON.stringify({ kind: "tasks", id: null });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the live socket", () => {
  it("connects to the API's own host", () => {
    expect(liveUrl({ protocol: "https:", host: "app.example" })).toBe("wss://app.example/api/live");
    expect(liveUrl({ protocol: "http:", host: "localhost:5173" })).toBe(
      "ws://localhost:5173/api/live",
    );
  });

  it("asks the API again once for a burst of changes, and ignores anything that isn't an event", () => {
    const { latest, changes } = setUp();
    latest().up();
    latest().say(EVENT);
    latest().say(EVENT);
    latest().say("pong");
    latest().say('{"kind":"tasks","id":null,"title":"Secret"}');
    vi.advanceTimersByTime(REFRESH_DELAY_MS);
    expect(changes).toHaveLength(1);
    latest().say("not json");
    vi.advanceTimersByTime(REFRESH_DELAY_MS);
    expect(changes).toHaveLength(1);
  });

  it("falls back to polling when the socket drops, and reconnects with growing waits", () => {
    const { sockets, latest, states } = setUp();
    latest().up();
    expect(states).toEqual([true]);
    latest().drop();
    expect(states).toEqual([true, false]);

    // Waits double from a second, up to a minute, while each try fails.
    const waits = [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000];
    for (const wait of waits) {
      const before = sockets.length;
      vi.advanceTimersByTime(wait - 1);
      expect(sockets).toHaveLength(before);
      vi.advanceTimersByTime(1);
      expect(sockets).toHaveLength(before + 1);
      latest().drop();
    }

    // Once it is up again, the next drop starts from a second.
    vi.advanceTimersByTime(MAX_RETRY_MS);
    latest().up();
    expect(states.at(-1)).toBe(true);
    const count = sockets.length;
    latest().drop();
    vi.advanceTimersByTime(1_000);
    expect(sockets).toHaveLength(count + 1);
  });

  it("spreads retries so every tab doesn't come back at once", () => {
    expect(reconnectDelay(0, () => 0)).toBe(500);
    expect(reconnectDelay(0, () => 1)).toBe(1_000);
    expect(reconnectDelay(20, () => 0)).toBe(MAX_RETRY_MS / 2);
  });

  it("waits a minute after being signed out or turned away, while the poll carries on", () => {
    for (const code of [LIVE_CLOSE.signedOut, LIVE_CLOSE.full]) {
      const { sockets, latest } = setUp();
      latest().up();
      latest().drop(code);
      vi.advanceTimersByTime(MAX_RETRY_MS - 1);
      expect(sockets).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(sockets).toHaveLength(2);
    }
  });

  it("on the room's signed-out message, gives up the socket, asks the API at once and waits a minute", () => {
    const { sockets, changes, states, latest } = setUp();
    latest().up();
    latest().say(LIVE_SIGNED_OUT);
    expect(latest().closedWith).toBe(LIVE_CLOSE.signedOut);
    expect(changes).toHaveLength(1);
    expect(states.at(-1)).toBe(false);
    // The close frame may still come, or never: either way nothing more happens.
    latest().drop(LIVE_CLOSE.signedOut);
    vi.advanceTimersByTime(REFRESH_DELAY_MS);
    expect(changes).toHaveLength(1);
    vi.advanceTimersByTime(MAX_RETRY_MS - REFRESH_DELAY_MS - 1);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
  });

  it("tries again at once when the tab comes back, and stops cleanly", () => {
    const { sockets, latest, connection } = setUp();
    latest().drop();
    connection.wake();
    expect(sockets).toHaveLength(2);
    connection.wake();
    expect(sockets).toHaveLength(2);
    latest().up();
    connection.stop();
    expect(latest().closedWith).toBe(1000);
    vi.advanceTimersByTime(10 * MAX_RETRY_MS);
    expect(sockets).toHaveLength(2);
  });

  it("pings every 50 seconds while up, and stops when down", () => {
    const { latest } = setUp();
    latest().up();
    vi.advanceTimersByTime(PING_MS * 3);
    expect(latest().sent).toEqual(["ping", "ping", "ping"]);
    const first = latest();
    first.drop();
    vi.advanceTimersByTime(PING_MS * 3);
    expect(first.sent).toHaveLength(3);
  });
});

/**
 * Step 3.08's "requests per active user-hour, before and after". One tab open for an hour with nothing changing: the
 * poll alone, then the poll beside the socket. Each change adds one poll either way; with the socket it comes at once.
 */
describe("requests per active user-hour", () => {
  const HOUR = 60 * 60_000;

  function measure(withSocket: boolean) {
    let workerRequests = 0;
    let socketMessages = 0;
    const live = { connected: false };
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    const schedulePoll = () => {
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = setTimeout(
        () => {
          workerRequests += 1;
          schedulePoll();
        },
        live.connected ? SAFETY_POLL_MS : POLL_MS,
      );
    };
    // The first poll when the screen opens.
    workerRequests += 1;
    schedulePoll();
    let socket: FakeSocket | null = null;
    if (withSocket) {
      startLive({
        open: () => {
          workerRequests += 1; // The handshake.
          socket = new FakeSocket();
          const send = socket.send.bind(socket);
          socket.send = (data) => {
            socketMessages += 1;
            send(data);
          };
          return socket;
        },
        onChange: () => undefined,
        onStateChange: (connected) => {
          live.connected = connected;
          workerRequests += 1; // A poll whenever the socket comes up or goes down.
          schedulePoll();
        },
        timers,
      });
      (socket as FakeSocket | null)?.up();
    }
    vi.advanceTimersByTime(HOUR);
    return { workerRequests, socketMessages };
  }

  it("drops from 121 requests to 15, plus 72 pings the room answers without waking", () => {
    const before = measure(false);
    const after = measure(true);
    expect(before).toEqual({ workerRequests: 121, socketMessages: 0 });
    expect(after).toEqual({ workerRequests: 15, socketMessages: 72 });
  });
});
