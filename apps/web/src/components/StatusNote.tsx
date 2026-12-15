import { type StatusNote, statusResponseSchema } from "@tishu/shared";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

// Step 5.08: a note TishU's operators set by hand when something is wrong or planned ("Email is slow today"). It is
// plain text from the operator console, shown as text, never as markup.

export const statusNoteKey = ["status-note"] as const;

/** Checked every 5 minutes; a failed check shows nothing rather than an error, since the note is a courtesy. */
export function useStatusNote() {
  return useQuery({
    queryKey: statusNoteKey,
    queryFn: () => api.get(statusResponseSchema, "/api/status"),
    refetchInterval: 5 * 60 * 1000,
    staleTime: 60 * 1000,
    retry: false,
  });
}

export function StatusNoteView({ note }: { note: StatusNote }) {
  return (
    <div
      role="status"
      className={cn("px-4 py-2", note.level === "warning" ? "bg-warn-soft" : "bg-muted")}
      data-testid="status-note"
    >
      <p className="text-base break-words">{note.message}</p>
    </div>
  );
}

export function StatusNoteBanner() {
  const status = useStatusNote();
  const note = status.data?.note;
  if (!note) return null;
  return <StatusNoteView note={note} />;
}
