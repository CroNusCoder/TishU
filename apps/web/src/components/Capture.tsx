import { type Capture, MAX_CAPTURE_FILES, queryKeys } from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  createContext,
  type FormEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ErrorNote } from "@/components/ErrorNote";
import { CloseIcon, PaperclipIcon } from "@/components/icons";
import {
  captureLine,
  capturesQuery,
  createCapture,
  deleteCapture,
  isCaptureShortcut,
  pastedImages,
  uploadCaptureFile,
} from "@/lib/captures";
import { useAiAvailable } from "@/lib/ai";
import { UploadError } from "@/lib/files";
import { canCreateAnyTask, useCan, useMe } from "@/lib/me";
import { cn } from "@/lib/utils";

const fieldLabel = "text-sm font-semibold text-muted-foreground";
const primary =
  "flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-md bg-button px-4 text-md font-semibold text-button-foreground no-underline hover:bg-button-hover hover:text-button-foreground disabled:cursor-default disabled:opacity-60";
const secondary =
  "flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-border bg-background px-3 text-base font-semibold text-foreground no-underline hover:text-foreground disabled:cursor-default disabled:opacity-60";

export interface CapturePrefill {
  title?: string;
  details?: string | null;
  files?: File[];
}

const sizeLabel = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** The capture box: a title, notes if wanted, and pictures pasted or picked. Enter saves it to Captured. */
export function CaptureForm({
  prefill,
  onDone,
  onCancel,
  onMakeTask,
  note,
}: {
  prefill?: CapturePrefill;
  onDone: (capture: Capture) => void;
  onCancel: () => void;
  /** Step 4.02: offered when AI is on. The words go to the New task form, which the AI fills in; nothing is saved here. */
  onMakeTask?: ((sentence: string) => void) | undefined;
  /** A line above the form, such as what a share left out. */
  note?: string;
}) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(prefill?.title ?? "");
  const [details, setDetails] = useState(prefill?.details ?? "");
  const [showNotes, setShowNotes] = useState(Boolean(prefill?.details));
  const [files, setFiles] = useState<File[]>(prefill?.files?.slice(0, MAX_CAPTURE_FILES) ?? []);
  const [tooMany, setTooMany] = useState(false);
  // Set once the draft exists, so a failed picture doesn't make a second draft when tried again.
  const [saved, setSaved] = useState<Capture | null>(null);

  const add = (more: File[]) => {
    if (more.length === 0) return;
    setFiles((current) => {
      const next = [...current, ...more];
      setTooMany(next.length > MAX_CAPTURE_FILES);
      return next.slice(0, MAX_CAPTURE_FILES);
    });
  };

  const save = useMutation({
    mutationFn: async () => {
      const capture =
        saved ?? (await createCapture({ title, details: details.trim() ? details : null }));
      setSaved(capture);
      // One at a time, in order, so a failure says which picture and the rest can be tried again.
      let remaining = files;
      for (const file of files) {
        await uploadCaptureFile(capture.id, file);
        remaining = remaining.slice(1);
        setFiles(remaining);
      }
      return capture;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.captures }),
    onSuccess: (capture) => onDone(capture),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (title.trim() && !save.isPending) save.mutate();
  };

  return (
    <form
      onSubmit={submit}
      onPaste={(event) => {
        const images = pastedImages(Array.from(event.clipboardData.items));
        if (images.length === 0) return;
        // A pasted screenshot attaches; its file name never lands in the text box.
        event.preventDefault();
        add(images);
      }}
      className="flex flex-col gap-4"
    >
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Capture</span>
        <input
          // The point of the box is to type straight away.
          autoFocus
          required
          maxLength={200}
          value={title}
          disabled={saved !== null}
          placeholder="What needs doing?"
          onChange={(e) => setTitle(e.target.value)}
          className="h-12 rounded-md border border-border bg-card px-3.5 text-[16px] font-medium text-foreground placeholder:text-muted-foreground"
        />
      </label>

      {showNotes ? (
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Notes (optional)</span>
          <textarea
            maxLength={10_000}
            value={details}
            disabled={saved !== null}
            onChange={(e) => setDetails(e.target.value)}
            className="min-h-[70px] resize-y rounded-md border border-border bg-card px-3.5 py-3 text-md text-foreground"
          />
        </label>
      ) : (
        <button
          type="button"
          onClick={() => setShowNotes(true)}
          className="flex min-h-11 cursor-pointer items-center self-start text-base font-semibold text-link"
        >
          + Add notes
        </button>
      )}

      <div className="flex flex-col gap-2">
        {files.length > 0 && (
          <ul aria-label="Pictures to attach" className="flex flex-col gap-1.5">
            {files.map((file, index) => (
              <li
                key={`${file.name}-${index}`}
                className="flex min-h-11 items-center gap-2 rounded-md border border-border bg-card pr-1 pl-3 text-base"
              >
                <PaperclipIcon size={16} />
                <span className="min-w-0 flex-1 truncate">{file.name}</span>
                <span className="text-sm text-muted-foreground">{sizeLabel(file.size)}</span>
                <button
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  disabled={save.isPending}
                  onClick={() => {
                    setFiles((current) => current.filter((_, at) => at !== index));
                    setTooMany(false);
                  }}
                  className="flex size-11 flex-none cursor-pointer items-center justify-center text-muted-foreground"
                >
                  <CloseIcon size={16} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="text-sm text-muted-foreground">
          {tooMany
            ? `A draft holds up to ${MAX_CAPTURE_FILES} pictures. Make it a task to add more.`
            : "Paste a screenshot to attach it."}
        </p>
        {files.length < MAX_CAPTURE_FILES && (
          <label className="flex min-h-11 cursor-pointer items-center gap-1.5 self-start text-base font-semibold text-link">
            + Add a picture
            <input
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              multiple
              className="sr-only"
              onChange={(e) => {
                add(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
          </label>
        )}
      </div>

      {save.isError && (
        <ErrorNote
          error={save.error}
          text={
            saved
              ? `Saved to Captured, but a picture didn't upload. ${
                  save.error instanceof UploadError ? save.error.message : "Try again."
                }`
              : undefined
          }
          fallback="That didn't save. Check your connection and try again."
        />
      )}

      <div className="flex flex-wrap justify-end gap-2">
        {onMakeTask && !saved && files.length === 0 && (
          <button
            type="button"
            disabled={save.isPending || !title.trim()}
            onClick={() =>
              onMakeTask(
                [title, details]
                  .map((part) => part.trim())
                  .filter(Boolean)
                  .join(". ")
                  .slice(0, 500),
              )
            }
            className={cn(secondary, "mr-auto")}
          >
            Make it a task
          </button>
        )}
        <button
          type="button"
          onClick={() => (saved ? onDone(saved) : onCancel())}
          className={secondary}
        >
          {saved ? "Close" : "Cancel"}
        </button>
        <button type="submit" disabled={save.isPending || !title.trim()} className={primary}>
          {save.isPending ? "Saving…" : saved ? "Try again" : "Save to Captured"}
        </button>
      </div>
    </form>
  );
}

const CaptureContext = createContext<{
  open: (prefill?: CapturePrefill) => void;
  allowed: boolean;
}>({
  open: () => undefined,
  allowed: false,
});

export const useCapture = () => useContext(CaptureContext);

/**
 * Quick capture from anywhere in the app (step 3.09): the C key on laptops and "+" in the phone tab bar open the
 * capture box as a dialog over the page you're on.
 */
export function CaptureProvider({ children }: { children: ReactNode }) {
  const allowed = useCan("capture");
  const navigate = useNavigate();
  const [prefill, setPrefill] = useState<CapturePrefill | null>(null);
  // Step 4.02: "Make it a task" when the AI is on and this person can make a task somewhere.
  const canMakeTask = canCreateAnyTask(useMe());
  const aiAvailable = useAiAvailable(prefill !== null && canMakeTask);
  const [savedTitle, setSavedTitle] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  const open = useCallback(
    (next: CapturePrefill = {}) => {
      if (!allowed) return;
      setSavedTitle(null);
      setPrefill(next);
    },
    [allowed],
  );

  useEffect(() => {
    if (!allowed) return;
    const onKey = (event: KeyboardEvent) => {
      if (!isCaptureShortcut(event)) return;
      event.preventDefault();
      open();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [allowed, open]);

  useEffect(() => {
    const element = dialog.current;
    if (prefill && element && !element.open) element.showModal();
  }, [prefill]);

  useEffect(() => {
    if (savedTitle === null) return;
    const timer = window.setTimeout(() => setSavedTitle(null), 4000);
    return () => window.clearTimeout(timer);
  }, [savedTitle]);

  const close = () => {
    dialog.current?.close();
    setPrefill(null);
  };

  const value = useMemo(() => ({ open, allowed }), [open, allowed]);
  return (
    <CaptureContext.Provider value={value}>
      {children}
      {prefill && (
        <dialog
          ref={dialog}
          aria-label="Quick capture"
          onClose={() => setPrefill(null)}
          className="m-auto mb-0 w-full max-w-none rounded-t-lg border border-border bg-background p-5 pb-[calc(20px+env(safe-area-inset-bottom))] text-foreground backdrop:bg-black/40 md:mb-auto md:max-w-[480px] md:rounded-lg"
        >
          <CaptureForm
            prefill={prefill}
            onCancel={close}
            onMakeTask={
              aiAvailable && canMakeTask
                ? (sentence) => {
                    close();
                    void navigate({ to: "/tasks/new", search: { sentence } });
                  }
                : undefined
            }
            onDone={(capture) => {
              close();
              setSavedTitle(capture.title);
            }}
          />
        </dialog>
      )}
      {/* Only there while it has something to say, so it never sits beside a page's own status line. */}
      {savedTitle !== null && (
        <div
          role="status"
          className="pointer-events-none fixed inset-x-0 bottom-[calc(96px+env(safe-area-inset-bottom))] z-20 flex justify-center px-5 md:bottom-6"
        >
          <span className="rounded-md bg-button px-4 py-2.5 text-base font-semibold text-button-foreground shadow-[0_1px_2px_rgba(15,15,15,0.08),0_6px_16px_rgba(15,15,15,0.10)]">
            Saved to Captured
          </span>
        </div>
      )}
    </CaptureContext.Provider>
  );
}

/** Home's list of drafts to sort: each becomes a task, or goes. Only ever your own. */
export function CapturedList() {
  const allowed = useCan("capture");
  const captures = useQuery({ ...capturesQuery, enabled: allowed });
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: deleteCapture,
    onSuccess: () => setConfirming(null),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.captures }),
  });
  const list = captures.data?.captures ?? [];
  if (!allowed || list.length === 0) return null;

  return (
    <section aria-labelledby="captured-heading" className="flex flex-col gap-2.5">
      <h2 id="captured-heading" className="text-sm font-semibold text-muted-foreground">
        Captured · {list.length}
      </h2>
      <p className="-mt-1 text-sm text-muted-foreground">Only you see these until they're tasks.</p>
      {remove.isError && (
        <ErrorNote error={remove.error} fallback="That didn't delete. Try again." />
      )}
      {list.map((capture) => (
        <div
          key={capture.id}
          data-testid="captured"
          className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3.5"
        >
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-md leading-[1.35] font-semibold break-words">
              {capture.title}
            </span>
            {captureLine(capture) && (
              <span className="text-sm text-muted-foreground">{captureLine(capture)}</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/tasks/new"
              search={{ capture: capture.id }}
              aria-label={`Make a task: ${capture.title}`}
              className={cn(secondary, "text-link hover:text-link")}
            >
              Make a task
            </Link>
            {confirming === capture.id ? (
              <>
                <button
                  type="button"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(capture.id)}
                  aria-label={`Delete draft: ${capture.title}`}
                  className={cn(secondary, "text-danger")}
                >
                  Delete draft
                </button>
                <button type="button" onClick={() => setConfirming(null)} className={secondary}>
                  Keep
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setConfirming(capture.id)}
                aria-label={`Delete: ${capture.title}`}
                className={cn(secondary, "border-transparent text-muted-foreground")}
              >
                Delete
              </button>
            )}
          </div>
        </div>
      ))}
    </section>
  );
}
