import { paletteResponseSchema, queryKeys } from "@tishu/shared";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  createContext,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useCapture } from "@/components/Capture";
import { ErrorNote } from "@/components/ErrorNote";
import { CloseIcon, SearchIcon } from "@/components/icons";
import { api } from "@/lib/api";
import { canCreateAnyTask, useMe } from "@/lib/me";
import {
  moveActive,
  type PaletteAction,
  type PaletteGroup,
  type PaletteItem,
  type PaletteTarget,
  paletteItems,
} from "@/lib/palette";
import {
  isPaletteShortcut,
  modifierLabel,
  plainKey,
  type ShortcutAction,
  shortcutList,
  shortcutReader,
} from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

// Step 3.10: the command palette (Ctrl K or ⌘K, or "Jump to…" in the sidebar) and the keyboard shortcuts, with their
// "?" sheet. There is no design file; these follow the guide's no-design rule, built from the tokens and the capture
// box's dialog.

const WAIT_MS = 150;

const ShortcutsContext = createContext<{
  openPalette: () => void;
  openHelp: () => void;
  mod: string;
}>({
  openPalette: () => undefined,
  openHelp: () => undefined,
  mod: "Ctrl",
});

export const useShortcuts = () => useContext(ShortcutsContext);

const dialogClass =
  "m-auto w-[calc(100%-32px)] max-w-[560px] rounded-lg border border-border bg-background p-0 text-foreground shadow-[0_1px_2px_rgba(15,15,15,0.08),0_12px_32px_rgba(15,15,15,0.16)] backdrop:bg-black/40";

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex min-w-6 items-center justify-center rounded-xs border border-border bg-card px-1.5 py-0.5 font-sans text-xs font-semibold text-secondary-foreground">
      {children}
    </kbd>
  );
}

/** A modal dialog that is in the page only while open, so its fields start empty each time. */
function Modal({
  label,
  onClose,
  className,
  children,
}: {
  label: string;
  onClose: () => void;
  className?: string;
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
      // A click on the backdrop lands on the dialog itself.
      onClick={(event) => {
        if (event.target === event.currentTarget) ref.current?.close();
      }}
      className={cn(dialogClass, className)}
    >
      {children}
    </dialog>
  );
}

/** ⌘ or Ctrl, read once: the app only ever runs in a browser. */
function usePlatformModifier() {
  const [mod] = useState(() => modifierLabel(navigator.userAgent));
  return mod;
}

const GROUP_LABELS: Record<PaletteGroup, string> = {
  Jump: "Task with that key",
  Commands: "Commands",
  Tasks: "Tasks",
  Projects: "Projects",
  People: "People",
  Guides: "Guides",
  Search: "Search",
};

function Palette({
  onRun,
  onClose,
}: {
  onRun: (action: PaletteAction) => void;
  onClose: () => void;
}) {
  const me = useMe();
  const { allowed: capture } = useCapture();
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed.trim()), WAIT_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  const results = useQuery({
    queryKey: queryKeys.palette(query),
    enabled: query !== "",
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    queryFn: () => api.get(paletteResponseSchema, `/api/palette?q=${encodeURIComponent(query)}`),
  });
  // Results for what was typed a moment ago still show, so the list doesn't flicker between key presses.
  const items = paletteItems(typed, typed.trim() === "" ? undefined : results.data, {
    newTask: canCreateAnyTask(me),
    capture,
  });
  const current = items.length === 0 ? -1 : Math.min(active, items.length - 1);
  const activeItem = current >= 0 ? items[current] : undefined;

  useEffect(() => {
    if (!activeItem) return;
    list.current
      ?.querySelector(`[id="palette-${CSS.escape(activeItem.id)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeItem]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (
      event.key === "ArrowDown" ||
      event.key === "ArrowUp" ||
      ((event.key === "Home" || event.key === "End") && event.ctrlKey)
    ) {
      event.preventDefault();
      setActive(moveActive(current, items.length, event.key));
    } else if (event.key === "Enter" && activeItem) {
      event.preventDefault();
      onRun(activeItem.action);
    }
  };

  const groups: { group: PaletteGroup; items: PaletteItem[] }[] = [];
  for (const item of items) {
    const last = groups.at(-1);
    if (last?.group === item.group) last.items.push(item);
    else groups.push({ group: item.group, items: [item] });
  }

  return (
    <Modal label="Command palette" onClose={onClose} className="mt-[12vh] md:mt-[16vh]">
      <div className="flex items-center gap-2.5 border-b border-border px-4">
        <span className="flex flex-none text-muted-foreground">
          <SearchIcon size={18} />
        </span>
        <input
          type="text"
          role="combobox"
          aria-label="Find a task, project, person or guide, or run a command"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-autocomplete="list"
          aria-activedescendant={activeItem ? `palette-${activeItem.id}` : undefined}
          autoComplete="off"
          spellCheck={false}
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          placeholder="Type a task key like KOV-42, or a name"
          className="min-h-14 min-w-0 flex-1 bg-transparent text-md text-foreground outline-none placeholder:text-muted-foreground"
        />
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="flex size-11 flex-none cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
        >
          <CloseIcon size={18} />
        </button>
      </div>
      <div
        ref={list}
        id="palette-list"
        role="listbox"
        aria-label="Results"
        className="flex max-h-[min(60vh,420px)] flex-col gap-2 overflow-y-auto p-2"
      >
        {groups.map(({ group, items: rows }) => (
          <div key={group} role="group" aria-label={GROUP_LABELS[group]} className="flex flex-col">
            <div
              aria-hidden="true"
              className="px-2.5 pt-1 pb-1 text-xs font-semibold text-muted-foreground"
            >
              {GROUP_LABELS[group]}
            </div>
            {rows.map((item) => {
              const selected = item.id === activeItem?.id;
              return (
                <div
                  key={item.id}
                  id={`palette-${item.id}`}
                  role="option"
                  aria-selected={selected}
                  // Keeps the cursor in the box, so the keys still work after a click.
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseMove={() => setActive(items.indexOf(item))}
                  onClick={() => onRun(item.action)}
                  className={cn(
                    "flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2.5 py-2",
                    selected ? "bg-accent text-foreground" : "text-foreground",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate text-base">{item.label}</span>
                  {item.hint && (
                    <span
                      className={cn(
                        "max-w-[45%] flex-none truncate text-xs",
                        // Muted grey is too faint on the highlighted row.
                        selected ? "text-secondary-foreground" : "text-muted-foreground",
                      )}
                    >
                      {item.hint}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-1 border-t border-border px-4 py-2.5">
        {results.isError && typed.trim() !== "" && (
          <ErrorNote error={results.error} fallback="Couldn't search just now. Try again." />
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> to move
          </span>
          <span className="inline-flex items-center gap-1">
            <Kbd>Enter</Kbd> to open
          </span>
          <span className="inline-flex items-center gap-1">
            <Kbd>Esc</Kbd> to close
          </span>
        </div>
      </div>
    </Modal>
  );
}

function HelpSheet({ mod, onClose }: { mod: string; onClose: () => void }) {
  const me = useMe();
  const { allowed: capture } = useCapture();
  const rows = shortcutList(mod, { capture, newTask: canCreateAnyTask(me) });
  return (
    <Modal label="Keyboard shortcuts" onClose={onClose}>
      <div className="flex flex-col gap-4 p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold">Keyboard shortcuts</h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="flex size-11 flex-none cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
          >
            <CloseIcon size={18} />
          </button>
        </div>
        <p className="text-sm text-muted-foreground">
          Single keys don&apos;t do anything while you&apos;re typing in a box.
        </p>
        <dl className="flex flex-col">
          {rows.map((row) => (
            <div
              key={row.label}
              className="flex min-h-10 items-center justify-between gap-4 border-b border-border last:border-b-0"
            >
              <dt className="text-base">{row.label}</dt>
              <dd className="flex flex-none items-center gap-1">
                {row.keys.map((key, index) => (
                  <span key={index} className="inline-flex items-center gap-1">
                    {index > 0 && row.keys.length === 2 && key !== "K" && (
                      <span className="text-xs text-muted-foreground">then</span>
                    )}
                    <Kbd>{key}</Kbd>
                  </span>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </Modal>
  );
}

type Open = "palette" | "help" | null;

/**
 * Keyboard shortcuts across the signed-in app (step 3.10). Lives inside the capture provider, so the palette can open
 * the capture box.
 */
export function ShortcutsProvider({ children }: { children: ReactNode }) {
  const me = useMe();
  const signedIn = me !== null;
  const mayCreate = canCreateAnyTask(me);
  const { open: openCapture } = useCapture();
  const navigate = useNavigate();
  const mod = usePlatformModifier();
  const [open, setOpen] = useState<Open>(null);

  const go = useCallback(
    (target: PaletteTarget) => {
      switch (target.to) {
        case "/tasks/$id":
          return navigate({ to: "/tasks/$id", params: { id: target.id } });
        case "/guides/$id":
          return navigate({ to: "/guides/$id", params: { id: target.id } });
        case "/tasks":
          return navigate({
            to: "/tasks",
            search: { project: target.project, person: target.person },
          });
        case "/search":
          return navigate({ to: "/search", search: { q: target.q || undefined } });
        default:
          return navigate({ to: target.to });
      }
    },
    [navigate],
  );

  const run = useCallback(
    (action: PaletteAction) => {
      setOpen(action.kind === "help" ? "help" : null);
      if (action.kind === "capture") openCapture();
      else if (action.kind === "go") void go(action.target);
    },
    [go, openCapture],
  );

  useEffect(() => {
    if (!signedIn) return;
    const read = shortcutReader();
    const act = (action: ShortcutAction) => {
      switch (action) {
        case "search":
          return go({ to: "/search", q: "" });
        case "newTask":
          return mayCreate ? go({ to: "/tasks/new" }) : undefined;
        case "help":
          setOpen("help");
          return;
        case "goHome":
          return go({ to: "/" });
        case "goTasks":
          return go({ to: "/tasks" });
        case "goMap":
          return go({ to: "/map" });
        case "goLibrary":
          return go({ to: "/library" });
        case "goTeam":
          return go({ to: "/team" });
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (isPaletteShortcut(event)) {
        // Over another box (capture, a confirm) the palette would stack a second dialog, so it waits.
        const other = document.querySelector("dialog[open]:not([aria-label='Command palette'])");
        if (other) return;
        event.preventDefault();
        setOpen((now) => (now === "palette" ? null : "palette"));
        return;
      }
      const key = plainKey(event);
      if (key === null) return;
      const action = read(key, event.timeStamp);
      if (action === null) return;
      if (action === "newTask" && !mayCreate) return;
      event.preventDefault();
      void act(action);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [signedIn, mayCreate, go]);

  const value = useMemo(
    () => ({ openPalette: () => setOpen("palette"), openHelp: () => setOpen("help"), mod }),
    [mod],
  );
  const close = useCallback(() => setOpen(null), []);
  return (
    <ShortcutsContext.Provider value={value}>
      {children}
      {signedIn && open === "palette" && <Palette onRun={run} onClose={close} />}
      {signedIn && open === "help" && <HelpSheet mod={mod} onClose={close} />}
    </ShortcutsContext.Provider>
  );
}
