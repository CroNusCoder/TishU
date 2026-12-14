import { can, shareToCapture } from "@tishu/shared";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import { type CapturePrefill, CaptureForm } from "@/components/Capture";
import { actorOf, meQuery } from "@/lib/me";
import { takeShare } from "@/lib/share";

export const Route = createFileRoute("/_app/capture")({
  beforeLoad: async ({ context }) => {
    const actor = actorOf(await context.queryClient.ensureQueryData(meQuery));
    if (actor && !can(actor, "capture")) throw redirect({ to: "/", replace: true });
  },
  validateSearch: z.object({
    /** The service worker kept a share for this page (step 3.09). */
    shared: z.literal(1).optional().catch(undefined),
    /** A share reached the server instead, so nothing of it was kept. */
    retry: z.literal(1).optional().catch(undefined),
  }),
  component: CapturePage,
});

const SKIPPED_NOTE =
  "Only pictures can come with a share, up to 5 of 25 MB each, so some were left out.";

/** The capture box as a page: where sharing to TishU lands, with what was shared already filled in. */
function CapturePage() {
  const { shared, retry } = Route.useSearch();
  const navigate = useNavigate();
  const [prefill, setPrefill] = useState<CapturePrefill | null>(shared ? null : {});
  const [note, setNote] = useState<string | undefined>(
    retry ? "That share didn't come through. Share it to TishU again." : undefined,
  );

  useEffect(() => {
    if (!shared) return;
    let live = true;
    void takeShare(typeof caches === "undefined" ? undefined : caches)
      .catch(() => null)
      .then((share) => {
        if (!live) return;
        if (!share) {
          setPrefill({});
          return;
        }
        setPrefill({ ...shareToCapture(share), files: share.files });
        if (share.skipped > 0) setNote(SKIPPED_NOTE);
      });
    return () => {
      live = false;
    };
  }, [shared]);

  const home = () => navigate({ to: "/", replace: true });
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-4 px-5 pt-6 pb-10 md:px-8 md:pt-7">
      <h1 className="text-title font-bold tracking-[-0.02em]">Quick capture</h1>
      <p className="-mt-2 text-base text-muted-foreground">
        Saved to Captured on Home, where only you see it until you make it a task.
      </p>
      {prefill ? (
        <CaptureForm prefill={prefill} note={note} onDone={home} onCancel={home} />
      ) : (
        <p className="text-base text-muted-foreground">Opening what you shared…</p>
      )}
    </div>
  );
}
