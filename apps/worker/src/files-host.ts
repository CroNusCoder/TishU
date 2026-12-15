import { IMAGE_TYPES, idSchema } from "@tishu/shared";
import { and, eq, gt } from "drizzle-orm";
import { Hono } from "hono";
import { getDb } from "./db/client";
import { attachments, captureFiles, dataExports, teams } from "./db/schema";
import { zipKey } from "./data/export";
import { disposition } from "./lib/disposition";
import { verifyFileLink } from "./files-link";
import { describeError } from "./lib/http";
import { log } from "./lib/log";
import { limitByIp } from "./lib/rate-limit";
import type { AppEnv } from "./types";

/**
 * The files hostname (step 2.06). It answers one thing: a signed link to one file. It serves no pages, sets no
 * cookies and never reads any, so nothing uploaded can run as part of TishU or see a session.
 */
export const filesHost = new Hono<AppEnv>();

const LOCKED_DOWN = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "sandbox; default-src 'none'",
  "referrer-policy": "no-referrer",
  "cache-control": "private, no-store",
  "cross-origin-opener-policy": "same-origin",
  // Gate C: another site can't embed a file, even while its 5-minute link still works.
  "cross-origin-resource-policy": "same-origin",
  "x-frame-options": "DENY",
};

const notFound = () =>
  new Response("Not found", {
    status: 404,
    headers: { ...LOCKED_DOWN, "content-type": "text/plain; charset=utf-8" },
  });

// Signed links need no session, so they are rate limited like every other open endpoint.
filesHost.use("*", limitByIp);

filesHost.get("/f/:id", async (c) => {
  const id = idSchema.safeParse(c.req.param("id"));
  if (!id.success) return notFound();
  const valid = await verifyFileLink(
    c.env,
    id.data,
    c.req.query("e"),
    c.req.query("s"),
    Date.now(),
  );
  if (!valid) {
    return new Response("This link has expired. Open the file again from TishU.", {
      status: 403,
      headers: { ...LOCKED_DOWN, "content-type": "text/plain; charset=utf-8" },
    });
  }
  const db = getDb(c.env);
  // A task's file, or one still on a private draft (step 3.09). Ids are ULIDs, unique across both.
  const [attachment] = await db
    .select({ r2Key: attachments.r2Key, type: attachments.type, filename: attachments.filename })
    .from(attachments)
    .where(eq(attachments.id, id.data))
    .union(
      db
        .select({
          r2Key: captureFiles.r2Key,
          type: captureFiles.type,
          filename: captureFiles.filename,
        })
        .from(captureFiles)
        .where(eq(captureFiles.id, id.data)),
    );
  if (!attachment) return notFound();
  const object = await c.env.FILES.get(attachment.r2Key);
  if (!object) return notFound();

  // Only the four raster image types show in the browser; everything else downloads.
  const isImage = IMAGE_TYPES.includes(attachment.type);
  return new Response(object.body, {
    headers: {
      ...LOCKED_DOWN,
      "content-type": attachment.type,
      "content-length": String(object.size),
      "content-disposition": disposition(isImage ? "inline" : "attachment", attachment.filename),
    },
  });
});

/** Step 5.06: a finished export, for whoever asked for it (the API checked that before signing). */
filesHost.get("/x/:id", async (c) => {
  const id = idSchema.safeParse(c.req.param("id"));
  if (!id.success) return notFound();
  const now = Date.now();
  const valid = await verifyFileLink(
    c.env,
    id.data,
    c.req.query("e"),
    c.req.query("s"),
    now,
    "export",
  );
  if (!valid) {
    return new Response("This link has expired. Download the export again from TishU.", {
      status: 403,
      headers: { ...LOCKED_DOWN, "content-type": "text/plain; charset=utf-8" },
    });
  }
  const [row] = await getDb(c.env)
    .select({ teamId: dataExports.teamId, kind: dataExports.kind, slug: teams.slug })
    .from(dataExports)
    .innerJoin(teams, eq(teams.id, dataExports.teamId))
    .where(
      and(
        eq(dataExports.id, id.data),
        eq(dataExports.status, "ready"),
        gt(dataExports.expiresAt, now),
      ),
    );
  if (!row) return notFound();
  const object = await c.env.FILES.get(zipKey(row.teamId, id.data));
  if (!object) return notFound();
  const day = new Date(now).toISOString().slice(0, 10);
  const name =
    row.kind === "team" ? `tishu-${row.slug ?? "team"}-${day}.zip` : `tishu-my-data-${day}.zip`;
  return new Response(object.body, {
    headers: {
      ...LOCKED_DOWN,
      "content-type": "application/zip",
      "content-length": String(object.size),
      "content-disposition": disposition("attachment", name),
    },
  });
});

filesHost.all("*", () => notFound());
filesHost.notFound(() => notFound());
filesHost.onError((error) => {
  log.error("Unhandled error on the files host", { cause: describeError(error) });
  return new Response("Something went wrong", {
    status: 500,
    headers: { ...LOCKED_DOWN, "content-type": "text/plain; charset=utf-8" },
  });
});
