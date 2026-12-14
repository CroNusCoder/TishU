import { CLIP_MAX_PLAINTEXT_BYTES } from "@tishu/shared";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { cleanCode, type ClipTtl, deleteClip, receiveClip, sendClip } from "@/lib/quicksend";
import { cn } from "@/lib/utils";

type Message = { text: string; tone?: "bad" | "good" };

const TTL_OPTIONS: { value: ClipTtl; label: string }[] = [
  { value: 300, label: "in 5 min" },
  { value: 3600, label: "in 1 hour" },
  { value: 86400, label: "in 24 hours" },
];

const primaryButton =
  "min-h-[52px] cursor-pointer rounded-md bg-button hover:bg-button-hover text-[16px] font-semibold text-button-foreground disabled:cursor-default disabled:opacity-50";
const card = "flex flex-col rounded-lg border border-border bg-card";
const mono = "font-mono";

function Status({ message }: { message: Message | null }) {
  return (
    <p
      role="status"
      className={cn(
        "min-h-5 text-base",
        message?.tone === "bad" && "text-danger",
        message?.tone === "good" && "text-ok",
        !message?.tone && "text-muted-foreground",
      )}
    >
      {message?.text}
    </p>
  );
}

function formatRemaining(ms: number) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

function Countdown({ expiresAt }: { expiresAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const remaining = expiresAt - now;
  return (
    <div className="mt-1 flex items-center gap-1.5 rounded-lg bg-warn-soft px-2.5 py-1 text-sm font-semibold text-warn">
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </svg>
      {remaining > 0 ? `Expires in ${formatRemaining(remaining)}` : "Expired"}
    </div>
  );
}

function SendPanel() {
  const [text, setText] = useState("");
  const [ttl, setTtl] = useState<ClipTtl>(3600);
  const [burn, setBurn] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [sent, setSent] = useState<{ code: string; expiresAt: number } | null>(null);

  async function getCode() {
    if (!text.trim()) return setMessage({ text: "Paste something first.", tone: "bad" });
    if (new TextEncoder().encode(text).length > CLIP_MAX_PLAINTEXT_BYTES) {
      return setMessage({ text: "That's too long (max ~140 KB).", tone: "bad" });
    }
    setBusy(true);
    setMessage({ text: "Encrypting…" });
    try {
      const code = await sendClip(text, ttl, burn);
      setSent({ code, expiresAt: Date.now() + ttl * 1000 });
      setText("");
      setMessage(null);
    } catch {
      setMessage({ text: "Couldn't save. Check your connection and try again.", tone: "bad" });
    } finally {
      setBusy(false);
    }
  }

  async function deleteNow() {
    if (sent) {
      try {
        await deleteClip(sent.code);
      } catch {
        return setMessage({ text: "Couldn't delete. Check your connection.", tone: "bad" });
      }
    }
    setSent(null);
    setMessage({ text: "Deleted.", tone: "good" });
  }

  if (sent) {
    return (
      <div className={cn(card, "items-center gap-2 px-4 pt-[22px] pb-4")}>
        <div
          data-testid="clip-code"
          className={cn(mono, "text-[46px] font-bold tracking-[0.16em]")}
        >
          {sent.code}
        </div>
        <div className="text-base text-muted-foreground">Type this code on the other device</div>
        <div data-testid="clip-link" className={cn(mono, "text-base break-all")}>
          {location.host}/#{sent.code}
        </div>
        <Countdown expiresAt={sent.expiresAt} />
        <div className="mt-2.5 grid w-full grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => void deleteNow()}
            className="min-h-12 cursor-pointer rounded-md border border-border bg-card text-md font-semibold text-foreground"
          >
            Delete now
          </button>
          <button
            type="button"
            onClick={() => {
              setSent(null);
              setMessage(null);
            }}
            className="min-h-12 cursor-pointer rounded-md bg-button hover:bg-button-hover text-md font-semibold text-button-foreground"
          >
            Send another
          </button>
        </div>
        {message && <Status message={message} />}
      </div>
    );
  }

  return (
    <div className={cn(card, "gap-3.5 p-3.5")}>
      <label className="flex flex-col gap-1.5">
        <span className="sr-only">Text to send</span>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Paste text here…"
          autoComplete="off"
          spellCheck={false}
          className={cn(
            mono,
            "min-h-[190px] resize-none rounded-lg border border-border bg-background p-3 text-base leading-normal text-foreground",
          )}
        />
      </label>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 text-base text-muted-foreground">
        <label className="flex items-center gap-1.5">
          Expires
          <select
            value={ttl}
            onChange={(e) => {
              const option = TTL_OPTIONS.find((o) => String(o.value) === e.target.value);
              if (option) setTtl(option.value);
            }}
            className="min-h-11 rounded-md border border-border bg-background px-2 text-base text-foreground"
          >
            {TTL_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-h-11 items-center gap-1.5">
          <input
            type="checkbox"
            checked={burn}
            onChange={(e) => setBurn(e.target.checked)}
            className="size-5 accent-primary"
          />
          Delete once opened
        </label>
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={() => void getCode()}
        className={primaryButton}
      >
        Get code
      </button>
      {message && <Status message={message} />}
    </div>
  );
}

function ReceivePanel({ initialCode }: { initialCode: string }) {
  const navigate = useNavigate();
  const [code, setCode] = useState(initialCode);
  const [busy, setBusy] = useState(Boolean(initialCode));
  const [message, setMessage] = useState<Message | null>(initialCode ? { text: "Opening…" } : null);
  const [received, setReceived] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const autoOpened = useRef(false);

  function open(value: string) {
    if (value.length !== 6) return setMessage({ text: "Codes are 6 characters.", tone: "bad" });
    setBusy(true);
    setMessage({ text: "Opening…" });
    void load(value);
  }

  async function load(value: string) {
    try {
      const clip = await receiveClip(value);
      if (!clip) {
        return setMessage({
          text: "No text for that code. It may have expired or been opened already.",
          tone: "bad",
        });
      }
      setReceived(clip.text);
      setMessage(
        clip.burned ? { text: "Deleted from the server. Copy it now.", tone: "good" } : null,
      );
      void navigate({ to: "/send", hash: "", replace: true });
    } catch {
      setMessage({ text: "Couldn't open that. Check the code and your connection.", tone: "bad" });
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    // A second read of a delete-on-open clip would fail, and StrictMode runs effects twice.
    if (autoOpened.current) return;
    autoOpened.current = true;
    if (initialCode) void load(initialCode);
    else inputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once for the code in the link.
  }, []);

  async function copy() {
    if (received === null) return;
    await navigator.clipboard.writeText(received);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  if (received !== null) {
    return (
      <div className={cn(card, "gap-3 p-4")}>
        <label className="flex flex-col gap-2">
          <span className="sr-only">Received text</span>
          <textarea
            readOnly
            value={received}
            className={cn(
              mono,
              "min-h-[190px] resize-none rounded-lg border border-border bg-background p-3 text-base leading-normal text-foreground",
            )}
          />
        </label>
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => void copy()}
            className="min-h-12 cursor-pointer rounded-md bg-button hover:bg-button-hover text-md font-semibold text-button-foreground"
          >
            {copied ? "Copied" : "Copy"}
          </button>
          <button
            type="button"
            onClick={() => {
              setReceived(null);
              setCode("");
              setMessage({ text: "Cleared." });
            }}
            className="min-h-12 cursor-pointer rounded-md border border-border bg-card text-md font-semibold text-foreground"
          >
            Clear
          </button>
        </div>
        {message && <Status message={message} />}
      </div>
    );
  }

  return (
    <div className={cn(card, "gap-3 p-4")}>
      <label className="flex flex-col gap-2">
        <span className="text-sm font-semibold text-muted-foreground">
          Code from the other device
        </span>
        <input
          ref={inputRef}
          value={code}
          onChange={(e) => setCode(cleanCode(e.target.value))}
          onKeyDown={(e) => {
            if (e.key === "Enter") open(code);
          }}
          placeholder="CODE"
          maxLength={6}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          className={cn(
            mono,
            "h-16 rounded-md border border-border bg-background text-center text-[32px] font-bold tracking-[0.2em] text-foreground",
          )}
        />
      </label>
      <button type="button" disabled={busy} onClick={() => open(code)} className={primaryButton}>
        Open
      </button>
      {message && <Status message={message} />}
    </div>
  );
}

export function QuickSend({ initialCode }: { initialCode: string }) {
  const [tab, setTab] = useState<"send" | "receive">(initialCode ? "receive" : "send");

  return (
    <div className="mx-auto flex w-full max-w-[560px] flex-col gap-3.5 px-5 pt-6 pb-6 md:pt-7">
      <div className="flex flex-col gap-0.5">
        <div className="text-sm font-semibold text-muted-foreground">
          Private · no login · auto-deletes
        </div>
        <h1 className="text-title font-bold tracking-[-0.02em]">Quick Send</h1>
      </div>
      <div
        role="tablist"
        className="grid grid-cols-2 gap-1 rounded-md border border-border bg-card p-1"
      >
        {(["send", "receive"] as const).map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-selected={tab === name}
            onClick={() => setTab(name)}
            className={cn(
              "min-h-11 cursor-pointer rounded-sm text-base font-semibold",
              tab === name ? "bg-accent text-foreground" : "text-muted-foreground",
            )}
          >
            {name === "send" ? "Send" : "Receive"}
          </button>
        ))}
      </div>
      {tab === "send" ? <SendPanel /> : <ReceivePanel initialCode={initialCode} />}
      <div className="flex items-start gap-2.5 rounded-md bg-accent px-3.5 py-3 text-sm leading-normal text-foreground">
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="mt-px flex-none text-link"
        >
          <rect x="5" y="11" width="14" height="10" rx="2" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </svg>
        <span>
          Quick Send stays separate from your team. Text is encrypted on this phone and never shows
          up in Prompts or Tasks.
        </span>
      </div>
    </div>
  );
}
