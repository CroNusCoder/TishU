import { z } from "zod";
import { isIsoDay } from "./dates";
import { DEFAULT_TEAM_SETTINGS, PERMISSIONS } from "./permissions";

/** Fixed decision 3: five roles, most powerful first. Every permission is decided by `can()` (step 1.07). */
export const ROLES = ["owner", "admin", "lead", "member", "guest"] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

export const ROLE_LABELS: Record<Role, string> = {
  owner: "Owner",
  admin: "Admin",
  lead: "Lead",
  member: "Member",
  guest: "Guest",
};

export const MEMBER_STATUSES = ["invited", "active", "revoked", "ended"] as const;
export const memberStatusSchema = z.enum(MEMBER_STATUSES);
export type MemberStatus = z.infer<typeof memberStatusSchema>;

/** Owners and admins run the team: members, settings, every project. */
export const isManager = (role: Role) => role === "owner" || role === "admin";

/**
 * Whether someone with `actor`'s role may add, edit, revoke, restore or reset a member with `target`'s role: the
 * "Manage members" row of `can()`, which needs no team settings or projects.
 */
export function canManageRole(actor: Role, target: Role) {
  return PERMISSIONS.manage_members[actor](
    { id: "", role: actor, settings: DEFAULT_TEAM_SETTINGS, ownBranchIds: [] },
    { targetRole: target },
  );
}

/** Trimmed and lowercased, as stored and as compared with the address Google verifies. */
export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export const emailSchema = z.string().transform(normalizeEmail).pipe(z.email().max(254));

export const idSchema = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);

export const addMemberRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    /** The Google address they will sign in with. Required: the invite list is the allowlist. */
    email: emailSchema,
    role: roleSchema,
    projectIds: z.array(idSchema).max(200).default([]),
    endsOn: z.string().refine(isIsoDay, "Not a date").nullable().optional(),
    /** Step 2.09: a playbook for their role, whose tasks are made when they first sign in. */
    playbookId: idSchema.nullable().optional(),
  })
  .strict();
export type AddMemberRequest = z.input<typeof addMemberRequestSchema>;

export const editMemberRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    email: emailSchema.optional(),
    role: roleSchema.optional(),
    projectIds: z.array(idSchema).max(200).optional(),
    endsOn: z.string().refine(isIsoDay, "Not a date").nullable().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0);
export type EditMemberRequest = z.input<typeof editMemberRequestSchema>;

export const memberSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  role: roleSchema,
  status: memberStatusSchema,
  endsOn: z.number().nullable(),
  /** Whether a Google account is linked. Reset sign-in clears it. */
  linked: z.boolean(),
  projects: z.array(z.object({ id: z.string(), name: z.string() })),
  deviceCount: z.number(),
  /** Step 5.06: their personal details were removed; the name reads "Former member". */
  erased: z.boolean().default(false),
});
export type MemberSummary = z.infer<typeof memberSummarySchema>;

export const listMembersResponseSchema = z.object({
  youId: z.string(),
  yourRole: roleSchema,
  members: z.array(memberSummarySchema),
  /** Step 5.02: whether this deployment sends email. When it does, invites go by themselves and can be sent again. */
  emailOn: z.boolean(),
});
export type ListMembersResponse = z.infer<typeof listMembersResponseSchema>;

export const memberOptionsResponseSchema = z.object({
  teamName: z.string(),
  timeZone: z.string(),
  projects: z.array(z.object({ id: z.string(), name: z.string() })),
});

export const memberResponseSchema = z.object({
  member: memberSummarySchema,
  /** Step 5.02, on adding someone: true when the invite went by email, false when it couldn't. Absent with email off. */
  emailed: z.boolean().optional(),
});
export type MemberResponse = z.infer<typeof memberResponseSchema>;

/** The message an admin copies to someone they add: the app's address and which Google account to use. */
export function inviteMessage(teamName: string, appUrl: string, email: string) {
  return `You're invited to the ${teamName} team on TishU.\nOpen ${appUrl} and sign in as ${email}.`;
}

export const okResponseSchema = z.object({ ok: z.literal(true) });

/** Step 1.07: the Members page warns while the team rests on one owner. Revoked and ended owners don't count. */
export const onlyOneOwner = (members: { role: Role; status: string }[]) =>
  members.filter((m) => m.role === "owner" && (m.status === "active" || m.status === "invited"))
    .length === 1;
