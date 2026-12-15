import { MAX_TASK_SENTENCE, type TaskDraft } from "@tishu/shared";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ErrorNote } from "@/components/ErrorNote";
import { MicIcon } from "@/components/icons";
import { fetchTaskDraft, type SpeechRecognizer, speechRecognizer, transcriptOf } from "@/lib/ai";
import { cn } from "@/lib/utils";

const fieldLabel = "text-sm font-semibold text-muted-foreground";

/**
 * Step 4.02: "Describe it in a sentence". The AI fills the New task form below; nothing is saved until the person
 * presses Assign task. The microphone uses the browser's own speech recognition, so TishU only gets the words.
 */
export function SentenceDraft({
  initialSentence = "",
  autorun = false,
  onDraft,
}: {
  initialSentence?: string;
  /** Fill the form straight away, once, as when "Make it a task" opens this page. */
  autorun?: boolean;
  onDraft: (draft: TaskDraft) => void;
}) {
  const [sentence, setSentence] = useState(initialSentence.slice(0, MAX_TASK_SENTENCE));
  const [listening, setListening] = useState(false);
  const [heardNothing, setHeardNothing] = useState(false);
  const recognizer = useRef<SpeechRecognizer | null>(null);
  const [Recognizer] = useState(() => speechRecognizer());
  const draft = useMutation({ mutationFn: fetchTaskDraft, onSuccess: onDraft });
  const ran = useRef(false);

  useEffect(() => {
    if (!autorun || ran.current || !sentence.trim()) return;
    ran.current = true;
    draft.mutate(sentence.trim());
  }, [autorun, sentence, draft]);

  // Stop listening when the form goes away.
  useEffect(() => () => recognizer.current?.stop(), []);

  const listen = () => {
    if (!Recognizer) return;
    if (listening) {
      recognizer.current?.stop();
      return;
    }
    const heard = new Recognizer();
    heard.lang = typeof navigator === "undefined" ? "en" : navigator.language;
    heard.interimResults = true;
    heard.continuous = false;
    heard.onresult = (event) => {
      setHeardNothing(false);
      setSentence(transcriptOf(event.results).slice(0, MAX_TASK_SENTENCE));
    };
    heard.onerror = (event) => setHeardNothing(event.error !== "aborted");
    heard.onend = () => setListening(false);
    recognizer.current = heard;
    setHeardNothing(false);
    setListening(true);
    heard.start();
  };

  const run = () => {
    recognizer.current?.stop();
    if (sentence.trim()) draft.mutate(sentence.trim());
  };

  return (
    <section
      aria-label="Describe it in a sentence"
      className="flex flex-col gap-2 rounded-md border border-border bg-card p-3"
    >
      <label htmlFor="task-sentence" className={fieldLabel}>
        Describe it in a sentence
      </label>
      <div className="flex items-start gap-2">
        <textarea
          id="task-sentence"
          maxLength={MAX_TASK_SENTENCE}
          rows={2}
          value={sentence}
          placeholder="Riya to finish the pricing page by Friday 5 PM, high priority"
          onChange={(e) => setSentence(e.target.value)}
          className="min-h-[70px] flex-1 resize-y rounded-md border border-border bg-background px-3 py-2.5 text-md text-foreground placeholder:text-muted-foreground"
        />
        {Recognizer && (
          <button
            type="button"
            onClick={listen}
            aria-pressed={listening}
            aria-label={listening ? "Stop listening" : "Speak instead"}
            className={cn(
              "flex size-11 flex-none cursor-pointer items-center justify-center rounded-md border",
              listening
                ? "border-link bg-accent text-link"
                : "border-border bg-background text-foreground",
            )}
          >
            <MicIcon size={20} />
          </button>
        )}
      </div>
      <button
        type="button"
        onClick={run}
        disabled={draft.isPending || !sentence.trim()}
        className="flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-border bg-background px-3 text-base font-semibold text-foreground disabled:cursor-default disabled:opacity-60"
      >
        {draft.isPending ? "Filling in…" : "Fill in the form"}
      </button>
      {listening && (
        <p role="status" className="text-sm text-muted-foreground">
          Listening…
        </p>
      )}
      {heardNothing && (
        <p role="status" className="text-sm text-muted-foreground">
          Nothing came through. Try again or type it.
        </p>
      )}
      {draft.isSuccess && !draft.isPending && (
        <p role="status" className="text-sm text-muted-foreground">
          Filled in below. Check it, then assign. Nothing is saved yet.
        </p>
      )}
      {draft.isError && (
        <ErrorNote error={draft.error} fallback="That didn't work. Fill the form in yourself." />
      )}
      {Recognizer && (
        <p className="text-xs text-muted-foreground">
          The microphone uses your browser&apos;s speech recognition. TishU only gets the words.
        </p>
      )}
    </section>
  );
}
