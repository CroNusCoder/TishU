import { useMe } from "@/lib/me";

/**
 * Step 5.07: shown on every screen while TishU's operators have suspended the team. Everything can still be read and
 * downloaded; changes come back when the team is restored.
 */
export function SuspendedBanner() {
  const me = useMe();
  if (!me?.suspended) return null;
  return (
    <div role="status" className="bg-danger-soft px-4 py-2" data-testid="suspended-banner">
      <p className="text-base">
        TishU has paused changes in this team. You can still read everything and download your data.
        Write to TishU support to find out why.
      </p>
    </div>
  );
}
