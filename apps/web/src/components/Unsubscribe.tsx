import {
  DIGEST_LABELS,
  type UnsubscribeInfoResponse,
  unsubscribeInfoResponseSchema,
  unsubscribeResponseSchema,
} from "@tishu/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { PublicFrame } from "@/components/Certificates";
import { ErrorNote } from "@/components/ErrorNote";
import { ListSkeleton } from "@/components/Skeleton";

const path = (token: string) => `/api/email/unsubscribe/${encodeURIComponent(token)}`;

/** The link's info, or null when the link isn't one we sent. */
async function fetchInfo(token: string): Promise<UnsubscribeInfoResponse | null> {
  const res = await fetch(path(token));
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(String(res.status));
  return unsubscribeInfoResponseSchema.parse(await res.json());
}

/**
 * `/unsubscribe/$token` (step 5.02), signed out: the link at the foot of each digest email. It says which emails stop
 * and waits for a press, so a mail scanner that opens links can't turn them off. Mail apps' one-click button posts to
 * the API straight away instead.
 */
export function UnsubscribePage({ token }: { token: string }) {
  const info = useQuery({
    queryKey: ["public", "unsubscribe", token] as const,
    queryFn: () => fetchInfo(token),
    retry: false,
  });
  const stop = useMutation({
    mutationFn: async () => {
      const res = await fetch(path(token), { method: "POST" });
      if (!res.ok) throw new Error(String(res.status));
      return unsubscribeResponseSchema.parse(await res.json());
    },
  });
  const label = info.data ? DIGEST_LABELS[info.data.kind] : "";

  return (
    <PublicFrame>
      <meta name="robots" content="noindex" />
      <h1 className="text-title font-bold tracking-[-0.02em]">Email settings</h1>
      {info.isPending && <ListSkeleton />}
      {info.isError && (
        <ErrorNote
          error={info.error}
          fallback="We couldn't load this just now. Try again in a minute."
          className="text-base"
        />
      )}
      {info.data === null && (
        <p role="alert" data-testid="unsubscribe-result" className="text-base leading-normal">
          We couldn&apos;t find this link. Check that it&apos;s complete, or turn emails off in
          TishU under Settings.
        </p>
      )}
      {info.data && (stop.isSuccess || info.data.off) && (
        <p
          role="status"
          data-testid="unsubscribe-result"
          className="rounded-lg bg-ok-soft px-3.5 py-3 text-base font-semibold text-ok"
        >
          You won&apos;t get {label} by email any more. You can turn it back on in TishU under
          Settings.
        </p>
      )}
      {info.data && !info.data.off && !stop.isSuccess && (
        <div className="flex flex-col gap-4">
          <p className="text-base leading-normal">
            Stop getting {label} by email? Notifications in the app stay as they are.
          </p>
          <button
            type="button"
            disabled={stop.isPending}
            onClick={() => stop.mutate()}
            className="min-h-11 cursor-pointer rounded-lg bg-button px-4 text-base font-semibold text-button-foreground hover:bg-button-hover disabled:opacity-60"
          >
            {stop.isPending ? "Turning off…" : "Stop these emails"}
          </button>
          {stop.isError && (
            <ErrorNote
              error={stop.error}
              fallback="That didn't work. Try again in a minute."
              className="text-base"
            />
          )}
        </div>
      )}
    </PublicFrame>
  );
}
