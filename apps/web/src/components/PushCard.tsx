import { BellIcon } from "@/components/icons";
import { usePush } from "@/lib/push";
import { cn } from "@/lib/utils";
import { ErrorNote } from "@/components/ErrorNote";

/** "Allow notifications". It only asks when tapped, never on load. Shows nothing where push can't work. */
export function PushCard({ joined = "this device" }: { joined?: string }) {
  const { state, allow, turnOff } = usePush();
  if (state === "unavailable") return null;

  const on = state === "on";
  return (
    <div className="flex flex-col gap-2">
      <div
        data-testid="push-card"
        className="flex items-center gap-3 rounded-lg border border-border bg-card p-3.5"
      >
        <span
          className={cn(
            "flex size-10 flex-none items-center justify-center rounded-lg",
            on ? "bg-ok-soft text-ok" : "bg-accent text-link",
          )}
        >
          <BellIcon size={20} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-md font-semibold">
            {on ? `Push is on for ${joined}` : "Turn on notifications"}
          </span>
          <span className="text-sm text-muted-foreground">
            {state === "blocked"
              ? "They're blocked. Allow them for this site in your browser's settings."
              : "Know when you’re assigned and before deadlines"}
          </span>
        </div>
        {state === "off" && (
          <button
            type="button"
            disabled={allow.isPending}
            onClick={() => allow.mutate()}
            className="min-h-11 flex-none cursor-pointer rounded-lg bg-button hover:bg-button-hover px-3 text-base font-semibold text-button-foreground disabled:opacity-50"
          >
            Allow
          </button>
        )}
        {on && (
          <button
            type="button"
            disabled={turnOff.isPending}
            onClick={() => turnOff.mutate()}
            className="min-h-11 flex-none cursor-pointer rounded-lg border border-border bg-card px-3 text-sm font-semibold text-foreground disabled:opacity-50"
          >
            Turn off
          </button>
        )}
      </div>
      {(allow.isError || turnOff.isError) && (
        <ErrorNote
          error={allow.error ?? turnOff.error}
          fallback="That didn't work. Check your connection and try again."
        />
      )}
    </div>
  );
}

/** The green line from Notifications.dc.html. */
export function PushOnLine() {
  const { state } = usePush();
  if (state !== "on") return null;
  return (
    <div className="flex items-center gap-2 text-sm font-semibold text-ok">
      <span className="size-2 rounded-full bg-ok" />
      Push is on for this device
    </div>
  );
}
