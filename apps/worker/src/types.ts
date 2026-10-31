import type { Role } from "@tishu/shared";

export type AuthContext = {
  sessionId: string;
  member: { id: string; name: string; role: Role; endsOn: number | null };
  team: {
    id: string;
    name: string;
    teamCode: string;
    internsCanEditPrompts: boolean;
    internsCanAssign: boolean;
    changedAt: number;
  };
  /** Projects this member may see. Queried on first use, then remembered for the request. */
  allowedProjectIds: () => Promise<string[]>;
};

export type AppEnv = {
  Bindings: Env;
  Variables: { auth: AuthContext };
};
