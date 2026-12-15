import {
  createShareLinkResponseSchema,
  okResponseSchema,
  type ProjectNode,
  projectTreeResponseSchema,
  queryKeys,
  SHARE_LINK_DEFAULT_DAYS,
  SHARE_LINK_MAX_DAYS,
  type ShareLink,
  shareLinksResponseSchema,
  sharePath,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorNote } from "@/components/ErrorNote";
import { api } from "@/lib/api";
import { formatDay } from "@/lib/operator";
import { useTeamTimeZone } from "@/lib/me";

const sectionTitle = "text-sm font-semibold text-muted-foreground";
const card = "flex flex-col rounded-lg border border-border bg-card";
const control =
  "min-h-11 min-w-0 rounded-md border border-border bg-card px-2 text-base text-foreground";
const fieldLabel = "text-sm font-semibold text-muted-foreground";
const quietButton =
  "min-h-11 cursor-pointer rounded-md border border-border bg-background px-3 text-sm font-semibold text-foreground disabled:opacity-50";

type Option = { id: string; name: string; depth: number };

/** The branches you may share: owners and admins see every project, a lead their own branches. */
function shareable(nodes: ProjectNode[], depth = 0): Option[] {
  return nodes.flatMap((node) => [
    ...(node.canManage ? [{ id: node.id, name: node.name, depth }] : []),
    ...shareable(node.children, depth + 1),
  ]);
}

function linkUrl(token: string): string {
  return `${window.location.origin}${sharePath(token)}`;
}

/** Shown once, straight after the link is made: the server keeps only a hash of it. */
function NewLink({ token, onDone }: { token: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const url = linkUrl(token);
  return (
    <div data-testid="share-new-link" className="flex flex-col gap-2 rounded-md bg-ok-soft p-3">
      <div className="text-sm font-semibold">
        Here is the link. Copy it now: TishU can&apos;t show it again.
      </div>
      <input
        readOnly
        aria-label="Share link"
        value={url}
        onFocus={(e) => e.target.select()}
        className={`${control} font-mono text-sm`}
      />
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(url).then(() => setCopied(true));
          }}
          className="min-h-11 cursor-pointer rounded-md bg-button px-4 text-sm font-semibold text-button-foreground hover:bg-button-hover"
        >
          {copied ? "Copied" : "Copy link"}
        </button>
        <button type="button" onClick={onDone} className={quietButton}>
          Done
        </button>
      </div>
    </div>
  );
}

function CreateForm({ options, onMade }: { options: Option[]; onMade: (token: string) => void }) {
  const queryClient = useQueryClient();
  const [projectId, setProjectId] = useState<string>("");
  const [label, setLabel] = useState("");
  const [days, setDays] = useState(SHARE_LINK_DEFAULT_DAYS);
  const [passcode, setPasscode] = useState("");
  const [showNames, setShowNames] = useState(false);
  const chosen = projectId || options[0]?.id || "";

  const create = useMutation({
    mutationFn: () =>
      api.post(createShareLinkResponseSchema, "/api/share-links", {
        projectId: chosen,
        label: label.trim(),
        expiresInDays: days,
        passcode: passcode.trim() === "" ? null : passcode.trim(),
        showNames,
      }),
    onSuccess: (made) => {
      setLabel("");
      setPasscode("");
      onMade(made.token);
      return queryClient.invalidateQueries({ queryKey: queryKeys.shareLinks() });
    },
  });

  return (
    <form
      className="flex flex-col gap-3 p-3.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (chosen) create.mutate();
      }}
    >
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Branch</span>
        <select
          value={chosen}
          onChange={(e) => setProjectId(e.target.value)}
          className={control}
          aria-label="Branch to share"
        >
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {`${"  ".repeat(option.depth)}${option.name}`}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Who it&apos;s for (only you see this)</span>
        <input
          maxLength={80}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="For example: Investor update"
          className={control}
        />
      </label>
      <div className="flex flex-wrap gap-3">
        <label className="flex w-32 flex-col gap-1.5">
          <span className={fieldLabel}>Works for (days)</span>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={SHARE_LINK_MAX_DAYS}
            required
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            className={control}
          />
        </label>
        <label className="flex min-w-[160px] flex-1 flex-col gap-1.5">
          <span className={fieldLabel}>Passcode (optional)</span>
          <input
            type="password"
            autoComplete="new-password"
            minLength={4}
            maxLength={32}
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            className={control}
          />
        </label>
      </div>
      <label className="flex min-h-11 items-center gap-2.5 text-base">
        <input
          type="checkbox"
          checked={showNames}
          onChange={(e) => setShowNames(e.target.checked)}
          className="size-5"
        />
        Show who is in charge and who has each task
      </label>
      <p className="text-sm leading-normal text-muted-foreground">
        People with the link see the branch&apos;s map, health, task titles and progress. Never
        comments, check-ins, guides, files, prompts or emails.
      </p>
      <button
        type="submit"
        disabled={create.isPending || !chosen}
        className="min-h-11 cursor-pointer rounded-md bg-button px-4 text-base font-semibold text-button-foreground hover:bg-button-hover disabled:opacity-50"
      >
        Make a share link
      </button>
      {create.isError && (
        <ErrorNote error={create.error} fallback="Couldn't make the link. Try again." />
      )}
    </form>
  );
}

function LinkRow({ link, timeZone }: { link: ShareLink; timeZone: string | undefined }) {
  const queryClient = useQueryClient();
  const revoke = useMutation({
    mutationFn: () => api.post(okResponseSchema, `/api/share-links/${link.id}/revoke`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.shareLinks() }),
  });
  const viewed =
    link.views === 0
      ? "Not opened yet"
      : `${link.views} ${link.views === 1 ? "view" : "views"}${link.lastViewedAt ? `, last ${formatDay(link.lastViewedAt, timeZone)}` : ""}`;
  return (
    <li
      data-testid="share-link-row"
      className="flex flex-wrap items-center gap-2 border-t border-muted px-3.5 py-3 first:border-t-0"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="text-md font-semibold">
          {link.projectName}
          {link.label && <span className="font-normal text-muted-foreground"> · {link.label}</span>}
        </div>
        <div className="text-xs text-muted-foreground">
          Until {formatDay(link.expiresAt, timeZone)} · {viewed}
          {link.hasPasscode ? " · Passcode" : ""}
          {link.showNames ? " · Shows names" : ""}
          {link.createdByName ? ` · Made by ${link.createdByName}` : ""}
        </div>
      </div>
      {link.canRevoke && (
        <button
          type="button"
          disabled={revoke.isPending}
          onClick={() => {
            if (window.confirm(`Stop the link to ${link.projectName}? It stops working at once.`))
              revoke.mutate();
          }}
          className="min-h-11 cursor-pointer rounded-md border border-border bg-card px-2.5 text-sm font-semibold text-danger disabled:opacity-50"
        >
          Revoke
        </button>
      )}
      {revoke.isError && (
        <ErrorNote error={revoke.error} fallback="Couldn't revoke the link. Try again." />
      )}
    </li>
  );
}

/**
 * Step 5.10: read-only links to one branch, for people outside the team. Owners and admins see every live
 * link; a lead sees and makes links to their own branches. The link itself is shown only when it is made.
 */
export function ShareLinksSection() {
  const timeZone = useTeamTimeZone();
  const [made, setMade] = useState<string | null>(null);
  const links = useQuery({
    queryKey: queryKeys.shareLinks(),
    queryFn: () => api.get(shareLinksResponseSchema, "/api/share-links"),
  });
  const tree = useQuery({
    queryKey: queryKeys.projectTree,
    queryFn: () => api.get(projectTreeResponseSchema, "/api/projects/tree"),
  });
  const options = shareable(tree.data?.roots ?? []);

  return (
    <section data-testid="share-links" className="flex max-w-md flex-col gap-2.5">
      <h2 className={sectionTitle}>Share links</h2>
      <div className={card}>
        {made ? (
          <div className="p-3.5">
            <NewLink token={made} onDone={() => setMade(null)} />
          </div>
        ) : options.length > 0 ? (
          <CreateForm options={options} onMade={setMade} />
        ) : (
          tree.isSuccess && (
            <p className="p-3.5 text-sm text-muted-foreground">
              Add a project first, then you can share it.
            </p>
          )
        )}
      </div>
      {links.isError && (
        <ErrorNote error={links.error} fallback="Couldn't load share links. Reload to try again." />
      )}
      {links.data && (
        <div className={card}>
          {links.data.links.length === 0 ? (
            <p className="p-3.5 text-sm text-muted-foreground">No live share links.</p>
          ) : (
            <ul>
              {links.data.links.map((link) => (
                <LinkRow key={link.id} link={link} timeZone={timeZone} />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
