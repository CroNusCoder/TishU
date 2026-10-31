import type { Role } from "@tishu/shared";

export type AuthContext = {
  member: { id: string; name: string; role: Role; endsOn: number | null };
  team: {
    id: string;
    name: string;
    teamCode: string;
    internsCanEditPrompts: boolean;
    internsCanAssign: boolean;
  };
};

export type AppEnv = {
  Bindings: Env;
  Variables: { auth: AuthContext };
};
