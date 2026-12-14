import type { Role } from "@tishu/shared";

export type AuthContext = {
  sessionId: string;
  /** The Google account signed in. */
  userId: string;
  member: {
    id: string;
    name: string;
    role: Role;
    endsOn: number | null;
    quietHours: { start: string; end: string } | null;
    notifySummary: boolean;
    notifyDone: boolean;
    notifyOverdue: boolean;
  };
  team: {
    id: string;
    name: string;
    timezone: string;
    membersCanEditPrompts: boolean;
    membersCanAssign: boolean;
    membersCanWriteGuides: boolean;
    changedAt: number;
  };
  /** Projects this member may see. Queried on first use, then remembered for the request. */
  allowedProjectIds: () => Promise<string[]>;
  /** A lead's own branches, for `can()`. Empty for every other role. Queried on first use. */
  ownBranchIds: () => Promise<string[]>;
};

export type AppEnv = {
  Bindings: Env;
  Variables: { auth: AuthContext; requestId: string };
};
