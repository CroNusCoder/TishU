import {
  idResponseSchema,
  type PromptDetail,
  promptVariables,
  promptVersionResponseSchema,
} from "@tishu/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { invalidatePrompts } from "@/components/PromptDetail";
import { api } from "@/lib/api";
import { ErrorNote } from "@/components/ErrorNote";

const fieldLabel = "text-sm font-semibold text-muted-foreground";
const textInput = "h-12 rounded-md border border-border bg-card px-3.5 text-md text-foreground";

/** New prompt, and Edit prompt when given one. No design for this: it follows NewTask.dc.html's form. */
export function PromptForm({ prompt }: { prompt?: PromptDetail }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(prompt?.title ?? "");
  const [tag, setTag] = useState(prompt?.tag ?? "");
  const [body, setBody] = useState(prompt?.body ?? "");
  const [note, setNote] = useState("");

  const variables = promptVariables(body);
  const save = useMutation({
    mutationFn: async () => {
      const fields = { title, tag: tag.trim() || null, body };
      if (!prompt) return (await api.post(idResponseSchema, "/api/prompts", fields)).id;
      await api.patch(promptVersionResponseSchema, `/api/prompts/${prompt.id}`, {
        ...fields,
        note: note.trim() || null,
      });
      return prompt.id;
    },
    onSuccess: async (id) => {
      await invalidatePrompts(queryClient, id);
      await navigate({ to: "/prompts/$id", params: { id } });
    },
  });

  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (title.trim() && body) save.mutate();
      }}
      className="mx-auto flex h-full w-full max-w-2xl flex-col bg-background"
    >
      <header className="flex items-center justify-between px-3 pt-4 pb-2">
        <Link
          to={prompt ? "/prompts/$id" : "/prompts"}
          {...(prompt ? { params: { id: prompt.id } } : {})}
          className="flex min-h-11 items-center px-2 text-md font-semibold no-underline"
        >
          Cancel
        </Link>
        <h1 className="text-[17px] font-bold">{prompt ? "Edit prompt" : "New prompt"}</h1>
        <span className="w-[66px]" />
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto px-5 pt-1 pb-5">
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Title</span>
          <input
            required
            maxLength={200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className={textInput}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Tag (optional)</span>
          <input
            maxLength={40}
            value={tag}
            onChange={(e) => setTag(e.target.value)}
            className={textInput}
          />
        </label>
        <div className="flex flex-col gap-1.5">
          <label className="flex flex-col gap-1.5">
            <span className={fieldLabel}>Prompt</span>
            <textarea
              required
              maxLength={50_000}
              value={body}
              aria-describedby="prompt-blanks"
              onChange={(e) => setBody(e.target.value)}
              className="min-h-[220px] rounded-md border border-border bg-card px-3.5 py-3 font-mono text-sm leading-[1.6] text-foreground"
            />
          </label>
          <span id="prompt-blanks" className="text-sm text-muted-foreground">
            {variables.length > 0
              ? `Blanks to fill in: ${variables.join(", ")}`
              : "Put blanks to fill in between {curly braces}."}
          </span>
        </div>
        {prompt && (
          <label className="flex flex-col gap-1.5">
            <span className={fieldLabel}>What changed? (optional)</span>
            <input
              maxLength={200}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className={textInput}
            />
          </label>
        )}
        {save.isError && (
          <ErrorNote
            error={save.error}
            fallback="That didn't save. Check your connection and try again."
          />
        )}
      </div>
      <div className="border-t border-border bg-background px-5 pt-3 pb-[calc(20px+env(safe-area-inset-bottom))]">
        <button
          type="submit"
          disabled={save.isPending || !title.trim() || !body}
          className="h-[52px] w-full cursor-pointer rounded-lg bg-button hover:bg-button-hover text-[16px] font-semibold text-button-foreground disabled:opacity-50"
        >
          {prompt ? "Save changes" : "Add prompt"}
        </button>
      </div>
    </form>
  );
}
