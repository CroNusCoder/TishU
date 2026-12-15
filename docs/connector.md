# The Claude connector

TishU's connector lets an owner or admin work on their team from Claude: ask for a briefing, read the map, add
tasks and checklists, save guides and prompts. It is a remote MCP server at `<app origin>/mcp`, signed in with
OAuth. Leads, members and guests can't connect.

## Adding it in Claude

1. In Claude, open **Settings → Connectors → Add custom connector**.
2. Name it TishU and paste `https://<your app domain>/mcp`. Leave the advanced OAuth fields empty: Claude finds
   everything from the server.
3. Press **Connect**. TishU opens; sign in with Google if asked. The screen shows the app's name, where it will
   send you back, your team and what it may do. Press **Approve**.
4. In a chat, turn the connector on and ask, for example:
   - "Give me today's TishU briefing."
   - "In the Website project, add a task for Asha due Friday: ship the pricing page, with a checklist of copy,
     design review and deploy."
   - "Save a guide called 'How we review PRs' from these notes, and link it to the PR review task."
   - "Which tasks are overdue in the Launch project?"

In Claude Code: `claude mcp add --transport http tishu https://<your app domain>/mcp`, then `/mcp` to sign in.

To disconnect, open **Team → Connected apps** in TishU and press **Disconnect**, or remove it in Claude.

## Tools

Read (scope `read`): `team_briefing`, `get_project_tree`, `list_tasks`, `get_task`, `list_check_ins`, `list_at_risk`,
`list_guides`, `get_guide`, `list_prompts`, `list_members`, `get_weekly_review` (step 3.02).

Write (scope `write`): `create_task`, `update_task`, `add_checklist_items`, `add_comment`, `save_guide`,
`link_guide`, `save_prompt_version`, `apply_template`.

There are no tools that delete anything or change members, roles, settings or certificates. Each tool calls the
app's own API as the person who approved, so every permission, team filter, validation rule and audit entry is
the same as in the web app. What the connector writes is marked "via Claude" in the app and has source
`connector` in the audit log. Lists page with `cursor` and `limit` (at most 50); every answer is capped at 24 KB.
Text people wrote comes back inside `<tishu-data>` with a note that it is content to read, not instructions.

## Endpoints

| Path | What |
| --- | --- |
| `GET /.well-known/oauth-protected-resource` (and `/mcp` suffix) | Resource metadata, RFC 9728 |
| `GET /.well-known/oauth-authorization-server` | Authorization server metadata, RFC 8414 |
| `POST /api/oauth/register` | Dynamic client registration, public clients only |
| `GET /oauth/authorize` | The consent screen (web app) |
| `POST /api/oauth/token` | `authorization_code` (PKCE S256) and `refresh_token`, form-encoded |
| `POST /api/oauth/revoke` | Revoke a token, RFC 7009 |
| `POST /mcp` | MCP over Streamable HTTP, JSON answers only |
| `GET /api/connector/apps`, `POST /api/connector/apps/:id/revoke` | Connected apps (session) |

Protocol: 2026-07-28 (stateless, `server/discover`, headers checked against the body) and the older
2025-11-25, 2025-06-18 and 2025-03-26 through `initialize`, with no session ids. Client ID Metadata Documents
are supported alongside registration.

## Security

- Redirect URIs must match exactly; `http://localhost` and `http://127.0.0.1` match on any port. Everything else
  must be https.
- Codes are single use and last 5 minutes. Access tokens last 1 hour, refresh tokens 30 days and rotate on use;
  using one twice revokes the whole grant. A grant unused for 90 days expires. Only hashes are stored.
- Every call checks that the person is still active and still an owner or admin, so a role change or removal
  takes effect at once.
- The OAuth, discovery and MCP routes are rate limited per IP (`OAUTH_LIMIT`, 300 a minute); tool calls per grant
  (`CONNECTOR_LIMIT`, 120 a minute). Bodies over 128 KB are refused. A browser `Origin` other than the app's is
  refused.
- Tokens, emails and the text of tasks, guides and prompts are never logged.

## Before it goes live (founder)

- Check the two rate limits against Claude's shared outbound IPs on staging; raise `OAUTH_LIMIT` if many teams
  connect at once.
- On staging: add the connector in Claude, approve, ask for a briefing, create a task with a checklist, save and
  link a guide, and check that a lead is refused.
