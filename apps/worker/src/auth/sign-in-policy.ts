import { DEFAULT_TEAM_SIGN_IN, type SignInProvider, teamSignInMethodsSchema } from "@tishu/shared";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { signInMethods } from "../db/schema";

/** Step 5.03: a team's allowed ways in. A broken value reads as the default rather than locking everyone out. */
export function readTeamSignInMethods(value: unknown): SignInProvider[] {
  const parsed = teamSignInMethodsSchema.safeParse(value);
  return parsed.success ? parsed.data : [...DEFAULT_TEAM_SIGN_IN];
}

export const teamAllows = (team: { signInMethods: unknown }, provider: SignInProvider) =>
  readTeamSignInMethods(team.signInMethods).includes(provider);

/**
 * The way a session was opened. Sessions from before step 5.03 record none, and were all Google; so is a session whose
 * way in has since been removed, which removal signs out anyway.
 */
export async function sessionProvider(db: Db, methodId: string | null): Promise<SignInProvider> {
  if (!methodId) return "google";
  const [row] = await db
    .select({ provider: signInMethods.provider })
    .from(signInMethods)
    .where(eq(signInMethods.id, methodId));
  return row?.provider ?? "google";
}
