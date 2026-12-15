import {
  type AiRewriteResponse,
  aiRewriteResponseSchema,
  type AiTarget,
  type LanguageCode,
  languageCodeSchema,
  languageLabel,
  languageName,
} from "@tishu/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorNote } from "@/components/ErrorNote";
import { Markdown } from "@/components/Markdown";
import { aiStatusQuery } from "@/lib/ai";
import { api } from "@/lib/api";
import { useMe } from "@/lib/me";

// Step 4.03: "Explain simply" and "Translate" on a task or a guide. No design file: built from the tokens and the
// task screen's buttons; screenshots wait for the owner's approval.

/** null asks for "Explain simply"; a language asks for a translation into it. */
export type RewriteAsk = LanguageCode | null;

const fetchRewrite = (target: AiTarget, language: RewriteAsk) =>
  language === null
    ? api.post(aiRewriteResponseSchema, "/api/ai/explain", { target })
    : api.post(aiRewriteResponseSchema, "/api/ai/translate", { target, language });

/**
 * The state shared by the buttons and the result. `shown` is the rewrite on screen; clearing it brings the original
 * back. Answers are kept per ask while the screen is open, so switching back costs nothing.
 */
export function useRewrite(target: AiTarget) {
  const [shown, setShown] = useState<{ ask: RewriteAsk; result: AiRewriteResponse } | null>(null);
  const [kept, setKept] = useState(() => new Map<string, AiRewriteResponse>());
  const mutation = useMutation({
    mutationFn: (ask: RewriteAsk) => fetchRewrite(target, ask),
    onSuccess: (result, ask) => {
      setKept((before) => new Map(before).set(ask ?? "", result));
      setShown({ ask, result });
    },
  });
  const ask = (language: RewriteAsk) => {
    const known = kept.get(language ?? "");
    if (known) setShown({ ask: language, result: known });
    else mutation.mutate(language);
  };
  return {
    shown,
    ask,
    showOriginal: () => setShown(null),
    pending: mutation.isPending ? (mutation.variables ?? null) : undefined,
    error: mutation.isError ? mutation.error : null,
  };
}

export type Rewrite = ReturnType<typeof useRewrite>;

const button =
  "flex min-h-11 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-3 text-base font-semibold text-foreground hover:bg-muted disabled:cursor-default disabled:opacity-60";

/**
 * The buttons. Hidden until the server says AI is available. A member's reading language, when the team offers it
 * and it isn't English, comes first as "Read in …"; "Translate" lists the team's other languages.
 */
export function RewriteBar({
  rewrite,
  preferFirst = true,
}: {
  rewrite: Rewrite;
  preferFirst?: boolean;
}) {
  const status = useQuery(aiStatusQuery).data;
  const preferred = useMe()?.preferences.preferredLanguage ?? null;
  if (!status?.available) return null;
  const languages = status.languages.flatMap((code) => {
    const parsed = languageCodeSchema.safeParse(code);
    return parsed.success ? [parsed.data] : [];
  });
  const readIn =
    preferFirst && preferred && preferred !== "en" && languages.includes(preferred)
      ? preferred
      : null;
  const busy = rewrite.pending !== undefined;

  return (
    <div className="flex flex-col gap-1.5">
      <div role="group" aria-label="AI help with reading" className="flex flex-wrap gap-2">
        {readIn && (
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() => rewrite.ask(readIn)}
          >
            {rewrite.pending === readIn ? "Translating…" : `Read in ${languageName(readIn)}`}
          </button>
        )}
        <button type="button" className={button} disabled={busy} onClick={() => rewrite.ask(null)}>
          {rewrite.pending === null ? "Explaining…" : "Explain simply"}
        </button>
        {languages.length > 0 && (
          <label className="flex">
            <span className="sr-only">Translate into</span>
            <select
              className={`${button} appearance-none pr-3`}
              disabled={busy}
              value=""
              onChange={(e) => {
                const parsed = languageCodeSchema.safeParse(e.target.value);
                if (parsed.success) rewrite.ask(parsed.data);
              }}
            >
              <option value="" disabled>
                {busy && rewrite.pending !== null && rewrite.pending !== readIn
                  ? "Translating…"
                  : "Translate…"}
              </option>
              {languages.map((code) => (
                <option key={code} value={code}>
                  {languageLabel(code)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {rewrite.error && (
        <ErrorNote error={rewrite.error} fallback="That didn't work. Try again in a moment." />
      )}
    </div>
  );
}

/** The rewrite in place of the original, marked as AI-written, with the way back. */
export function RewriteResult({ rewrite, className }: { rewrite: Rewrite; className?: string }) {
  const shown = rewrite.shown;
  if (!shown) return null;
  const heading = shown.ask === null ? "Explained simply" : `In ${languageLabel(shown.ask)}`;
  return (
    <section
      aria-label={heading}
      data-testid="ai-rewrite"
      className={`flex flex-col gap-2.5 rounded-lg border border-border bg-background p-3.5 ${className ?? ""}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-muted-foreground">{heading}</h2>
        <button
          type="button"
          onClick={rewrite.showOriginal}
          className="flex min-h-11 cursor-pointer items-center px-2 text-base font-semibold text-link"
        >
          Show original
        </button>
      </div>
      <Markdown source={shown.result.markdown} className="text-base leading-normal" />
      <p className="text-sm text-muted-foreground">
        Written by AI. Code, links and file names are copied from the original. Check anything
        important against it.
        {shown.result.cut && " It was long, so only the first part was used."}
      </p>
    </section>
  );
}
