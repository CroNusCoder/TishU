import {
  PROJECT_STATUSES,
  type ProjectNode,
  projectOwnerOptionsResponseSchema,
  type ProjectStatus,
  projectResponseSchema,
  projectStatusSchema,
  projectTreeResponseSchema,
  queryKeys,
  type UpdateProjectRequest,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";
import { useCan } from "@/lib/me";
import { ErrorNote } from "@/components/ErrorNote";
import { ShareLinksSection } from "@/components/ShareLinks";

type Person = { id: string; name: string };

const STATUS_LABELS: Record<ProjectStatus, string> = {
  live: "Live",
  building: "Building",
  planned: "Planned",
};
const control =
  "min-h-11 min-w-0 rounded-md border border-border bg-card px-2 text-base text-foreground";
const fieldLabel = "text-sm font-semibold text-muted-foreground";

type Flat = { node: ProjectNode; depth: number };

function flatten(nodes: ProjectNode[], depth = 0): Flat[] {
  return nodes.flatMap((node) => [{ node, depth }, ...flatten(node.children, depth + 1)]);
}

/** Moving a project under itself or anything inside it would cut the branch off. */
function allIds(node: ProjectNode): string[] {
  return [node.id, ...node.children.flatMap(allIds)];
}

const indent = (depth: number) => `${"  ".repeat(depth)}${depth > 0 ? "› " : ""}`;

function StatusSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: ProjectStatus;
  onChange: (status: ProjectStatus) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(projectStatusSchema.parse(e.target.value))}
      className={control}
    >
      {PROJECT_STATUSES.map((status) => (
        <option key={status} value={status}>
          {STATUS_LABELS[status]}
        </option>
      ))}
    </select>
  );
}

function ParentSelect({
  label,
  value,
  options,
  allowTop,
  onChange,
}: {
  label: string;
  value: string | null;
  options: Flat[];
  /** Only owners and admins can put a project at the top level. */
  allowTop: boolean;
  onChange: (parentId: string | null) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value || null)}
      className={control}
    >
      {(allowTop || value === null) && (
        <option value="" disabled={!allowTop}>
          Top level
        </option>
      )}
      {options.map(({ node, depth }) => (
        <option key={node.id} value={node.id}>
          {indent(depth)}
          {node.name}
        </option>
      ))}
    </select>
  );
}

function OwnerSelect({
  label,
  value,
  people,
  onChange,
}: {
  label: string;
  value: string | null;
  people: Person[];
  onChange: (ownerMemberId: string | null) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value || null)}
      className={control}
    >
      <option value="">No one in charge</option>
      {people.map((person) => (
        <option key={person.id} value={person.id}>
          {person.name}
        </option>
      ))}
    </select>
  );
}

function ProjectRow({
  flat,
  all,
  people,
  allowTop,
  onUpdate,
  onArchive,
}: {
  flat: Flat;
  all: Flat[];
  people: Person[];
  allowTop: boolean;
  onUpdate: (id: string, change: UpdateProjectRequest) => void;
  onArchive: (node: ProjectNode) => void;
}) {
  const { node, depth } = flat;
  const [name, setName] = useState(node.name);
  const inside = new Set(allIds(node));
  // A lead can only move a project somewhere else they manage.
  const moveOptions = all.filter((option) => !inside.has(option.node.id) && option.node.canManage);
  const ownerName = people.find((person) => person.id === node.ownerMemberId)?.name;

  if (!node.canManage) {
    return (
      <li
        data-testid="project-row"
        className="flex flex-wrap items-center gap-2 border-t border-muted px-3.5 py-3 text-muted-foreground first:border-t-0"
      >
        <span aria-hidden="true" className="flex-none font-mono">
          {indent(depth)}
        </span>
        <span className="font-semibold text-foreground">{node.name}</span>
        <span className="text-sm">
          {STATUS_LABELS[node.status]}
          {ownerName ? ` · ${ownerName} in charge` : ""}
        </span>
        <span className="ml-auto text-xs">
          {node.open} open · {node.overdue} overdue · {node.done} done
        </span>
      </li>
    );
  }

  return (
    <li
      data-testid="project-row"
      className="flex flex-col gap-2 border-t border-muted px-3.5 py-3 first:border-t-0"
    >
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className="flex-none font-mono text-muted-foreground">
          {indent(depth)}
        </span>
        <input
          aria-label={`Name of ${node.name}`}
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            const trimmed = name.trim();
            if (trimmed && trimmed !== node.name) onUpdate(node.id, { name: trimmed });
            else setName(node.name);
          }}
          className={`${control} flex-1 font-semibold`}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <StatusSelect
          label={`Status of ${node.name}`}
          value={node.status}
          onChange={(status) => onUpdate(node.id, { status })}
        />
        <ParentSelect
          label={`Move ${node.name} under`}
          value={node.parentId}
          options={moveOptions}
          allowTop={allowTop}
          onChange={(parentId) => onUpdate(node.id, { parentId })}
        />
        <OwnerSelect
          label={`Who is in charge of ${node.name}`}
          value={node.ownerMemberId}
          people={people}
          onChange={(ownerMemberId) => onUpdate(node.id, { ownerMemberId })}
        />
        <button
          type="button"
          onClick={() => onArchive(node)}
          className="min-h-11 cursor-pointer rounded-md border border-border bg-card px-2.5 text-sm font-semibold text-danger"
        >
          Archive
        </button>
        <span className="ml-auto text-xs text-muted-foreground">
          {node.open} open · {node.overdue} overdue · {node.done} done
        </span>
      </div>
    </li>
  );
}

export function Projects() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [chosenParent, setParentId] = useState<string | null | undefined>(undefined);
  const [status, setStatus] = useState<ProjectStatus>("planned");
  const [ownerMemberId, setOwner] = useState<string | null>(null);
  const allowTop = useCan("manage_projects", { projectId: null });

  const tree = useQuery({
    queryKey: queryKeys.projectTree,
    queryFn: () => api.get(projectTreeResponseSchema, "/api/projects/tree"),
  });
  const owners = useQuery({
    queryKey: queryKeys.projectOwners,
    queryFn: () => api.get(projectOwnerOptionsResponseSchema, "/api/projects/owners"),
  });
  const people = owners.data?.people ?? [];
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.projectTree }),
      queryClient.invalidateQueries({ queryKey: queryKeys.memberOptions }),
      queryClient.invalidateQueries({ queryKey: queryKeys.me }),
    ]);

  const add = useMutation({
    mutationFn: () =>
      api.post(projectResponseSchema, "/api/projects", { name, parentId, status, ownerMemberId }),
    onSuccess: () => {
      setName("");
      return refresh();
    },
  });
  const update = useMutation({
    mutationFn: ({ id, change }: { id: string; change: UpdateProjectRequest }) =>
      api.patch(projectResponseSchema, `/api/projects/${id}`, change),
    onSettled: refresh,
  });
  const archive = useMutation({
    mutationFn: (id: string) => api.post(projectResponseSchema, `/api/projects/${id}/archive`),
    onSettled: refresh,
  });

  const flat = flatten(tree.data?.roots ?? []);
  const managed = flat.filter((item) => item.node.canManage);
  // A lead's new project goes under one of their own branches; nobody picks "Top level" by accident.
  const parentId =
    chosenParent !== undefined ? chosenParent : allowTop ? null : (managed[0]?.node.id ?? null);
  const failed = add.isError || update.isError || archive.isError;

  return (
    <div className="flex flex-col gap-5 px-5 pt-6 pb-10 md:px-8 md:pt-7">
      <h1 className="text-title font-bold tracking-[-0.02em]">Projects</h1>

      <form
        className="flex max-w-3xl flex-wrap items-end gap-2.5 rounded-lg border border-border bg-card p-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <label className="flex min-w-[200px] flex-1 flex-col gap-1.5">
          <span className={fieldLabel}>New project</span>
          <input
            required
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={control}
          />
        </label>
        <div className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Under</span>
          <ParentSelect
            label="New project under"
            value={parentId}
            options={managed}
            allowTop={allowTop}
            onChange={setParentId}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Status</span>
          <StatusSelect label="New project status" value={status} onChange={setStatus} />
        </div>
        <div className="flex flex-col gap-1.5">
          <span className={fieldLabel}>In charge</span>
          <OwnerSelect
            label="Who is in charge of the new project"
            value={ownerMemberId}
            people={people}
            onChange={setOwner}
          />
        </div>
        <button
          type="submit"
          disabled={add.isPending}
          className="min-h-11 cursor-pointer rounded-md bg-button hover:bg-button-hover px-4 text-base font-semibold text-button-foreground disabled:opacity-50"
        >
          Add project
        </button>
      </form>

      {failed && (
        <p role="alert" className="text-sm text-danger">
          That change didn&apos;t save. Try again.
        </p>
      )}
      {tree.isError && (
        <ErrorNote error={tree.error} fallback="Couldn't load projects. Reload to try again." />
      )}

      <ul className="flex max-w-3xl flex-col rounded-lg border border-border bg-card">
        {flat.map((item) => (
          <ProjectRow
            // Includes the name so a rename from elsewhere resets the input.
            key={`${item.node.id}:${item.node.name}`}
            flat={item}
            all={flat}
            people={people}
            allowTop={allowTop}
            onUpdate={(id, change) => update.mutate({ id, change })}
            onArchive={(node) => {
              const under = node.children.length > 0 ? " and everything under it" : "";
              if (window.confirm(`Archive ${node.name}${under}?`)) archive.mutate(node.id);
            }}
          />
        ))}
      </ul>

      <ShareLinksSection />
    </div>
  );
}
