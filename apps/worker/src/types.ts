import type { Role, SignInProvider } from "@tishu/shared";
import type { ConnectorCaller } from "./connector/caller";

export type AuthContext = {
  sessionId: string;
  /** The account signed in. */
  userId: string;
  /** Step 5.03: the way in this session was opened with. Null for a connector call, or a session from before 5.03. */
  signInMethodId: string | null;
  member: {
    id: string;
    name: string;
    role: Role;
    endsOn: number | null;
    quietHours: { start: string; end: string } | null;
    notifySummary: boolean;
    notifyDone: boolean;
    notifyOverdue: boolean;
    /** Step 5.02. */
    emailSummary: boolean;
    emailReview: boolean;
    /** Step 4.03. */
    preferredLanguage: string | null;
  };
  team: {
    id: string;
    name: string;
    timezone: string;
    /** Shown before a task's number, as in KOV-42. Null only on a team made before migration 0005; read as TSK. */
    taskPrefix: string | null;
    membersCanEditPrompts: boolean;
    membersCanAssign: boolean;
    membersCanWriteGuides: boolean;
    /** Step 3.05. Read with `readWorkingDays`, which mends a broken value. */
    workingDays: unknown;
    streaksOn: boolean;
    /** Step 4.01: the team's AI switch, and its own monthly budget in millionths of a dollar (null: the default). */
    aiEnabled: boolean;
    aiMonthlyBudgetMicros: number | null;
    /** Step 4.03: read with `readTeamLanguages`. */
    aiLanguages: unknown;
    /** Step 4.05: whoever hands in work may see a pre-review of it before sending. */
    aiPreReviewOwn: boolean;
    /** Step 5.03: the ways members may sign in to this team. */
    signInMethods: SignInProvider[];
    /** Step 5.04: read with `teamPlan`, which treats a broken value or an ended plan as free. */
    plan: string;
    planUntil: number | null;
    /** Step 5.05: for the owner's failed-payment banner. */
    billingStatus: string | null;
    billingGraceUntil: number | null;
    /** Step 5.06: set while the owner's request to delete the team waits out its 30 days. */
    deletionRequestedAt: number | null;
    deletionDueAt: number | null;
    /** Step 5.07: set while the operator has the team suspended. It is read-only meanwhile. */
    suspendedAt: number | null;
    changedAt: number;
  };
  /** Projects this member may see. Queried on first use, then remembered for the request. */
  allowedProjectIds: () => Promise<string[]>;
  /** A lead's own branches, for `can()`. Empty for every other role. Queried on first use. */
  ownBranchIds: () => Promise<string[]>;
  /** Step 3.01: "claude" when the request is a tool call through the Claude connector, null otherwise. */
  via: "claude" | null;
};

/** The audit_log source for a change made in this request. */
export const auditSource = (auth: AuthContext) => (auth.via ? "connector" : "web");

export type AppEnv = {
  /** CONNECTOR_CALLER is set only on the in-process requests the Claude connector makes (connector/caller.ts). */
  Bindings: Env & { CONNECTOR_CALLER?: ConnectorCaller };
  Variables: { auth: AuthContext; requestId: string };
};
