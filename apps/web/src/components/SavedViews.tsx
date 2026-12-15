import {
  type CreateViewRequest,
  okResponseSchema,
  queryKeys,
  type SavedView,
  savedViewSchema,
  type UpdateViewRequest,
  VIEW_NAME_MAX,
  viewsResponseSchema,
} from "@tishu/shared";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { ErrorNote } from "@/components/ErrorNote";
import { CloseIcon } from "@/components/icons";
import { api } from "@/lib/api";
import { useCan } from "@/lib/me";
import { cn } from "@/lib/utils";
import { filtersOf, groupViews, matchesView, type TasksSearch } from "@/lib/views";

// Step 3.10: saved views on Tasks. There is no design file; these follow the guide's no-design rule, built from the
// tokens and the Tasks page's own selects and buttons.

export const viewsQuery = queryOptions({
  queryKey: queryKeys.views,
  staleTime: 60_000,
  queryFn: () => api.get(viewsResponseSchema, "/api/views"),
});

const select =
  "min-h-11 min-w-0 cursor-pointer rounded-md border border-border bg-card px-3 text-sm font-semibold text-foreground md:rounded-lg md:text-base";
const secondary =
  "flex min-h-11 flex-none cursor-pointer items-center justify-center rounded-md border border-border bg-card px-3 text-sm font-semibold whitespace-nowrap text-foreground hover:text-foreground disabled:cursor-default disabled:opacity-60 md:rounded-lg md:text-base";
const primary =
  "flex min-h-11 cursor-pointer items-center justify-center rounded-md bg-button px-4 text-md font-semibold text-button-foreground hover:bg-button-hover hover:text-button-foreground disabled:cursor-default disabled:opacity-60";
const danger =
  "flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-border bg-background px-3 text-base font-semibold text-danger disabled:cursor-default disabled:opacity-60";

function ViewDialog({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (element && !element.open) element.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={label}
      onClose={onClose}
      className="m-auto mb-0 w-full max-w-none rounded-t-lg border border-border bg-background p-5 pb-[calc(20px+env(safe-area-inset-bottom))] text-foreground backdrop:bg-black/40 md:mb-auto md:max-w-[440px] md:rounded-lg"
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold">{label}</h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="flex size-11 flex-none cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
          >
            <CloseIcon size={18} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

/** Name and, for owners, admins and leads, "Share with the team". The same fields save a new view or edit one. */
function ViewForm({
  initial,
  submitLabel,
  pending,
  error,
  onSubmit,
  onCancel,
  extra,
}: {
  initial: { name: string; shared: boolean };
  submitLabel: string;
  pending: boolean;
  error: unknown;
  onSubmit: (value: { name: string; shared: boolean }) => void;
  onCancel: () => void;
  extra?: ReactNode;
}) {
  const mayShare = useCan("share_view");
  const [name, setName] = useState(initial.name);
  const [shared, setShared] = useState(initial.shared);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) onSubmit({ name: name.trim(), shared });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold text-muted-foreground">Name</span>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={VIEW_NAME_MAX}
          required
          autoFocus
          placeholder="My overdue work"
          className="focus-box min-h-11 rounded-md border border-border bg-card px-3 text-base text-foreground outline-none"
        />
      </label>
      {(mayShare || initial.shared) && (
        <label className="flex min-h-11 cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            checked={shared}
            disabled={!mayShare}
            onChange={(event) => setShared(event.target.checked)}
            className="size-[22px] flex-none accent-primary"
          />
          <span className="flex flex-col">
            <span className="text-base font-semibold">Share with the team</span>
            <span className="text-sm text-muted-foreground">
              Everyone sees the view. Each person still sees only the tasks they could already open.
            </span>
          </span>
        </label>
      )}
      {error !== null && <ErrorNote error={error} fallback="Couldn't save the view. Try again." />}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        {extra ?? <span />}
        <div className="flex gap-2.5">
          <button type="button" onClick={onCancel} className={secondary}>
            Cancel
          </button>
          <button type="submit" disabled={pending || !name.trim()} className={primary}>
            {submitLabel}
          </button>
        </div>
      </div>
    </form>
  );
}

type Open = "save" | "edit" | null;

/**
 * The views picker and its buttons. `onApply` puts a view's filters in the address; `onClear` goes back to all tasks.
 */
export function SavedViews({
  search,
  onApply,
  onClear,
  compact = false,
}: {
  search: TasksSearch;
  onApply: (view: SavedView) => void;
  onClear: () => void;
  /** On phones: just the picker and one button. */
  compact?: boolean;
}) {
  const queryClient = useQueryClient();
  const views = useQuery(viewsQuery);
  const [open, setOpen] = useState<Open>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const current = views.data?.views.find((v) => v.id === search.view) ?? null;
  const groups = groupViews(views.data?.views ?? []);
  const changed = current !== null && !matchesView(current, search);
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.views });

  const create = useMutation({
    mutationFn: (body: CreateViewRequest) => api.post(savedViewSchema, "/api/views", body),
    onSuccess: (view) => {
      setOpen(null);
      onApply(view);
    },
    onSettled: refresh,
  });
  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateViewRequest }) =>
      api.patch(savedViewSchema, `/api/views/${id}`, body),
    onSuccess: () => setOpen(null),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(okResponseSchema, `/api/views/${id}`),
    onSuccess: () => {
      setOpen(null);
      onClear();
    },
    onSettled: refresh,
  });

  const close = () => {
    setOpen(null);
    setConfirmDelete(false);
    create.reset();
    update.reset();
    remove.reset();
  };
  const layout = search.layout ?? "board";

  return (
    <>
      <select
        aria-label="Saved view"
        value={current?.id ?? ""}
        onChange={(event) => {
          const view = views.data?.views.find((v) => v.id === event.target.value);
          if (view) onApply(view);
          else onClear();
        }}
        className={cn(select, compact ? "flex-1" : "max-w-[220px]")}
      >
        <option value="">All tasks</option>
        {groups.mine.length > 0 && (
          <optgroup label="My views">
            {groups.mine.map((v) => (
              <option key={v.id} value={v.id}>
                {v.shared ? `${v.name} (shared)` : v.name}
              </option>
            ))}
          </optgroup>
        )}
        {groups.shared.length > 0 && (
          <optgroup label="Shared with the team">
            {groups.shared.map((v) => (
              <option key={v.id} value={v.id}>
                {`${v.name} · ${v.ownerName}`}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      {current?.canEdit && changed && !compact && (
        <button
          type="button"
          disabled={update.isPending}
          onClick={() =>
            update.mutate({ id: current.id, body: { filters: filtersOf(search), layout } })
          }
          className={secondary}
        >
          Update view
        </button>
      )}
      {current?.canEdit && !changed ? (
        <button type="button" onClick={() => setOpen("edit")} className={secondary}>
          Edit view
        </button>
      ) : (
        <button type="button" onClick={() => setOpen("save")} className={secondary}>
          Save view
        </button>
      )}
      {update.isError && open === null && (
        <ErrorNote error={update.error} fallback="Couldn't update the view. Try again." />
      )}

      {open === "save" && (
        <ViewDialog label="Save view" onClose={close}>
          <p className="text-sm text-muted-foreground">
            Saves the filters and layout you have now. Only you see it unless you share it.
          </p>
          <ViewForm
            initial={{ name: "", shared: false }}
            submitLabel="Save view"
            pending={create.isPending}
            error={create.error}
            onCancel={close}
            onSubmit={(value) => create.mutate({ ...value, filters: filtersOf(search), layout })}
          />
        </ViewDialog>
      )}
      {open === "edit" && current && (
        <ViewDialog label="Edit view" onClose={close}>
          {confirmDelete ? (
            <div className="flex flex-col gap-4">
              <p className="text-base">
                Delete “{current.name}”?{" "}
                {current.shared
                  ? "It goes for everyone on the team. Tasks stay as they are."
                  : "Tasks stay as they are."}
              </p>
              {remove.isError && (
                <ErrorNote error={remove.error} fallback="Couldn't delete the view. Try again." />
              )}
              <div className="flex justify-end gap-2.5">
                <button type="button" onClick={() => setConfirmDelete(false)} className={secondary}>
                  Keep it
                </button>
                <button
                  type="button"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(current.id)}
                  className={danger}
                >
                  Delete view
                </button>
              </div>
            </div>
          ) : (
            <ViewForm
              initial={{ name: current.name, shared: current.shared }}
              submitLabel="Save"
              pending={update.isPending}
              error={update.error}
              onCancel={close}
              onSubmit={(value) => {
                const body: UpdateViewRequest = { name: value.name };
                if (value.shared !== current.shared) body.shared = value.shared;
                update.mutate({ id: current.id, body });
              }}
              extra={
                <button type="button" onClick={() => setConfirmDelete(true)} className={danger}>
                  Delete
                </button>
              }
            />
          )}
        </ViewDialog>
      )}
    </>
  );
}
