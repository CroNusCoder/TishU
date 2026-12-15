import { filesHost } from "../src/files-host";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import { app } from "../src/index";
import { call, makeTeam, randomIp, signIn } from "./helpers";

/**
 * Gate A: every `/api` route, what lets someone through, and what it checks. docs/security-gate-a.md has the same list
 * with the tests behind each rule. A route added without a row here fails the first test, so nobody adds one without
 * deciding who may use it.
 *
 * Every route also passes, in this order (src/index.ts): the per-address rate limit, the body size limit, the Origin and
 * JSON checks on writes, then either the stricter signed-out limit (public) or sign-in and the per-session limit
 * (session). Bodies and queries go through Zod (`parseJson`, `parseQuery`); every query is limited to the session's team.
 */
type Access = "public" | "session" | "operator";
/** `oauth`: signed out but called by apps, so the connector's own per-address limit (OAUTH_LIMIT) applies instead. */
const ROUTES: Record<string, { access: Access; rule: string; limit?: "oauth" }> = {
  "GET /api/health": {
    access: "public",
    rule: "step 5.08: database, storage and cron state only; reads one row, writes nothing",
  },
  "GET /api/status": {
    access: "public",
    rule: "step 5.08: the operator's status note, meant for everyone; no team data",
  },
  "ALL /api/clip/:id": { access: "public", rule: "405 for other methods" },
  "PUT /api/clip/:id": {
    access: "public",
    rule: "Quick Send: anonymous, encrypted in the browser, no link to team data",
  },
  "GET /api/clip/:id": { access: "public", rule: "Quick Send: 256-bit id" },
  "DELETE /api/clip/:id": { access: "public", rule: "Quick Send: 256-bit id" },
  "GET /api/auth/google/start": { access: "public", rule: "starts sign-in: state, PKCE, nonce" },
  "GET /api/auth/google/callback": {
    access: "public",
    rule: "finishes sign-in: state, PKCE, nonce, ID token checks, invitation",
  },
  "GET /api/auth/google/fake": { access: "public", rule: "local only; 404 anywhere else" },
  "GET /api/auth/google/fake/approve": { access: "public", rule: "local only; 404 anywhere else" },
  "POST /api/auth/signout": { access: "public", rule: "deletes only the session it was sent with" },
  // Step 5.03.
  "GET /api/auth/microsoft/start": { access: "public", rule: "starts sign-in: state, PKCE, nonce" },
  "GET /api/auth/microsoft/callback": {
    access: "public",
    rule: "finishes sign-in: state, PKCE, nonce, issuer = tenant, audience; email only if Microsoft verified it",
  },
  "GET /api/auth/microsoft/fake": { access: "public", rule: "local only; 404 anywhere else" },
  "GET /api/auth/microsoft/fake/approve": {
    access: "public",
    rule: "local only; 404 anywhere else",
  },
  "GET /api/auth/options": { access: "public", rule: "which ways in are set up; no account data" },
  "POST /api/auth/email/start": {
    access: "public",
    rule: "Zod body; per-address and per-IP limits in D1; same answer for every address; code stored hashed",
  },
  "POST /api/auth/email/verify": {
    access: "public",
    rule: "Zod body; per-address and per-IP limits; 5 tries a code, counted atomically; single use; 10 minutes",
  },
  "GET /api/setup": {
    access: "public",
    rule: "the setup grant from a Google sign-in with no team (hashed, 30 minutes); only that account's own state",
  },
  "POST /api/setup/team": {
    access: "public",
    rule: "the setup grant; waitlist gate; per-account and per-address creation limits in D1; Zod body",
  },
  "GET /api/email/unsubscribe/:token": {
    access: "public",
    rule: "the 128-bit-plus token from one email, stored hashed; says only which email it stops",
  },
  "POST /api/email/unsubscribe/:token": {
    access: "public",
    rule: "the token; turns off only that email for that member; no Origin or JSON check (RFC 8058 one-click)",
  },
  "POST /api/email/webhook": {
    access: "public",
    rule: "Svix HMAC-SHA256 signature, 5-minute window; acts only on bounce and complaint, by address hash",
  },
  "POST /api/billing/webhook": {
    access: "public",
    rule: "Paddle's HMAC signature, 30 s window; each event applied once",
  },
  "POST /api/waitlist": {
    access: "public",
    rule: "honeypot; 5 an hour per address and 200 an hour in all, in D1; same answer for new, repeat and bot",
  },

  "GET /api/me": { access: "session", rule: "own member" },
  "GET /api/teams": {
    access: "session",
    rule: "own account's live memberships; not through the connector",
  },
  "POST /api/teams": {
    access: "session",
    rule: "own account; waitlist gate; per-account and per-address creation limits; moves this session only",
  },
  "POST /api/teams/switch": {
    access: "session",
    rule: "only to a team where this account has a live membership, else 404; this session only",
  },
  "POST /api/teams/leave": {
    access: "session",
    rule: "own membership; the only owner can't leave",
  },
  "POST /api/teams/transfer": {
    access: "session",
    rule: 'can("transfer_ownership"), else 404; target active in this team and not a guest',
  },
  "GET /api/teams/checklist": { access: "session", rule: 'can("see_setup_checklist"), else 404' },
  "POST /api/teams/checklist/dismiss": {
    access: "session",
    rule: 'can("see_setup_checklist"), else 404',
  },
  "PATCH /api/me/preferences": { access: "session", rule: "own member" },
  "GET /api/me/sign-in-methods": {
    access: "session",
    rule: "own account only; 404 for the connector",
  },
  "DELETE /api/me/sign-in-methods/:id": {
    access: "session",
    rule: "own account only, else 404; not the last; not the one this session used; signs out its sessions",
  },
  "POST /api/logout/all": { access: "session", rule: "own sessions" },
  "GET /api/devices": { access: "session", rule: "own sessions" },
  "POST /api/devices/sign-out-others": { access: "session", rule: "own sessions" },
  "GET /api/devices/push": { access: "session", rule: "this session's push subscription" },
  "POST /api/devices": { access: "session", rule: "this session's push subscription" },
  "DELETE /api/devices": { access: "session", rule: "this session's push subscription" },
  "DELETE /api/devices/:id": { access: "session", rule: "own sessions; 404 for anyone else's" },
  "GET /api/changes": { access: "session", rule: "the team's change stamp" },
  "GET /api/live": {
    access: "session",
    rule: "WebSocket to own team's room only; Origin checked; events carry kind and id, never content",
  },
  "GET /api/home": { access: "session", rule: "allowed projects" },
  "GET /api/risk": {
    access: "session",
    rule: 'allowed projects where can("see_risk"); empty for members and guests',
  },
  "GET /api/notifications": { access: "session", rule: "own notifications" },
  "GET /api/updates": {
    access: "session",
    rule: 'can("manage_updates"), else 404; this team only',
  },
  "POST /api/updates": {
    access: "session",
    rule: 'can("manage_updates"), else 404; facts compiled from this team only; no names',
  },
  "GET /api/updates/facts": {
    access: "session",
    rule: 'can("manage_updates"), else 404; this team\'s month only; no names',
  },
  "GET /api/updates/:id": {
    access: "session",
    rule: 'can("manage_updates"); this team\'s, else 404',
  },
  "PUT /api/updates/:id": {
    access: "session",
    rule: 'can("manage_updates"); this team\'s, else 404',
  },
  "DELETE /api/updates/:id": {
    access: "session",
    rule: 'can("manage_updates"); this team\'s, else 404',
  },
  "GET /api/notifications/unread": { access: "session", rule: "own notifications" },
  "POST /api/notifications/read-all": { access: "session", rule: "own notifications" },
  "POST /api/notifications/:id/read": { access: "session", rule: "own notifications" },
  "GET /api/team": { access: "session", rule: "the team's names and roles; no emails" },
  "GET /api/team/health": { access: "session", rule: 'can("team_settings")' },
  "GET /api/team/usage": { access: "session", rule: 'can("see_usage")' },
  "ALL /api/team/deletion/*": {
    access: "session",
    rule: 'can("delete_team"), owner only, before any deletion route',
  },
  "GET /api/team/deletion": { access: "session", rule: 'can("delete_team"); this team only' },
  "POST /api/team/deletion": {
    access: "session",
    rule: 'can("delete_team"); typed team name; no running subscription',
  },
  "DELETE /api/team/deletion": {
    access: "session",
    rule: 'can("delete_team"); only before the 30 days are up',
  },
  "GET /api/exports": {
    access: "session",
    rule: 'can("export_team") or can("export_own_data"); personal ones only their own',
  },
  "POST /api/exports": {
    access: "session",
    rule: "as GET; one building at a time; 3 a day",
  },
  "POST /api/exports/:id/continue": {
    access: "session",
    rule: "this team's export, and the asker's own if personal; else 404",
  },
  "POST /api/exports/:id/link": {
    access: "session",
    rule: "as continue; ready and not expired; signed files-host link",
  },
  "POST /api/members/:id/erase": {
    access: "session",
    rule: 'can("erase_member"); this team; revoked or ended only; typed name',
  },
  "GET /api/billing": { access: "session", rule: 'can("manage_billing"); this team only' },
  "POST /api/billing/checkout": {
    access: "session",
    rule: 'can("manage_billing"); free plan only; link checked',
  },
  "POST /api/billing/portal": {
    access: "session",
    rule: 'can("manage_billing"); this team\'s customer; link checked',
  },
  "GET /api/ai/status": {
    access: "session",
    rule: 'can("use_ai"); says only whether AI is available and why not',
  },
  "GET /api/ai": { access: "session", rule: 'can("see_ai_usage"); this team\'s usage only' },
  "PATCH /api/ai": {
    access: "session",
    rule: 'can("manage_ai"); budget capped at the deployment default',
  },
  "POST /api/ai/explain": {
    access: "session",
    rule: 'can("use_ai"); only a task or guide this person can read; cached per team',
  },
  "POST /api/ai/translate": {
    access: "session",
    rule: 'can("use_ai"); only a task or guide this person can read; only the team\'s languages',
  },
  "POST /api/ai/notes": {
    access: "session",
    rule: 'can("use_ai"); same lists as task-draft; decisions only for someone who may record one; saves nothing',
  },
  "POST /api/ai/pre-review": {
    access: "session",
    rule: 'can("use_ai"); task visible, waiting for review and mayReview, else 404; kept per hand-in; never moves the task',
  },
  "POST /api/ai/pre-review/preview": {
    access: "session",
    rule: "team setting on and maySubmit (the person doing it), else 404; saves nothing; never moves the task",
  },
  "POST /api/ai/ask": {
    access: "session",
    rule: 'can("use_ai"); task visible, else 404; answers only from the task and its guides; kept on the task',
  },
  "GET /api/ai/questions": {
    access: "session",
    rule: "task visible, else 404; that task's questions only",
  },
  "POST /api/ai/risk-advice": {
    access: "session",
    rule: 'can("use_ai"); only tasks the radar shows this person (can("see_risk")); titles and reasons only; nothing kept',
  },
  "POST /api/ai/review-summary": {
    access: "session",
    rule: 'can("use_ai") and can("manage_weekly_review"), else 404; an unpublished review of this team; counts, no names; saves nothing',
  },
  "POST /api/ai/monthly-update": {
    access: "session",
    rule: 'can("use_ai") and can("manage_updates"), else 404; this team\'s facts, no names; saves nothing',
  },
  "GET /api/ai/guide-gaps": {
    access: "session",
    rule: 'can("see_guide_gaps"); guide readable, else 404; only questions on tasks this person can see',
  },
  "POST /api/ai/task-draft": {
    access: "session",
    rule: 'can("use_ai"); lists only what this person could pick in New task; saves nothing',
  },
  "PATCH /api/team/settings": { access: "session", rule: 'can("team_settings")' },
  "PATCH /api/team/sign-in": {
    access: "session",
    rule: 'can("team_settings"); Zod body: at least one way; never the way the admin is signed in with',
  },
  "PATCH /api/team/rhythm": {
    access: "session",
    rule: 'can("team_settings"); Zod body: working days and the streak switch',
  },
  "ALL /api/prompts/*": {
    access: "session",
    rule: 'can("see_team_library"): guests get an empty list and 404 for the rest',
  },
  "ALL /api/updates/*": {
    access: "session",
    rule: 'can("manage_updates") for every updates route, else 404',
  },
  "ALL /api/members/*": {
    access: "session",
    rule: 'can("manage_members") for every members route',
  },
  "GET /api/members": { access: "session", rule: 'can("manage_members")' },
  "GET /api/members/options": { access: "session", rule: 'can("manage_members")' },
  "POST /api/members": { access: "session", rule: 'can("manage_members", targetRole)' },
  "PATCH /api/members/:id": { access: "session", rule: 'can("manage_members", targetRole)' },
  "POST /api/members/:id/revoke": { access: "session", rule: 'can("manage_members", targetRole)' },
  "POST /api/members/:id/restore": { access: "session", rule: 'can("manage_members", targetRole)' },
  "GET /api/members/:id/handover": {
    access: "session",
    rule: 'can("manage_members", targetRole); candidates are people who can see each project',
  },
  "POST /api/members/:id/handover": {
    access: "session",
    rule: 'can("manage_members", targetRole); every pick checked against what they hold and who may take it',
  },
  "POST /api/members/:id/invite": {
    access: "session",
    rule: 'can("manage_members", targetRole); invited only; one per 10 minutes; email limits',
  },
  "POST /api/members/:id/reset-sign-in": {
    access: "session",
    rule: 'can("manage_members", targetRole)',
  },
  "GET /api/projects/history": {
    access: "session",
    rule: 'can("see_map_history"); today\'s visible tree only, counts cut down to allowed projects',
  },
  "GET /api/projects/overlays": {
    access: "session",
    rule: 'can("see_map_overlays"); every fact cut down to allowed projects',
  },
  "GET /api/projects/tree": {
    access: "session",
    rule: "whole tree but for guests; canManage from can()",
  },
  "GET /api/projects/owners": { access: "session", rule: "manages at least one project" },
  "GET /api/projects/:id": { access: "session", rule: "allowed projects" },
  "GET /api/projects/:id/people": { access: "session", rule: "allowed projects" },
  "POST /api/projects": { access: "session", rule: 'can("manage_projects", parent)' },
  "PATCH /api/projects/:id": {
    access: "session",
    rule: 'can("manage_projects") here and at the new parent',
  },
  "POST /api/projects/:id/archive": { access: "session", rule: 'can("manage_projects")' },
  "POST /api/tasks/:id/files": { access: "session", rule: "a task they can work on" },
  "GET /api/tasks": { access: "session", rule: "allowed projects" },
  "POST /api/tasks": {
    access: "session",
    rule: 'can("create_task"); a captureId must be their own draft',
  },
  "GET /api/tasks/:id": { access: "session", rule: "allowed projects" },
  "PATCH /api/tasks/:id": {
    access: "session",
    rule: 'can("edit_task") and can("assign_task"); status moves by canMoveStatus',
  },
  "POST /api/tasks/:id/archive": { access: "session", rule: 'can("edit_task")' },
  "POST /api/tasks/:id/submit": {
    access: "session",
    rule: "the assignee, when there's a reviewer",
  },
  "POST /api/tasks/:id/review": { access: "session", rule: 'can("review_submission")' },
  "PUT /api/tasks/:id/skills": {
    access: "session",
    rule: 'can("edit_task", details) and can("tag_skills")',
  },
  "PUT /api/tasks/:id/guides": {
    access: "session",
    rule: 'can("edit_task", details) and can read each guide',
  },
  "POST /api/tasks/:id/checklist": { access: "session", rule: 'can("edit_task", details)' },
  "PATCH /api/tasks/:id/checklist/:itemId": {
    access: "session",
    rule: 'can("edit_task", checklist)',
  },
  "DELETE /api/tasks/:id/checklist/:itemId": {
    access: "session",
    rule: 'can("edit_task", details)',
  },
  "POST /api/tasks/:id/comments": { access: "session", rule: 'can("comment")' },
  "GET /api/files/:id": { access: "session", rule: "a task in their allowed projects" },
  "DELETE /api/files/:id": { access: "session", rule: "uploader or a task editor" },
  "GET /api/search": { access: "session", rule: "allowed projects" },
  "GET /api/palette": {
    access: "session",
    rule: "allowed projects; readable guides; no people for guests; 120 a minute each",
  },
  "GET /api/views": { access: "session", rule: "own views and the team's shared ones" },
  "POST /api/views": {
    access: "session",
    rule: 'can("share_view") to share; filters must name what the saver can see; 50 each',
  },
  "PATCH /api/views/:id": {
    access: "session",
    rule: 'visible or 404; can("edit_view"); can("share_view") to share',
  },
  "DELETE /api/views/:id": { access: "session", rule: 'visible or 404; can("edit_view")' },
  "ALL /api/captures/*": {
    access: "session",
    rule: 'can("capture") or 404, before any capture route',
  },
  "GET /api/captures": { access: "session", rule: 'can("capture"); own drafts only' },
  "POST /api/captures": { access: "session", rule: 'can("capture"); 200 drafts each' },
  "PATCH /api/captures/:id": { access: "session", rule: 'can("capture"); own draft or 404' },
  "DELETE /api/captures/:id": { access: "session", rule: 'can("capture"); own draft or 404' },
  "POST /api/captures/:id/files": {
    access: "session",
    rule: 'can("capture"); own draft; 5 files; upload checks and limit',
  },
  "GET /api/captures/:id/files/:fileId": {
    access: "session",
    rule: 'can("capture"); own draft or 404; signed link',
  },
  "GET /api/prompts": { access: "session", rule: "the team's prompts" },
  "POST /api/prompts": { access: "session", rule: 'can("edit_prompts")' },
  "GET /api/prompts/:id": { access: "session", rule: "the team's prompts" },
  "PATCH /api/prompts/:id": { access: "session", rule: 'can("edit_prompts")' },
  "POST /api/prompts/:id/restore": { access: "session", rule: 'can("edit_prompts")' },
  "POST /api/prompts/:id/archive": { access: "session", rule: 'can("edit_prompts")' },
  "PUT /api/prompts/:id/answers": { access: "session", rule: "own answers" },
  "DELETE /api/prompts/:id/answers": { access: "session", rule: "own answers" },
  "GET /api/guides": { access: "session", rule: "guides they can read" },
  "POST /api/guides": { access: "session", rule: 'can("write_guides") where it goes' },
  "GET /api/guides/:id": { access: "session", rule: "guides they can read" },
  "GET /api/guides/:id/versions/:version": { access: "session", rule: "guides they can read" },
  "PATCH /api/guides/:id": { access: "session", rule: 'can("write_guides"), both ends of a move' },
  "POST /api/guides/:id/restore": { access: "session", rule: 'can("write_guides")' },
  "POST /api/guides/:id/archive": { access: "session", rule: 'can("write_guides")' },
  "GET /api/checkins/today": { access: "session", rule: "own check-in" },
  "POST /api/checkins": { access: "session", rule: 'can("comment")' },
  "POST /api/checkins/:id/resolve": { access: "session", rule: 'can("resolve_blocked")' },
  "GET /api/availability": { access: "session", rule: 'can("see_availability")' },
  "POST /api/availability": { access: "session", rule: 'can("set_availability")' },
  "DELETE /api/availability/:id": { access: "session", rule: 'can("set_availability")' },
  "GET /api/templates": { access: "session", rule: "the team's templates" },
  "POST /api/templates": { access: "session", rule: 'can("manage_templates")' },
  "PUT /api/templates/:id": { access: "session", rule: 'can("manage_templates")' },
  "POST /api/templates/:id/archive": { access: "session", rule: 'can("manage_templates")' },
  "POST /api/templates/:id/use": { access: "session", rule: 'can("create_task")' },
  "GET /api/skills": { access: "session", rule: 'can("tag_skills")' },
  "GET /api/skills/map": {
    access: "session",
    rule: 'can("tag_skills"); counts by can("see_skill_counts"), grid by can("see_skill_grid")',
  },
  "GET /api/skills/people/:memberId": {
    access: "session",
    rule: 'can("tag_skills"); a live member of the team; counts by can("see_skill_counts")',
  },
  "GET /api/skills/suggest": {
    access: "session",
    rule: 'can("create_task") for someone else in a project they can see',
  },
  "GET /api/handover/wrap-up": {
    access: "session",
    rule: 'their own, and can("read_handover") for people ending within 7 days',
  },
  "GET /api/handover/:memberId": {
    access: "session",
    rule: 'a non-guest of the team; can("read_handover")',
  },
  "PUT /api/handover/:memberId/note": {
    access: "session",
    rule: 'can("read_handover") or 404; can("write_handover") or 403',
  },
  "GET /api/certificates": {
    access: "session",
    rule: 'the team\'s for can("issue_certificates"), otherwise their own',
  },
  "GET /api/certificates/settings": { access: "session", rule: 'can("issue_certificates")' },
  "PUT /api/certificates/settings": { access: "session", rule: 'can("issue_certificates")' },
  "GET /api/certificates/facts": {
    access: "session",
    rule: 'can("issue_certificates"); a non-guest member of the team',
  },
  "POST /api/certificates": {
    access: "session",
    rule: 'can("issue_certificates"); facts worked out on the server; tasks must be their approved work',
  },
  "GET /api/certificates/:id": {
    access: "session",
    rule: 'the team\'s; can("see_certificates", memberId)',
  },
  "POST /api/certificates/:id/revoke": { access: "session", rule: 'can("issue_certificates")' },
  "PATCH /api/certificates/:id": {
    access: "session",
    rule: 'can("issue_certificates"); task titles can only be removed',
  },
  "GET /api/portfolio": { access: "session", rule: 'can("manage_portfolio", themselves)' },
  "PUT /api/portfolio": { access: "session", rule: 'can("manage_portfolio", themselves)' },
  "GET /api/public/verify/:publicId": {
    access: "public",
    rule: "128-bit public id; who, role, dates and valid or revoked only; no emails",
  },
  "GET /api/public/portfolio/:handle": {
    access: "public",
    rule: "only when its owner turned it on; no revoked or hidden items; no emails",
  },
  // Step 5.10: share links. test/share-links.test.ts checks the view field by field.
  "GET /api/public/share/:token": {
    access: "public",
    rule: "256-bit token kept hashed; 404 when revoked, expired or closed; passcode header, locks after 5 tries; no comments, check-ins, guides, files, prompts, emails or ids",
  },
  "GET /api/share-links": {
    access: "session",
    rule: 'live links filtered by can("manage_share_links")',
  },
  "POST /api/share-links": {
    access: "session",
    rule: 'project in team or 404; can("manage_share_links") or 404; 100 live links per team',
  },
  "POST /api/share-links/:id/revoke": {
    access: "session",
    rule: 'link in team or 404; can("manage_share_links") or 404',
  },
  // Step 5.11: the public template gallery. test/gallery.test.ts checks the public copy.
  "GET /api/public/gallery": {
    access: "public",
    rule: "approved only; no ids, people, projects or team",
  },
  "GET /api/public/gallery/:publicId": {
    access: "public",
    rule: "128-bit public id; approved only or 404; the scrubbed copy and nothing else",
  },
  "POST /api/public/gallery/:publicId/report": {
    access: "public",
    rule: "approved only or 404; adds one to a count",
  },
  // Step 5.12: hiring. test/hiring.test.ts checks the applicant reaches one task and nothing else.
  "GET /api/public/openings/:publicId": {
    access: "public",
    rule: "128-bit public id; open openings only or 404; the team's name and nothing else of it",
  },
  "POST /api/public/openings/:publicId/apply": {
    access: "public",
    rule: "per-IP and per-opening limits in D1; honeypot; consent required; Zod body; same answer every time",
  },
  "GET /api/trial": {
    access: "public",
    rule: "the trial pass (hashed, 12 hours); only applications under that verified address; one task each",
  },
  "POST /api/trial/:applicantId/submit": {
    access: "public",
    rule: "the trial pass; only an application under that address or 404; Zod body",
  },
  "POST /api/trial/signout": {
    access: "public",
    rule: "ends only the pass it was sent with",
  },
  "ALL /api/hiring/*": {
    access: "session",
    rule: 'can("manage_hiring") or 404, before any hiring route',
  },
  "GET /api/hiring/openings": {
    access: "session",
    rule: 'can("manage_hiring") or 404; own team only',
  },
  "POST /api/hiring/openings": {
    access: "session",
    rule: 'can("manage_hiring") or 404; template and project in team; 20 open per team',
  },
  "PATCH /api/hiring/openings/:id": {
    access: "session",
    rule: 'can("manage_hiring") or 404; opening in team or 404',
  },
  "GET /api/hiring/openings/:id/applicants": {
    access: "session",
    rule: 'can("manage_hiring") or 404; opening in team or 404',
  },
  "POST /api/hiring/applicants/:id/trial": {
    access: "session",
    rule: 'can("manage_hiring") or 404; applicant in team or 404; new only',
  },
  "POST /api/hiring/applicants/:id/accept": {
    access: "session",
    rule: 'can("manage_hiring") or 404; applicant in team or 404; the "Add person" checks',
  },
  "POST /api/hiring/applicants/:id/decline": {
    access: "session",
    rule: 'can("manage_hiring") or 404; applicant in team or 404',
  },
  "DELETE /api/hiring/applicants/:id": {
    access: "session",
    rule: 'can("manage_hiring") or 404; applicant in team or 404; not accepted ones',
  },
  "POST /api/gallery/preview": {
    access: "session",
    rule: 'can("submit_to_gallery") or 404; template in team or 404; returns the scrubbed copy',
  },
  "POST /api/gallery": {
    access: "session",
    rule: 'can("submit_to_gallery") or 404; template in team or 404; copy built on the server; 10 waiting per team',
  },
  "GET /api/gallery/mine": {
    access: "session",
    rule: 'can("submit_to_gallery") or 404; own team only',
  },
  "POST /api/gallery/:id/withdraw": {
    access: "session",
    rule: 'can("submit_to_gallery") or 404; submission in team or 404',
  },
  "POST /api/gallery/use/:publicId": {
    access: "session",
    rule: 'can("manage_templates") or 404; approved only; team guides only with can("write_guides")',
  },
  // Step 3.01: the Claude connector. The OAuth endpoints are called by Claude's servers, not the browser: no cookie, no
  // Origin check, form bodies, their own per-address limit (OAUTH_LIMIT). test/connector.test.ts covers each rule.
  "ALL /api/oauth/*": {
    access: "public",
    rule: "OAUTH_LIMIT per address; CORS for apps",
    limit: "oauth",
  },
  "OPTIONS /api/oauth/*": { access: "public", rule: "CORS preflight only", limit: "oauth" },
  "POST /api/oauth/register": {
    access: "public",
    rule: "dynamic registration: https or loopback redirects only; public clients only",
    limit: "oauth",
  },
  "POST /api/oauth/token": {
    access: "public",
    rule: "single-use 5-minute code, exact redirect, PKCE S256; refresh rotates, reuse revokes the grant",
    limit: "oauth",
  },
  "POST /api/oauth/revoke": {
    access: "public",
    rule: "revokes only the grant the token belongs to",
    limit: "oauth",
  },
  "GET /api/connector/consent": {
    access: "session",
    rule: 'checks the app and its redirect; shows whether can("use_connector")',
  },
  "POST /api/connector/consent": {
    access: "session",
    rule: 'can("use_connector"); the code is for this member and team only',
  },
  "GET /.well-known/oauth-protected-resource": {
    access: "public",
    rule: "fixed metadata; nothing secret",
    limit: "oauth",
  },
  "GET /.well-known/oauth-protected-resource/mcp": {
    access: "public",
    rule: "fixed metadata; nothing secret",
    limit: "oauth",
  },
  "GET /.well-known/oauth-authorization-server": {
    access: "public",
    rule: "fixed metadata; nothing secret",
    limit: "oauth",
  },
  // /mcp checks its own bearer token (src/connector/mcp.ts): Origin, OAUTH_LIMIT, token, CONNECTOR_LIMIT per grant,
  // then each tool's scope and the same can() checks as the web app, because tools call the API in-process.
  "POST /mcp": {
    access: "public",
    rule: "connector token; scope per tool; the API's own checks",
    limit: "oauth",
  },
  "OPTIONS /mcp": { access: "public", rule: "CORS preflight only", limit: "oauth" },
  "GET /mcp": { access: "public", rule: "405", limit: "oauth" },
  "DELETE /mcp": { access: "public", rule: "405", limit: "oauth" },
  "PUT /mcp": { access: "public", rule: "405", limit: "oauth" },
  "PATCH /mcp": { access: "public", rule: "405", limit: "oauth" },
  "GET /api/connector/apps": { access: "session", rule: 'can("use_connector") or 404' },
  "ALL /api/reviews/*": {
    access: "session",
    rule: 'can("see_weekly_review") or 404, before any review route',
  },
  "GET /api/reviews": {
    access: "session",
    rule: 'can("see_weekly_review") or 404; drafts only with can("manage_weekly_review")',
  },
  "GET /api/reviews/:id": {
    access: "session",
    rule: "the team's review; a draft needs manage_weekly_review; facts limited to projects they see",
  },
  "PUT /api/reviews/:id/notes": {
    access: "session",
    rule: 'can("manage_weekly_review") or 404; 409 once published',
  },
  "POST /api/reviews/:id/publish": {
    access: "session",
    rule: 'can("manage_weekly_review") or 404; 409 once published',
  },
  "ALL /api/goals/*": { access: "session", rule: 'can("see_goals") or 404, before any goal route' },
  "GET /api/goals": {
    access: "session",
    rule: "the team's goals for one quarter; linked branches named only if the member sees them",
  },
  "GET /api/goals/:id": { access: "session", rule: "the team's goal, not archived, or 404" },
  "POST /api/goals": {
    access: "session",
    rule: 'can("manage_goals") or 404; Zod body; 409 past five active goals a quarter',
  },
  "PUT /api/goals/:id": {
    access: "session",
    rule: 'can("manage_goals") or 404; the team\'s goal; 409 past five active goals a quarter',
  },
  "POST /api/goals/:id/archive": {
    access: "session",
    rule: 'can("manage_goals") or 404; the team\'s goal',
  },
  "ALL /api/decisions/*": {
    access: "session",
    rule: 'can("see_decisions") or 404, before any decision route',
  },
  "GET /api/decisions": {
    access: "session",
    rule: "the team's decisions in projects the member sees, and team-wide ones",
  },
  "GET /api/decisions/:id": {
    access: "session",
    rule: "the team's decision, in a project the member sees, or 404",
  },
  "POST /api/decisions": {
    access: "session",
    rule: 'can("record_decision") on its project or 403; Zod body; 409 when the old one is already replaced',
  },
  "PUT /api/decisions/:id": {
    access: "session",
    rule: 'can("record_decision") on its project or 403; 409 after 24 hours',
  },
  "ALL /api/shipped/*": {
    access: "session",
    rule: 'can("see_shipped") or 404, before any shipped route',
  },
  "GET /api/shipped": {
    access: "session",
    rule: "this team week's approvals on unarchived tasks in projects the member sees",
  },
  "PUT /api/shipped/:id/reaction": {
    access: "session",
    rule: "an approval the member can see, or 404; one reaction per person",
  },
  "DELETE /api/shipped/:id/reaction": {
    access: "session",
    rule: "an approval the member can see, or 404; removes only their own",
  },
  "POST /api/connector/apps/:id/revoke": {
    access: "session",
    rule: 'can("use_connector") or 404; the team\'s grants only',
  },
  // Step 5.07: the operator console. Its own short session on its own cookie (operator/session.ts); with none, or for an
  // address no longer in OPERATOR_EMAILS, every route is a 404 that counts against the signed-out limit.
  // test/operator.test.ts covers each rule, and that every write leaves an operator_audit line.
  "ALL /api/operator/*": { access: "operator", rule: "operator session or 404, before any route" },
  "GET /api/operator/me": {
    access: "operator",
    rule: "the operator's own address and session end",
  },
  "POST /api/operator/signout": { access: "operator", rule: "ends only this session; audited" },
  "GET /api/operator/teams": {
    access: "operator",
    rule: "numbers only: name, plan, seats, last active day, storage, AI spend, requests",
  },
  "GET /api/operator/teams/:id": { access: "operator", rule: "numbers only; 404 for no such team" },
  "POST /api/operator/teams/:id/plan": {
    access: "operator",
    rule: "Zod body with a reason; 409 while billing is active; audited in both logs",
  },
  "GET /api/operator/gallery": {
    access: "operator",
    rule: "the public copy only; never a team's own work",
  },
  "POST /api/operator/gallery/:id/approve": { access: "operator", rule: "pending only; audited" },
  "POST /api/operator/gallery/:id/reject": { access: "operator", rule: "pending only; audited" },
  "POST /api/operator/gallery/:id/remove": {
    access: "operator",
    rule: "pending or approved; audited",
  },
  "POST /api/operator/teams/:id/suspend": {
    access: "operator",
    rule: "Zod body with a reason; 409 when already suspended; audited in both logs",
  },
  "POST /api/operator/teams/:id/unsuspend": {
    access: "operator",
    rule: "Zod body with a reason; 409 when not suspended; audited in both logs",
  },
  "GET /api/operator/waitlist": {
    access: "operator",
    rule: "addresses on the waitlist; no team data",
  },
  "POST /api/operator/waitlist/:id/approve": {
    access: "operator",
    rule: "409 once approved; audited",
  },
  "GET /api/operator/audit": { access: "operator", rule: "the operator log, newest first" },
  "POST /api/operator/status": {
    access: "operator",
    rule: "step 5.08: Zod body, plain text up to 280 characters; audited",
  },
  "POST /api/operator/status/clear": {
    access: "operator",
    rule: "step 5.08: 409 when there's no note; audited",
  },
};

/** Middleware entries, not routes. */
const MIDDLEWARE = new Set(["ALL /*", "ALL /api/*", "ALL /.well-known/oauth-*"]);

const registered = [...new Set(app.routes.map((r) => `${r.method} ${r.path}`))].filter(
  (key) => !MIDDLEWARE.has(key),
);
const withIds = (path: string) => path.replace(/:[a-zA-Z]+/g, () => ulid()).replace("/*", "/x");
const sessionRoutes = Object.entries(ROUTES)
  .filter(([, row]) => row.access === "session")
  .map(([key]) => key.split(" ") as [string, string])
  .filter(([method]) => method !== "ALL");

const send = (method: string, path: string, headers: Record<string, string> = {}) =>
  call(withIds(path), {
    method,
    headers: { origin: "https://tishu.test", ...headers },
    ...(["POST", "PUT", "PATCH"].includes(method) && { body: {} }),
  });

describe("every /api route", () => {
  it("is in the reviewed list, and the list has nothing that isn't a route", () => {
    expect(registered.filter((key) => !(key in ROUTES))).toEqual([]);
    expect(Object.keys(ROUTES).filter((key) => !registered.includes(key))).toEqual([]);
  });

  it.each(sessionRoutes)("%s %s answers 401 without a session", async (method, path) => {
    const res = await send(method, path);
    expect(res.status).toBe(401);
  });

  it.each(sessionRoutes)("%s %s refuses a made-up token", async (method, path) => {
    const res = await send(method, path, { authorization: `Bearer ${"a".repeat(43)}` });
    expect(res.status).toBe(401);
  });

  it("the per-session rate limit covers every signed-in route", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.adminId);
    const auth = { authorization: `Bearer ${token}` };
    // Use up this session's limit (300 a minute in tests, as on staging and production), from many addresses.
    const useUpLimit = async () => {
      for (let i = 0; i < 700; i += 1) {
        if ((await call("/api/me", { headers: auth })).status === 429) return true;
      }
      return false;
    };
    expect(await useUpLimit()).toBe(true);
    for (const [method, path] of sessionRoutes) {
      let res = await send(method, path, auth);
      // The limit counts per minute, so a new minute can start partway through the list: use it up again and retry.
      if (res.status !== 429 && (await useUpLimit())) res = await send(method, path, auth);
      expect(res.status, `${method} ${path}`).toBe(429);
    }
  });

  it.each(
    Object.entries(ROUTES)
      .filter(([key, row]) => row.access === "operator" && !key.startsWith("ALL "))
      .map(([key]) => key.split(" ") as [string, string]),
  )(
    "%s %s is a 404 without an operator session, even with a team session",
    async (method, path) => {
      expect((await send(method, path)).status).toBe(404);
      const team = await makeTeam();
      const { token } = await signIn(team.adminId);
      expect((await send(method, path, { authorization: `Bearer ${token}` })).status).toBe(404);
    },
  );

  it("the signed-out rate limit covers every public route", async () => {
    const ip = randomIp();
    const from = { "cf-connecting-ip": ip };
    let limited = false;
    for (let i = 0; i < 100 && !limited; i += 1) {
      limited = (await call("/api/health", { headers: from })).status === 429;
    }
    expect(limited).toBe(true);
    const publicRoutes = Object.entries(ROUTES)
      .filter(
        ([key, row]) =>
          (row.access === "public" || row.access === "operator") &&
          !row.limit &&
          !key.startsWith("ALL "),
      )
      .map(([key]) => key.split(" ") as [string, string]);
    for (const [method, path] of publicRoutes) {
      const res = await send(method, path, from);
      expect(res.status, `${method} ${path}`).toBe(429);
    }
  });
});

describe("the connector's signed-out routes", () => {
  it("all share the connector's per-address limit", async () => {
    const from = { "cf-connecting-ip": randomIp() };
    let limited = false;
    for (let i = 0; i < 400 && !limited; i += 1) {
      limited =
        (await call("/.well-known/oauth-authorization-server", { headers: from })).status === 429;
    }
    expect(limited).toBe(true);
    const routes = Object.entries(ROUTES)
      .filter(([key, row]) => row.limit === "oauth" && !key.startsWith("ALL "))
      .map(([key]) => key.split(" ") as [string, string]);
    for (const [method, path] of routes) {
      const res = await send(method, path, from);
      expect(res.status, `${method} ${path}`).toBe(429);
    }
  });
});

// Gate C: the files hostname is reviewed too. It serves only signed file links; everything else is a 404.
const FILES_HOST_ROUTES = {
  "GET /f/:id": "a signed link, checked and unexpired, from the files hostname only",
  "GET /x/:id":
    "step 5.06: a signed export link (its own signing scope), for a ready, unexpired export",
  "ALL /*": "rate limit by IP, then 404 for anything else",
};

describe("the files hostname", () => {
  it("has only the reviewed routes", () => {
    const keys = [...new Set(filesHost.routes.map((r) => `${r.method} ${r.path}`))];
    expect(keys.sort()).toEqual(Object.keys(FILES_HOST_ROUTES).sort());
  });
});
