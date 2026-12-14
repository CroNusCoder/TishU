import {
  fillPrompt,
  okResponseSchema,
  type PromptDetail,
  promptVariables,
  queryKeys,
  splitPrompt,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { BackIcon, CopyIcon } from "@/components/icons";
import { promptQuery } from "@/components/PromptDetail";
import { useCopy } from "@/components/Prompts";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { ErrorNote } from "@/components/ErrorNote";

const labelFor = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

function FillForm({ prompt, version }: { prompt: PromptDetail; version?: number | undefined }) {
  const queryClient = useQueryClient();
  const { copied, copy } = useCopy();
  // A task opens the version it was assigned with. Anywhere else, the current one.
  const body = prompt.versions.find((v) => v.version === version)?.body ?? prompt.body;
  const variables = promptVariables(body);
  const [values, setValues] = useState<Record<string, string>>(prompt.answers ?? {});
  const [remember, setRemember] = useState(true);

  const saveAnswers = useMutation({
    mutationFn: () =>
      remember
        ? api.put(okResponseSchema, `/api/prompts/${prompt.id}/answers`, {
            values: Object.fromEntries(variables.map((name) => [name, values[name] ?? ""])),
          })
        : api.delete(okResponseSchema, `/api/prompts/${prompt.id}/answers`),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.prompt(prompt.id) }),
  });

  const finished = fillPrompt(body, values);

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto px-5 pt-1 pb-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-[24px] font-bold tracking-[-0.01em]">Fill in &amp; copy</h1>
          <div className="text-base text-muted-foreground">
            {variables.length > 0
              ? "Type the blanks once. The full prompt updates below."
              : "This prompt has no blanks to fill in."}
          </div>
        </div>

        {variables.length > 0 && (
          <div className="flex flex-col gap-3">
            {variables.map((name) => (
              <label key={name} className="flex flex-col gap-1.5">
                <span className="text-sm font-semibold text-muted-foreground">
                  {labelFor(name)}{" "}
                  <span className="font-mono font-medium">
                    {"{"}
                    {name}
                    {"}"}
                  </span>
                </span>
                <input
                  value={values[name] ?? ""}
                  maxLength={5000}
                  onChange={(e) => setValues({ ...values, [name]: e.target.value })}
                  className="h-11 rounded-md border border-border bg-background px-3 text-md text-foreground"
                />
              </label>
            ))}
          </div>
        )}

        <div className="flex flex-col gap-2">
          <span className="text-sm font-semibold text-muted-foreground">Ready to paste</span>
          <div
            data-testid="prompt-preview"
            className="rounded-lg border border-border bg-background p-3.5 font-mono text-sm leading-[1.6] break-words whitespace-pre-wrap"
          >
            {splitPrompt(body).map((segment, index) => {
              const value = segment.variable ? values[segment.variable] : undefined;
              if (segment.variable && value) {
                return (
                  <span
                    key={index}
                    data-testid="filled"
                    className="rounded-[3px] bg-ok-soft px-[3px] font-medium text-ok"
                  >
                    {value}
                  </span>
                );
              }
              return (
                <span
                  key={index}
                  className={cn(segment.variable && "rounded-xs bg-warn-soft px-[3px] text-warn")}
                >
                  {segment.text}
                </span>
              );
            })}
          </div>
        </div>

        {variables.length > 0 && (
          <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-base text-secondary-foreground">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
              className="size-[18px] flex-none accent-primary"
            />
            Remember these answers for next time
          </label>
        )}
      </div>

      <div className="border-t border-border px-5 pt-3 pb-[calc(20px+env(safe-area-inset-bottom))]">
        <button
          type="button"
          onClick={() => {
            copy(finished);
            if (variables.length > 0) saveAnswers.mutate();
          }}
          className={cn(
            "flex h-[50px] w-full cursor-pointer items-center justify-center gap-2 rounded-md text-[16px] font-semibold",
            copied
              ? "bg-ok text-button-foreground"
              : "bg-button text-button-foreground hover:bg-button-hover",
          )}
        >
          <CopyIcon size={17} />
          {copied ? "Copied full prompt" : "Copy full prompt"}
        </button>
      </div>
    </>
  );
}

export function PromptFill({ id, version }: { id: string; version?: number | undefined }) {
  const query = useQuery(promptQuery(id));
  const prompt = query.data;

  return (
    <div className="mx-auto flex h-full w-full max-w-2xl flex-col bg-card md:border-x md:border-border">
      <header className="flex items-center px-3 pt-3 pb-1">
        <Link
          to="/prompts/$id"
          params={{ id }}
          className="flex min-h-11 items-center gap-1 px-2 text-md font-semibold no-underline"
        >
          <BackIcon size={20} />
          {prompt?.title ?? "Prompt"}
        </Link>
      </header>
      {query.isError && (
        <ErrorNote
          error={query.error}
          fallback="We couldn't find that prompt. It may have been archived."
          className="px-5 text-base"
        />
      )}
      {/* The form starts from saved answers, so it waits for them. */}
      {prompt && <FillForm prompt={prompt} version={version} />}
    </div>
  );
}
