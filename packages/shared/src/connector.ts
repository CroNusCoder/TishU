import { z } from "zod";

// Step 3.01: the Claude connector. TishU is the OAuth authorisation server for its own MCP endpoint.

export const CONNECTOR_SCOPES = ["read", "write"] as const;
export type ConnectorScope = (typeof CONNECTOR_SCOPES)[number];

export const CONNECTOR_SCOPE_LABELS: Record<ConnectorScope, string> = {
  read: "See the team's projects, tasks, check-ins, guides, prompts and people",
  write: "Create and change tasks, checklists, comments, guides and prompts as you",
};

/** Words that read as a scope list: `read write`, in any order. `offline_access` is accepted and ignored. */
export function parseScopes(raw: string | undefined): ConnectorScope[] | null {
  const words = (raw ?? "read write").split(" ").filter((w) => w.length > 0);
  const scopes = new Set<ConnectorScope>();
  for (const word of words) {
    if (word === "offline_access") continue;
    if (!(CONNECTOR_SCOPES as readonly string[]).includes(word)) return null;
    scopes.add(word as ConnectorScope);
  }
  if (scopes.size === 0) return ["read", "write"];
  return CONNECTOR_SCOPES.filter((s) => scopes.has(s));
}

/** The query string Claude sends to the authorize page, as the consent screen passes it on. */
export const authorizeRequestSchema = z.object({
  response_type: z.literal("code"),
  client_id: z.string().min(1).max(2048),
  redirect_uri: z.string().min(1).max(2048),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  code_challenge_method: z.literal("S256"),
  state: z.string().max(2048).optional(),
  scope: z.string().max(200).optional(),
  resource: z.string().max(2048).optional(),
});
export type AuthorizeRequest = z.infer<typeof authorizeRequestSchema>;

export const consentResponseSchema = z.object({
  client: z.object({ name: z.string(), redirectHost: z.string(), loopback: z.boolean() }),
  team: z.string(),
  member: z.string(),
  scopes: z.array(z.enum(CONNECTOR_SCOPES)),
  /** False for a lead, member or guest: the screen says why and offers only Cancel. */
  canApprove: z.boolean(),
});
export type ConsentResponse = z.infer<typeof consentResponseSchema>;

export const consentDecisionSchema = z
  .object({ request: authorizeRequestSchema, approve: z.boolean() })
  .strict();

/** Where the browser goes next: back to the app that asked, with a code or an error. */
export const consentDecisionResponseSchema = z.object({ redirect: z.string() });

export const connectedAppSchema = z.object({
  id: z.string(),
  clientName: z.string(),
  memberId: z.string(),
  memberName: z.string(),
  scopes: z.array(z.enum(CONNECTOR_SCOPES)),
  createdAt: z.number(),
  lastUsedAt: z.number().nullable(),
});
export type ConnectedApp = z.infer<typeof connectedAppSchema>;

export const connectedAppsResponseSchema = z.object({ apps: z.array(connectedAppSchema) });
export type ConnectedAppsResponse = z.infer<typeof connectedAppsResponseSchema>;
