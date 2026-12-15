import {
  okResponseSchema,
  queryKeys,
  SIGN_IN_PROVIDER_LABELS,
  SIGN_IN_PROVIDERS,
  type SignInProvider,
  type TeamResponse,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorNote } from "@/components/ErrorNote";
import { ListSkeleton } from "@/components/Skeleton";
import { api } from "@/lib/api";
import { signInMethodsQuery, signInOptionsQuery } from "@/lib/sign-in";

// Step 5.03. No design file covers these two cards; they follow the Team screen's own cards and rows.

const sectionTitle = "text-sm font-semibold text-muted-foreground";
const card = "flex flex-col rounded-lg border border-border bg-card";

/** Your ways into your account. Any but the one this device used, and never the last, can go. */
export function SignInMethodsSection() {
  const queryClient = useQueryClient();
  const methods = useQuery(signInMethodsQuery);
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(okResponseSchema, `/api/me/sign-in-methods/${id}`),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.signInMethods });
      void queryClient.invalidateQueries({ queryKey: queryKeys.devices });
    },
  });
  const list = methods.data?.methods ?? [];

  return (
    <section data-testid="sign-in-methods" className="flex max-w-md flex-col gap-2.5">
      <h2 className={sectionTitle}>Ways to sign in</h2>
      <div className={card}>
        {methods.isPending && <ListSkeleton className="p-3.5" />}
        {list.map((method, index) => (
          <div
            key={method.id}
            data-testid="sign-in-method"
            className={`flex items-center gap-3 px-3.5 py-3 ${index > 0 ? "border-t border-muted" : ""}`}
          >
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="text-md font-semibold">
                {SIGN_IN_PROVIDER_LABELS[method.provider]}
              </div>
              <div className="text-xs break-all text-muted-foreground">
                {method.email}
                {method.current ? " · This device" : ""}
              </div>
            </div>
            {!method.current && list.length > 1 && (
              <button
                type="button"
                disabled={remove.isPending}
                onClick={() => {
                  const sure = window.confirm(
                    `Remove ${SIGN_IN_PROVIDER_LABELS[method.provider]}? Devices that signed in with it are signed out.`,
                  );
                  if (sure) remove.mutate(method.id);
                }}
                aria-label={`Remove ${SIGN_IN_PROVIDER_LABELS[method.provider]}`}
                className="min-h-11 flex-none cursor-pointer rounded-lg border border-border bg-card px-2.5 text-sm font-semibold text-danger disabled:opacity-50"
              >
                Remove
              </button>
            )}
          </div>
        ))}
        <p
          className={`p-3.5 text-sm leading-normal text-muted-foreground ${list.length > 0 ? "border-t border-muted" : ""}`}
        >
          To add a way, sign in with it using the same email address. An address the provider hasn’t
          checked is never added.
        </p>
        {(methods.isError || remove.isError) && (
          <ErrorNote
            className="px-3.5 pb-3.5"
            error={methods.error ?? remove.error}
            fallback="That didn't work. Check your connection and try again."
          />
        )}
      </div>
    </section>
  );
}

/** Owners and admins: which ways in this team accepts. Turning one off signs out the devices that used it. */
export function TeamSignInSettings({ current }: { current: TeamResponse["signInMethods"] }) {
  const queryClient = useQueryClient();
  const options = useQuery(signInOptionsQuery);
  const [picked, setPicked] = useState<SignInProvider[]>(current);
  const save = useMutation({
    mutationFn: (methods: SignInProvider[]) =>
      api.patch(okResponseSchema, "/api/team/sign-in", { methods }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.team });
      void queryClient.invalidateQueries({ queryKey: queryKeys.devices });
    },
  });
  const toggle = (provider: SignInProvider, on: boolean) =>
    setPicked((list) => SIGN_IN_PROVIDERS.filter((p) => (p === provider ? on : list.includes(p))));
  const changed =
    picked.length !== current.length || picked.some((provider) => !current.includes(provider));
  const turnedOff = current.filter((provider) => !picked.includes(provider));

  return (
    <section data-testid="team-sign-in" className="flex max-w-md flex-col gap-2.5">
      <h2 className={sectionTitle}>How people sign in</h2>
      <div className={card}>
        {SIGN_IN_PROVIDERS.map((provider, index) => {
          const setUp = options.data ? options.data[provider] : true;
          return (
            <label
              key={provider}
              className={`flex min-h-[50px] items-center justify-between gap-3 px-3.5 text-md ${index > 0 ? "border-t border-muted" : ""}`}
            >
              <span className="flex flex-col">
                {SIGN_IN_PROVIDER_LABELS[provider]}
                {!setUp && (
                  <span className="text-xs text-muted-foreground">Not set up on this server</span>
                )}
              </span>
              <input
                type="checkbox"
                checked={picked.includes(provider)}
                onChange={(event) => toggle(provider, event.target.checked)}
                className="size-[22px] accent-primary"
              />
            </label>
          );
        })}
        <div className="flex flex-col gap-2.5 border-t border-muted p-3.5">
          {picked.length === 0 && (
            <p className="text-sm text-danger">Keep at least one way to sign in.</p>
          )}
          {turnedOff.length > 0 && picked.length > 0 && (
            <p className="text-sm leading-normal">
              Anyone signed in with{" "}
              {turnedOff.map((provider) => SIGN_IN_PROVIDER_LABELS[provider]).join(" or ")} is
              signed out of this team.
            </p>
          )}
          <button
            type="button"
            disabled={!changed || picked.length === 0 || save.isPending}
            onClick={() => save.mutate(picked)}
            className="min-h-11 cursor-pointer rounded-md bg-button text-md font-semibold text-button-foreground hover:bg-button-hover disabled:cursor-default disabled:opacity-50"
          >
            Save
          </button>
          {save.isError && (
            <ErrorNote error={save.error} fallback="Couldn't save that. Try again." />
          )}
          {save.isSuccess && !changed && <p className="text-sm text-ok">Saved.</p>}
        </div>
      </div>
    </section>
  );
}
