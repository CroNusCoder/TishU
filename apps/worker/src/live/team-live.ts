import { DurableObject } from "cloudflare:workers";
import { LIVE_CLOSE, LIVE_PING, LIVE_PONG, LIVE_SIGNED_OUT, type LiveEvent } from "@tishu/shared";
import { liveSessions } from "../auth/sessions";
import { getDb } from "../db/client";
import { log } from "../lib/log";

/** Who a socket belongs to. Kept on the socket itself, so it survives the room sleeping. */
type Attachment = { teamId: string; memberId: string; sessionId: string; endsOn: number | null };

/** More than any small team's tabs and phones. Past it, a tab falls back to the change poll. */
export const MAX_SOCKETS = 200;
/** No more than this many tabs and devices for one session. */
export const MAX_SOCKETS_PER_SESSION = 8;

/** Headers the Worker sets on the handshake it hands the room. The room is reachable only through its binding. */
export const LIVE_HEADERS = {
  team: "x-live-team",
  member: "x-live-member",
  session: "x-live-session",
  endsOn: "x-live-ends-on",
} as const;

const CLOSE_REASON = { [LIVE_CLOSE.signedOut]: "signed_out", [LIVE_CLOSE.full]: "full" } as const;

/**
 * Step 3.08: one room per team (named by the team's id), holding every open tab's WebSocket. The Worker tells it when
 * something changed and it passes `{ kind, id }` on to every socket; it never sees or sends what anything says.
 * Sockets use the hibernation API, so an idle room costs nothing and pings are answered without waking it.
 */
export class TeamLive extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(LIVE_PING, LIVE_PONG));
  }

  /** The WebSocket handshake, already checked by the Worker (routes/live.ts). */
  override async fetch(request: Request): Promise<Response> {
    const teamId = request.headers.get(LIVE_HEADERS.team);
    const memberId = request.headers.get(LIVE_HEADERS.member);
    const sessionId = request.headers.get(LIVE_HEADERS.session);
    const endsOnHeader = request.headers.get(LIVE_HEADERS.endsOn);
    if (
      request.headers.get("upgrade")?.toLowerCase() !== "websocket" ||
      !teamId ||
      !memberId ||
      !sessionId
    ) {
      return new Response(null, { status: 400 });
    }
    const endsOn = endsOnHeader ? Number(endsOnHeader) : null;

    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    const sockets = this.ctx.getWebSockets();
    const full =
      sockets.length >= MAX_SOCKETS ||
      this.ctx.getWebSockets(sessionId).length >= MAX_SOCKETS_PER_SESSION;
    if (full) {
      // Accepted only to say why, so the tab waits longer before trying again instead of retrying at once.
      server.accept();
      server.close(LIVE_CLOSE.full, CLOSE_REASON[LIVE_CLOSE.full]);
      return new Response(null, { status: 101, webSocket: client });
    }

    this.ctx.acceptWebSocket(server, [memberId, sessionId]);
    server.serializeAttachment({ teamId, memberId, sessionId, endsOn } satisfies Attachment);
    if (endsOn !== null) await this.wakeBy(endsOn);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Something changed on the team. Every tab is told, and asks the API for what it may see. */
  async announce(event: LiveEvent) {
    const message = JSON.stringify(event);
    const now = Date.now();
    let sent = 0;
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = readAttachment(socket);
      if (!attachment || (attachment.endsOn !== null && attachment.endsOn <= now)) {
        signOutSocket(socket);
        continue;
      }
      try {
        socket.send(message);
        sent += 1;
      } catch {
        // Already closing; the runtime drops it.
      }
    }
    return sent;
  }

  /**
   * Someone was signed out, revoked, ended or unlinked. Closes every socket whose session would no longer get past the
   * session check, and notes any new end dates.
   */
  async recheck() {
    const sockets = this.ctx.getWebSockets();
    const attachments = sockets.map(readAttachment);
    const first = attachments.find((a) => a !== null);
    if (!first) return 0;
    const ids = [...new Set(attachments.flatMap((a) => (a ? [a.sessionId] : [])))];
    const now = Date.now();
    const alive = await liveSessions(getDb(this.env), first.teamId, ids, now);
    let closed = 0;
    let next: number | null = null;
    sockets.forEach((socket, index) => {
      const attachment = attachments[index];
      const endsOn = attachment ? alive.get(attachment.sessionId) : undefined;
      if (!attachment || endsOn === undefined) {
        signOutSocket(socket);
        closed += 1;
        return;
      }
      if (endsOn !== attachment.endsOn) socket.serializeAttachment({ ...attachment, endsOn });
      if (endsOn !== null && (next === null || endsOn < next)) next = endsOn;
    });
    if (next !== null) await this.wakeBy(next);
    if (closed > 0) log.info("Live sockets closed", { closed });
    return closed;
  }

  /** How many sockets are open. For tests and the load report. */
  async count() {
    return this.ctx.getWebSockets().length;
  }

  /** An end date passed: closes those sockets, and waits for the next one. */
  override async alarm() {
    const now = Date.now();
    let next: number | null = null;
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = readAttachment(socket);
      if (!attachment || (attachment.endsOn !== null && attachment.endsOn <= now)) {
        signOutSocket(socket);
      } else if (attachment.endsOn !== null && (next === null || attachment.endsOn < next)) {
        next = attachment.endsOn;
      }
    }
    if (next !== null) await this.ctx.storage.setAlarm(next);
  }

  /** Pings are answered without waking the room; anything else a tab sends is ignored. */
  override webSocketMessage() {}

  override webSocketClose(socket: WebSocket, code: number) {
    closeSocket(socket, code === 1005 || code === 1006 ? 1000 : code);
  }

  override webSocketError(socket: WebSocket) {
    closeSocket(socket, 1011);
  }

  private async wakeBy(at: number) {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || at < current) await this.ctx.storage.setAlarm(at);
  }
}

function readAttachment(socket: WebSocket): Attachment | null {
  const value: unknown = socket.deserializeAttachment();
  if (typeof value !== "object" || value === null) return null;
  const a = value as Partial<Attachment>;
  if (
    typeof a.teamId !== "string" ||
    typeof a.memberId !== "string" ||
    typeof a.sessionId !== "string"
  ) {
    return null;
  }
  return {
    teamId: a.teamId,
    memberId: a.memberId,
    sessionId: a.sessionId,
    endsOn: typeof a.endsOn === "number" ? a.endsOn : null,
  };
}

/** Tells the tab it was signed out, then closes. The message lets the tab act even if the close frame is lost. */
function signOutSocket(socket: WebSocket) {
  try {
    socket.send(LIVE_SIGNED_OUT);
  } catch {
    // Already closing.
  }
  closeSocket(socket, LIVE_CLOSE.signedOut);
}

function closeSocket(socket: WebSocket, code: number) {
  const reason = code in CLOSE_REASON ? CLOSE_REASON[code as keyof typeof CLOSE_REASON] : "";
  try {
    socket.close(code, reason);
  } catch {
    // Already closed.
  }
}
