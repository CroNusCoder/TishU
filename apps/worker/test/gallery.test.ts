import {
  galleryListResponseSchema,
  galleryPreviewResponseSchema,
  galleryTemplateResponseSchema,
  gallerySubmissionsResponseSchema,
  operatorGalleryResponseSchema,
  submitGalleryResponseSchema,
  useGalleryResponseSchema,
} from "@tishu/shared";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import {
  auditLog,
  galleryTemplates,
  guides,
  operatorAudit,
  prompts,
  promptVersions,
  teams,
  templates,
} from "../src/db/schema";
import { as, call, db, makeTeam } from "./helpers";
import { googleSignIn } from "./google";

// Step 5.11's "Done when": the public copy contains no member, project or team identifiers; unapproved templates are
// unreachable; copying respects the permission table.

const OPERATOR = "operator@tishu.test";
const SAME_ORIGIN = { origin: "https://tishu.test" };

async function operatorCookie() {
  const result = await googleSignIn(OPERATOR, {
    forOperator: true,
    sub: `sub-${crypto.randomUUID()}`,
  });
  if (!result.operator) throw new Error(`Operator sign-in failed: ${result.location}`);
  return result.operator;
}

function op(cookie: string, path: string, body?: unknown) {
  return call(`/api/operator${path}`, {
    ...(body !== undefined && { method: "POST", body }),
    headers: { cookie: `tishu_operator=${cookie}`, ...(body !== undefined && SAME_ORIGIN) },
  });
}

async function json<T>(res: Response, status = 200): Promise<T> {
  expect(res.status, await res.clone().text()).toBe(status);
  return (await res.json()) as T;
}

/** A team whose template names everything the public copy must not carry. */
async function setUp() {
  const team = await makeTeam("Zephyrine Works");
  await db().update(teams).set({ name: "Zephyrine Works" }).where(eq(teams.id, team.teamId));
  const leadId = await team.addMember(
    "Marguerite Okonkwo",
    "lead",
    "active",
    null,
    "marg@zephyrine.io",
  );
  const secretProject = await team.addProject("Project Nightjar");
  const now = Date.now();
  const guideId = ulid();
  await db().insert(guides).values({
    id: guideId,
    teamId: team.teamId,
    projectId: null,
    title: "How Marguerite runs week one",
    bodyMd:
      "Open [the board](https://zephyrine.io/board), email marg@zephyrine.io or call +91 98765 43210.\n\nAsk @marguerite about Project Nightjar.",
    version: 1,
    updatedBy: team.adminId,
    updatedAt: now,
    createdAt: now,
  });
  const promptId = ulid();
  await db().insert(prompts).values({
    id: promptId,
    teamId: team.teamId,
    title: "Secret prompt",
    createdAt: now,
  });
  await db().insert(promptVersions).values({
    id: ulid(),
    teamId: team.teamId,
    promptId,
    version: 1,
    body: "Never public",
    authorId: team.adminId,
    createdAt: now,
  });
  const templateId = ulid();
  await db()
    .insert(templates)
    .values({
      id: templateId,
      teamId: team.teamId,
      title: "Zephyrine Works onboarding",
      steps: [
        {
          dayOffset: 0,
          title: "Meet Marguerite Okonkwo",
          description: "Coffee with Okonkwo and the Project Nightjar crew",
          checklist: ["Read the Nightjar brief", "Say hi to Marguerite"],
          defaultAssigneeId: leadId,
          guideId,
          promptId,
        },
        { dayOffset: 2, title: "Ship a first fix", forNewPerson: true },
      ],
      projectId: secretProject,
      playbookRole: "member",
      createdBy: team.adminId,
      createdAt: now,
    });
  return { ...team, leadId, secretProject, guideId, promptId, templateId };
}

const submit = (memberId: string, templateId: string) =>
  as(memberId, "/api/gallery", {
    method: "POST",
    body: { templateId, category: "onboarding", summary: "How Zephyrine Works brings people in" },
  });

describe("the public copy", () => {
  it("names no person, project or team, and carries no ids, links, emails or numbers", async () => {
    const team = await setUp();
    const { copy } = galleryPreviewResponseSchema.parse(
      await json(
        await as(team.adminId, "/api/gallery/preview", {
          method: "POST",
          body: {
            templateId: team.templateId,
            category: "onboarding",
            summary: "Zephyrine Works way",
          },
        }),
      ),
    );
    expect(copy.kind).toBe("playbook");
    expect(copy.title).toBe("[team] onboarding");
    expect(copy.steps[0]).toEqual({
      dayOffset: 0,
      title: "Meet [person]",
      description: "Coffee with [person] and the [project] crew",
      checklist: ["Read the [project] brief", "Say hi to [person]"],
      guide: {
        title: "How [person] runs week one",
        bodyMd: "Open the board, email [email] or call [number].\n\nAsk [person] about [project].",
      },
    });
    expect(copy.steps[1]).toEqual({
      dayOffset: 2,
      title: "Ship a first fix",
      description: null,
      checklist: [],
      guide: null,
    });

    const text = JSON.stringify(copy);
    for (const secret of [
      "Zephyrine",
      "Marguerite",
      "Okonkwo",
      "Nightjar",
      "zephyrine.io",
      "98765",
      "Secret prompt",
      "Never public",
      team.teamId,
      team.leadId,
      team.secretProject,
      team.guideId,
      team.promptId,
      team.templateId,
    ]) {
      expect(text, secret).not.toContain(secret);
    }

    // What is stored is built again on the server and matches the preview exactly.
    const { submission } = submitGalleryResponseSchema.parse(
      await json(await submit(team.adminId, team.templateId), 201),
    );
    expect(submission.status).toBe("pending");
    expect(submission.publicId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const [row] = await db()
      .select()
      .from(galleryTemplates)
      .where(eq(galleryTemplates.id, submission.id));
    expect(row?.steps).toEqual(copy.steps);
    expect(JSON.stringify(row?.steps)).not.toContain("Nightjar");
  });
});

describe("approval", () => {
  it("keeps a template out of sight until an operator approves it, and takes it down when removed", async () => {
    const team = await setUp();
    const { submission } = submitGalleryResponseSchema.parse(
      await json(await submit(team.adminId, team.templateId), 201),
    );
    const path = `/api/public/gallery/${submission.publicId}`;
    expect((await call(path)).status).toBe(404);
    const listed = () =>
      call("/api/public/gallery?category=onboarding")
        .then((res) => json(res))
        .then((body) => galleryListResponseSchema.parse(body).templates);
    expect((await listed()).some((t) => t.publicId === submission.publicId)).toBe(false);
    expect(
      (await call(`${path}/report`, { method: "POST", headers: SAME_ORIGIN, body: {} })).status,
    ).toBe(404);
    expect(
      (
        await as(team.adminId, `/api/gallery/use/${submission.publicId}`, {
          method: "POST",
          body: {},
        })
      ).status,
    ).toBe(404);

    const cookie = await operatorCookie();
    const queue = operatorGalleryResponseSchema.parse(await json(await op(cookie, "/gallery")));
    expect(queue.items.some((item) => item.id === submission.id)).toBe(true);
    expect(JSON.stringify(queue)).not.toContain("Nightjar");
    await json(await op(cookie, `/gallery/${submission.id}/approve`, { reason: "Looks useful" }));
    expect((await op(cookie, `/gallery/${submission.id}/approve`, {})).status).toBe(409);

    const page = galleryTemplateResponseSchema.parse(await json(await call(path)));
    expect(Object.keys(page.template).sort()).toEqual(
      ["category", "kind", "publicId", "steps", "summary", "title", "uses"].sort(),
    );
    const item = (await listed()).find((t) => t.publicId === submission.publicId);
    expect(item).toMatchObject({ steps: 2, uses: 0, kind: "playbook" });
    await json(await call(`${path}/report`, { method: "POST", headers: SAME_ORIGIN, body: {} }));

    const audit = await db()
      .select()
      .from(operatorAudit)
      .where(
        and(eq(operatorAudit.action, "gallery.approved"), eq(operatorAudit.target, submission.id)),
      );
    expect(audit).toHaveLength(1);

    await json(await op(cookie, `/gallery/${submission.id}/remove`, { reason: "Reported" }));
    expect((await call(path)).status).toBe(404);

    // One an operator turns down is never listed, and can't be approved afterwards.
    const second = submitGalleryResponseSchema.parse(
      await json(await submit(team.adminId, team.templateId), 201),
    ).submission;
    await json(await op(cookie, `/gallery/${second.id}/reject`, { reason: "Too thin" }));
    expect((await call(`/api/public/gallery/${second.publicId}`)).status).toBe(404);
    expect((await op(cookie, `/gallery/${second.id}/approve`, {})).status).toBe(409);
    expect((await listed()).some((t) => t.publicId === second.publicId)).toBe(false);
    const removed = operatorGalleryResponseSchema.parse(
      await json(await op(cookie, "/gallery?status=removed")),
    );
    expect(removed.items.find((i) => i.id === submission.id)?.reports).toBe(1);
  });

  it("is for operators only, and the team can withdraw its own", async () => {
    const team = await setUp();
    const other = await makeTeam("Other");
    const { submission } = submitGalleryResponseSchema.parse(
      await json(await submit(team.adminId, team.templateId), 201),
    );
    expect((await call("/api/operator/gallery")).status).toBe(404);
    expect(
      (
        await as(team.adminId, `/api/operator/gallery/${submission.id}/approve`, {
          method: "POST",
          body: {},
        })
      ).status,
    ).toBe(404);

    expect(
      (
        await as(other.adminId, `/api/gallery/${submission.id}/withdraw`, {
          method: "POST",
          body: {},
        })
      ).status,
    ).toBe(404);
    const mine = gallerySubmissionsResponseSchema.parse(
      await json(await as(other.adminId, "/api/gallery/mine")),
    );
    expect(mine.submissions).toHaveLength(0);

    await json(
      await as(team.adminId, `/api/gallery/${submission.id}/withdraw`, {
        method: "POST",
        body: {},
      }),
    );
    const own = gallerySubmissionsResponseSchema.parse(
      await json(await as(team.adminId, "/api/gallery/mine")),
    );
    expect(own.submissions.find((s) => s.id === submission.id)?.status).toBe("removed");
    const cookie = await operatorCookie();
    expect((await op(cookie, `/gallery/${submission.id}/approve`, {})).status).toBe(409);
    const actions = await db()
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(eq(auditLog.teamId, team.teamId));
    expect(actions.map((a) => a.action)).toEqual(
      expect.arrayContaining(["gallery.submitted", "gallery.withdrawn"]),
    );
  });
});

describe("who may do what", () => {
  it("only owners and admins send; another team's template is a 404; bad input is a 400", async () => {
    const team = await setUp();
    const other = await makeTeam("Other");
    for (const memberId of [team.memberId, team.internId]) {
      expect((await submit(memberId, team.templateId)).status).toBe(404);
      expect((await as(memberId, "/api/gallery/mine")).status).toBe(404);
    }
    expect((await submit(other.adminId, team.templateId)).status).toBe(404);
    expect(
      (
        await as(team.adminId, "/api/gallery", {
          method: "POST",
          body: { templateId: team.templateId, category: "nope", summary: "x" },
        })
      ).status,
    ).toBe(400);
  });

  it("copies into a team for owners, admins and leads; guides go to the library only for those who may write it", async () => {
    const team = await setUp();
    const { submission } = submitGalleryResponseSchema.parse(
      await json(await submit(team.adminId, team.templateId), 201),
    );
    const cookie = await operatorCookie();
    await json(await op(cookie, `/gallery/${submission.id}/approve`, {}));

    const other = await makeTeam("Copying Co");
    const use = (memberId: string) =>
      as(memberId, `/api/gallery/use/${submission.publicId}`, { method: "POST", body: {} });
    expect((await use(other.internId)).status).toBe(404);

    const byOwner = useGalleryResponseSchema.parse(await json(await use(other.adminId), 201));
    expect(byOwner.guides).toBe(1);
    const [copied] = await db()
      .select()
      .from(templates)
      .where(eq(templates.id, byOwner.templateId));
    expect(copied?.teamId).toBe(other.teamId);
    expect(copied?.projectId).toBeNull();
    expect(copied?.playbookRole).toBeNull();
    expect(copied?.steps[0]?.defaultAssigneeId).toBeUndefined();
    expect(copied?.steps[0]?.promptId).toBeUndefined();
    const guideId = copied?.steps[0]?.guideId;
    expect(guideId).toBeTruthy();
    const [guide] = await db()
      .select()
      .from(guides)
      .where(eq(guides.id, guideId ?? ""));
    expect(guide).toMatchObject({
      teamId: other.teamId,
      projectId: null,
      title: "How [person] runs week one",
    });

    // The lead from makeTeam can't write team guides, so the guide text goes into the step.
    const byLead = useGalleryResponseSchema.parse(await json(await use(other.memberId), 201));
    expect(byLead.guides).toBe(0);
    const [leadCopy] = await db()
      .select()
      .from(templates)
      .where(eq(templates.id, byLead.templateId));
    expect(leadCopy?.steps[0]?.guideId).toBeUndefined();
    expect(leadCopy?.steps[0]?.description).toContain("### How [person] runs week one");

    const page = galleryTemplateResponseSchema.parse(
      await json(await call(`/api/public/gallery/${submission.publicId}`)),
    );
    expect(page.template.uses).toBe(2);
  });

  it("limits waiting submissions per team", async () => {
    const team = await setUp();
    for (let i = 0; i < 10; i++) await json(await submit(team.adminId, team.templateId), 201);
    expect((await submit(team.adminId, team.templateId)).status).toBe(409);
  });
});
