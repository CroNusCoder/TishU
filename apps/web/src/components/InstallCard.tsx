import { useInstallOption } from "@/lib/install";

/** Offers to install TishU, in the way this device supports. Shows nothing once it's installed or if it can't be. */
export function InstallCard({ beforeJoining = false }: { beforeJoining?: boolean }) {
  const option = useInstallOption();
  if (!option) return null;

  return (
    <section
      aria-label="Install TishU"
      className="flex max-w-md flex-col gap-3 rounded-lg border border-border bg-card p-3.5"
    >
      <div className="flex items-center gap-3">
        <img src="/logo-mark.png" alt="" className="size-10 flex-none rounded-lg" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-md font-semibold">Install TishU</span>
          <span className="text-sm text-muted-foreground">
            {option.kind === "button"
              ? "Open it like any other app, with notifications."
              : "Add it to your Home Screen for notifications."}
          </span>
        </div>
        {option.kind === "button" && (
          <button
            type="button"
            onClick={option.install}
            className="min-h-11 flex-none cursor-pointer rounded-lg bg-button hover:bg-button-hover px-3.5 text-base font-semibold text-button-foreground"
          >
            Install
          </button>
        )}
      </div>

      {option.kind === "ios-safari" && (
        <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm leading-normal text-secondary-foreground">
          <li>Tap the Share button at the bottom of Safari.</li>
          <li>Choose Add to Home Screen.</li>
          <li>
            Open TishU from your Home Screen
            {beforeJoining ? " and sign in from there." : "."}
          </li>
        </ol>
      )}
      {option.kind === "ios-other" && (
        <p className="text-sm leading-normal text-secondary-foreground">
          Open this page in Safari to add it to your Home Screen.
        </p>
      )}
      {beforeJoining && option.kind !== "button" && (
        <p className="text-sm leading-normal text-muted-foreground">
          Do this first: the Home Screen app keeps its own sign-in, separate from Safari.
        </p>
      )}
    </section>
  );
}
