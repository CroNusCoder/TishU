import { z } from "zod";

/**
 * Step 3.08: real-time updates. Each open tab keeps one WebSocket to its team's live room. The room only ever says
 * that something changed, as `{ kind, id }`, never what it says now: the tab asks the API again, which checks what the
 * member may see. A tab without the socket falls back to the 30-second change poll.
 */
export const LIVE_PATH = "/api/live";

/** What changed, by the API area its write went through. Anything new and unlisted is reported as `team`. */
export const LIVE_KINDS = [
  "tasks",
  "projects",
  "members",
  "team",
  "guides",
  "prompts",
  "checkins",
  "availability",
  "templates",
  "skills",
  "certificates",
  "handover",
  "goals",
  "decisions",
  "shipped",
  "reviews",
  "files",
  "notifications",
] as const;
export type LiveKind = (typeof LIVE_KINDS)[number];

/** A ULID, so nothing a person wrote (a name, a title) can ever ride along as an id. */
const LIVE_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export const liveEventSchema = z
  .object({
    kind: z.enum(LIVE_KINDS),
    id: z.string().regex(LIVE_ID).nullable(),
  })
  .strict();
export type LiveEvent = z.infer<typeof liveEventSchema>;

/** The tab sends this every so often so idle connections stay open; the room answers `pong` without waking. */
export const LIVE_PING = "ping";
export const LIVE_PONG = "pong";
/**
 * The room sends this just before it closes a signed-out tab's socket. A close frame alone can be lost on the way
 * (it is, through `wrangler dev`), so the tab closes its own end on this message and checks its session at once.
 */
export const LIVE_SIGNED_OUT = "signed-out";

/** Close codes the room uses. A signed-out tab doesn't reconnect; a full room is tried again later. */
export const LIVE_CLOSE = { signedOut: 4001, full: 4002 } as const;

/** Reads one message from the room. Anything that isn't a well-formed event is ignored. */
export function parseLiveMessage(data: unknown): LiveEvent | null {
  if (typeof data !== "string" || data === LIVE_PONG || data === LIVE_SIGNED_OUT) return null;
  try {
    const parsed = liveEventSchema.safeParse(JSON.parse(data));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** True for a ULID-shaped id. */
export const isLiveId = (value: string | undefined): value is string =>
  value !== undefined && LIVE_ID.test(value);
