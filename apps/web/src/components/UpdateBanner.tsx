import { applyUpdate, useUpdateAvailable } from "@/lib/update";

/** Shown on every screen once a new version of TishU is ready (step 2.01). */
export function UpdateBanner() {
  const available = useUpdateAvailable();
  if (!available) return null;
  return (
    <div
      role="status"
      className="fixed inset-x-3 top-[calc(env(safe-area-inset-top)+0.75rem)] z-50 mx-auto flex max-w-md items-center gap-3 rounded-lg border border-border bg-card p-2 pl-3.5 shadow-lg"
    >
      <span className="min-w-0 flex-1 text-base font-medium">Update available</span>
      <button
        type="button"
        onClick={() => applyUpdate(navigator.serviceWorker)}
        className="min-h-11 flex-none cursor-pointer rounded-lg bg-button px-3.5 text-base font-semibold text-button-foreground hover:bg-button-hover"
      >
        Reload
      </button>
    </div>
  );
}
