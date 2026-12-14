import { LIVE_CLOSE, LIVE_PATH, LIVE_PING, LIVE_SIGNED_OUT, parseLiveMessage } from "@tishu/shared";

/** While the socket is up, the change poll still runs this often, for changes no write announces. */
export const SAFETY_POLL_MS = 5 * 60_000;
/** Keeps idle connections open through proxies. The room answers without waking (step 3.08). */
export const PING_MS = 50_000;
/** Several changes in a burst (a bulk edit, a template) refetch once. */
export const REFRESH_DELAY_MS = 300;
const FIRST_RETRY_MS = 1_000;
export const MAX_RETRY_MS = 60_000;

/** How long to wait before the next try: doubling from a second up to a minute, spread so tabs don't retry together. */
export function reconnectDelay(attempt: number, random: () => number = Math.random) {
  const ceiling = Math.min(MAX_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.max(0, attempt));
  return Math.round(ceiling / 2 + (random() * ceiling) / 2);
}

/** `wss://host/api/live` on https, `ws://` locally. */
export const liveUrl = (location: { protocol: string; host: string }) =>
  `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${LIVE_PATH}`;

/** The parts of a WebSocket this uses, so tests can pass a fake one. */
export type LiveSocket = {
  send: (data: string) => void;
  close: (code?: number) => void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
};

export type Timers = {
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
  setInterval: (run: () => void, ms: number) => unknown;
  clearInterval: (id: unknown) => void;
};

const browserTimers: Timers = {
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>),
  setInterval: (run, ms) => globalThis.setInterval(run, ms),
  clearInterval: (id) => globalThis.clearInterval(id as ReturnType<typeof setInterval>),
};

export type LiveOptions = {
  open: () => LiveSocket;
  /** Something changed on the team: ask the API again. Called once for a burst. */
  onChange: () => void;
  /** The socket came up or went down. The change poll speeds up or slows down to match. */
  onStateChange: (connected: boolean) => void;
  timers?: Timers;
  random?: () => number;
};

/**
 * Step 3.08: keeps one socket to the team's room. Events only say that something changed, so each one (or each burst)
 * leads to one change poll, which refetches what this member may see. When the socket drops, the 30-second poll takes
 * over until it is back, and it reconnects with growing waits. Returns `stop` and `wake` (try now, after the tab comes
 * back or the network returns).
 */
export function startLive({
  open,
  onChange,
  onStateChange,
  timers = browserTimers,
  random,
}: LiveOptions) {
  let socket: LiveSocket | null = null;
  let connected = false;
  let stopped = false;
  let attempt = 0;
  let retry: unknown = null;
  let ping: unknown = null;
  let refresh: unknown = null;

  const setConnected = (value: boolean) => {
    if (connected === value) return;
    connected = value;
    onStateChange(value);
  };

  const later = (ms: number) => {
    if (stopped || retry !== null) return;
    retry = timers.setTimeout(() => {
      retry = null;
      connect();
    }, ms);
  };

  function connect() {
    if (stopped || socket) return;
    let current: LiveSocket;
    try {
      current = open();
    } catch {
      later(reconnectDelay(attempt++, random));
      return;
    }
    socket = current;
    const gone = (code: number) => {
      if (socket !== current) return;
      socket = null;
      if (ping !== null) timers.clearInterval(ping);
      ping = null;
      setConnected(false);
      if (stopped) return;
      // Signed out: the poll that follows gets a 401 and goes to sign-in. Full: the poll carries on meanwhile.
      const waitLong = code === LIVE_CLOSE.signedOut || code === LIVE_CLOSE.full;
      later(waitLong ? MAX_RETRY_MS : reconnectDelay(attempt++, random));
    };
    current.onopen = () => {
      attempt = 0;
      ping = timers.setInterval(() => current.send(LIVE_PING), PING_MS);
      setConnected(true);
    };
    current.onmessage = ({ data }) => {
      if (data === LIVE_SIGNED_OUT) {
        // The close frame may never arrive, so this end gives up now and asks the API, which sends it to sign-in.
        gone(LIVE_CLOSE.signedOut);
        try {
          current.close(LIVE_CLOSE.signedOut);
        } catch {
          // Already closing.
        }
        onChange();
        return;
      }
      if (!parseLiveMessage(data) || refresh !== null) return;
      refresh = timers.setTimeout(() => {
        refresh = null;
        onChange();
      }, REFRESH_DELAY_MS);
    };
    current.onclose = ({ code }) => gone(code);
  }

  connect();

  return {
    stop() {
      stopped = true;
      for (const id of [retry, refresh]) if (id !== null) timers.clearTimeout(id);
      if (ping !== null) timers.clearInterval(ping);
      const current = socket;
      socket = null;
      current?.close(1000);
      connected = false;
    },
    wake() {
      if (stopped || socket) return;
      if (retry !== null) timers.clearTimeout(retry);
      retry = null;
      attempt = 0;
      connect();
    },
    isConnected: () => connected,
  };
}
