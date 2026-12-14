import { env } from "cloudflare:workers";
import { runDurableObjectAlarm } from "cloudflare:test";
import { LIVE_CLOSE, liveEventSchema, LIVE_SIGNED_OUT } from "@tishu/shared";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { members } from "../src/db/schema";
import { liveChangeFor, liveRooms } from "../src/live/announce";
import { notify } from "../src/notify";
import { MAX_SOCKETS_PER_SESSION } from "../src/live/team-live";
import { as, call, db, makeTeam, signIn } from "./helpers";

/** Step 3.08: the team's live room. */

type Socket = {
  ws: WebSocket;
  messages: string[];
  closed: Promise<CloseEvent>;
  isClosed: () => boolean;
};

function listen(res: Response): Socket {
  expect(res.status).toBe(101);
  const ws = res.webSocket;
  if (!ws) throw new Error("No socket");
  ws.accept();
  const messages: string[] = [];
  let done = false;
  ws.addEventListener("message", (event) => {
    messages.push(String(event.data));
  });
  const closed = new Promise<CloseEvent>((resolve) =>
    ws.addEventListener("close", (event) => {
      done = true;
      resolve(event);
    }),
  );
  return { ws, messages, closed, isClosed: () => done };
}

const UPGRADE = { upgrade: "websocket" };

/** Opens a socket as a member, with a Bearer token like the phone app. */
const connect = async (memberId: string) =>
  listen(await as(memberId, "/api/live", { headers: UPGRADE }));

/** Opens a socket with a session's cookie, as a browser does. */
const connectWithCookie = async (token: string, origin: string | null = "https://tishu.test") =>
  call("/api/live", {
    headers: {
      ...UPGRADE,
      cookie: `tishu_session=${token}`,
      ...(origin !== null && { origin }),
    },
  });

const createTask = async (who: string, projectId: string, title = "Write the launch plan") => {
  const res = await as(who, "/api/tasks", { body: { projectId, title } });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
};

/** Long enough for an announcement that went out after the response to arrive, if it was going to. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

const room = (teamId: string) => env.TEAM_LIVE.get(env.TEAM_LIVE.idFromName(teamId));

describe("the live connection", () => {
  it("asks for a WebSocket", async () => {
    const team = await makeTeam();
    const res = await as(team.adminId, "/api/live");
    expect(res.status).toBe(426);
  });

  it("needs a session", async () => {
    const res = await call("/api/live", { headers: UPGRADE });
    expect(res.status).toBe(401);
  });

  it("opens from the app itself, and never for another site using the member's cookie", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.adminId);
    listen(await connectWithCookie(token)).ws.close();
    expect((await connectWithCookie(token, "https://evil.example")).status).toBe(403);
    expect((await connectWithCookie(token, null)).status).toBe(403);
  });

  it("answers a ping with a pong", async () => {
    const team = await makeTeam();
    const socket = await connect(team.adminId);
    socket.ws.send("ping");
    await vi.waitFor(() => expect(socket.messages).toEqual(["pong"]));
    socket.ws.close();
  });

  it("tells everyone on the team, and nobody on another team", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const admin = await connect(team.adminId);
    const intern = await connect(team.internId);
    const outsider = await connect(other.adminId);

    const id = await createTask(team.adminId, team.projectA);
    await as(team.adminId, `/api/tasks/${id}`, { method: "PATCH", body: { title: "Renamed" } });

    const expected = [
      JSON.stringify({ kind: "tasks", id: null }),
      JSON.stringify({ kind: "tasks", id }),
    ];
    await vi.waitFor(() => expect(admin.messages).toEqual(expected));
    await vi.waitFor(() => expect(intern.messages).toEqual(expected));
    await settle();
    expect(outsider.messages).toEqual([]);
    for (const s of [admin, intern, outsider]) s.ws.close();
  });

  it("never sends what anything says, only what kind of thing changed and its id", async () => {
    const team = await makeTeam();
    const socket = await connect(team.memberId);
    await createTask(team.adminId, team.projectA, "Secret acquisition talks");
    await vi.waitFor(() => expect(socket.messages).toHaveLength(1));
    const [message = ""] = socket.messages;
    expect(message).not.toContain("Secret");
    expect(Object.keys(JSON.parse(message) as object).sort()).toEqual(["id", "kind"]);
    expect(liveEventSchema.safeParse(JSON.parse(message)).success).toBe(true);
    socket.ws.close();
  });

  it("says nothing for a failed write or one that only changes things for the person who made it", async () => {
    const team = await makeTeam();
    const socket = await connect(team.memberId);
    expect((await as(team.adminId, "/api/tasks", { body: { title: "" } })).status).toBe(400);
    await as(team.adminId, "/api/notifications/read-all", { body: {} });
    await as(team.adminId, "/api/projects", { body: { name: "Hiring" } });
    await vi.waitFor(() => expect(socket.messages).toHaveLength(1));
    expect(JSON.parse(socket.messages[0] ?? "")).toMatchObject({ kind: "projects" });
    socket.ws.close();
  });

  it("closes a revoked member's socket, and leaves everyone else's open", async () => {
    const team = await makeTeam();
    const intern = await connect(team.internId);
    const lead = await connect(team.memberId);
    const res = await as(team.adminId, `/api/members/${team.internId}/revoke`, { body: {} });
    expect(res.status).toBe(200);
    expect((await intern.closed).code).toBe(LIVE_CLOSE.signedOut);
    // Told in a message first, in case the close frame is lost on the way.
    expect(intern.messages.at(-1)).toBe(LIVE_SIGNED_OUT);
    await settle();
    expect(lead.isClosed()).toBe(false);
    expect(lead.messages).not.toContain(LIVE_SIGNED_OUT);
    lead.ws.close();
  });

  it("closes the sockets of devices signed out elsewhere, but not this one", async () => {
    const team = await makeTeam();
    const phone = await signIn(team.memberId);
    const onPhone = listen(await connectWithCookie(phone.token));
    const here = await connect(team.memberId);
    expect((await as(team.memberId, "/api/devices/sign-out-others", { body: {} })).status).toBe(
      200,
    );
    expect((await onPhone.closed).code).toBe(LIVE_CLOSE.signedOut);
    await settle();
    expect(here.isClosed()).toBe(false);
    here.ws.close();
  });

  it("closes this device's socket when it signs out", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.memberId);
    const socket = listen(await connectWithCookie(token));
    const res = await call("/api/auth/signout", {
      method: "POST",
      body: {},
      headers: { cookie: `tishu_session=${token}`, origin: "https://tishu.test" },
    });
    expect(res.status).toBe(200);
    expect((await socket.closed).code).toBe(LIVE_CLOSE.signedOut);
  });

  it("closes a member's socket when their end date passes", async () => {
    const team = await makeTeam();
    const endsOn = Date.now() + 3_000;
    await db().update(members).set({ endsOn }).where(eq(members.id, team.internId));
    const intern = await connect(team.internId);
    const admin = await connect(team.adminId);
    // The room's alarm, set for the end date, closes it without anyone writing anything.
    expect(await room(team.teamId).count()).toBe(2);
    expect((await intern.closed).code).toBe(LIVE_CLOSE.signedOut);
    expect(Date.now()).toBeGreaterThanOrEqual(endsOn);
    expect(await runDurableObjectAlarm(room(team.teamId))).toBe(false);
    expect(admin.isClosed()).toBe(false);
    admin.ws.close();
  });

  it("keeps a session to a few tabs at once", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.memberId);
    const open: Socket[] = [];
    for (let i = 0; i < MAX_SOCKETS_PER_SESSION; i += 1) {
      open.push(listen(await connectWithCookie(token)));
    }
    const extra = listen(await connectWithCookie(token));
    expect((await extra.closed).code).toBe(LIVE_CLOSE.full);
    expect(open.some((s) => s.isClosed())).toBe(false);
    for (const s of open) s.ws.close();
  });
});

describe("changes the cron makes", () => {
  it("tells the room about notifications it sends, since no request announces them", async () => {
    const team = await makeTeam();
    const socket = await connect(team.internId);
    const work: Promise<unknown>[] = [];
    await notify(
      { db: db(), keys: {}, waitUntil: (p) => work.push(p), live: liveRooms(env) },
      { teamId: team.teamId, actorId: null, memberIds: [team.internId] },
      { kind: "summary", title: "Your day" },
    );
    await Promise.all(work);
    await vi.waitFor(() =>
      expect(socket.messages).toEqual([JSON.stringify({ kind: "notifications", id: null })]),
    );
    socket.ws.close();
  });
});

describe("what a write announces", () => {
  it.each([
    ["/api/tasks", { kind: "tasks", id: null }, false],
    [
      "/api/tasks/01JABCDEFGHJKMNPQRSTVWXYZ0/comments",
      { kind: "tasks", id: "01JABCDEFGHJKMNPQRSTVWXYZ0" },
      false,
    ],
    [
      "/api/projects/01JABCDEFGHJKMNPQRSTVWXYZ0/archive",
      { kind: "projects", id: "01JABCDEFGHJKMNPQRSTVWXYZ0" },
      false,
    ],
    [
      "/api/members/01JABCDEFGHJKMNPQRSTVWXYZ0/revoke",
      { kind: "members", id: "01JABCDEFGHJKMNPQRSTVWXYZ0" },
      true,
    ],
    ["/api/team/settings", { kind: "team", id: null }, false],
    ["/api/something-new/x", { kind: "team", id: null }, false],
    ["/api/tasks/not an id", { kind: "tasks", id: null }, false],
    ["/api/devices/sign-out-others", null, true],
    ["/api/logout/all", null, true],
    ["/api/notifications/read-all", null, false],
    ["/api/me/preferences", null, false],
  ] as const)("%s", (path, event, recheck) => {
    expect(liveChangeFor(path)).toEqual({ event, recheck });
  });
});
