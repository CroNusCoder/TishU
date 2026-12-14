import { ApiError, queryKeys, signInResponseSchema } from "@tishu/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { AuthLayout } from "@/components/AuthLayout";
import { InstallCard } from "@/components/InstallCard";
import { api } from "@/lib/api";

function signInErrorMessage(error: unknown) {
  if (error instanceof ApiError && error.status === 429) {
    return "Too many tries. Wait a few minutes and try again.";
  }
  if (error instanceof ApiError && error.status === 404) {
    return "Sign-in isn't switched on here yet.";
  }
  if (error instanceof ApiError && (error.status === 401 || error.status === 400)) {
    return "That address isn't on a team. Ask your admin to add the email you use with Google.";
  }
  return "Couldn't reach TishU. Check your connection and try again.";
}

/**
 * Step 1.05 keeps one way in for local development: an email on the invite list, accepted only when the Worker runs
 * with ENVIRONMENT=local. Step 1.06 replaces this screen with Sign in with Google.
 */
function SignInScreen() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");

  const signIn = useMutation({
    mutationFn: () => api.post(signInResponseSchema, "/api/auth/dev", { email }),
    onSuccess: async () => {
      // A sign-in's answer has less than /api/me's, so fetch the full record.
      queryClient.removeQueries({ queryKey: queryKeys.me });
      await navigate({ to: "/", replace: true });
    },
  });

  return (
    <AuthLayout>
      <div className="flex flex-col gap-[22px]">
        <InstallCard beforeJoining />
        <form
          className="flex flex-col gap-[22px]"
          onSubmit={(e) => {
            e.preventDefault();
            signIn.mutate();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <h1 className="text-[30px] font-bold tracking-[-0.02em]">Sign in</h1>
            <div className="text-md leading-normal text-muted-foreground">
              Use the email your admin added you with. This device stays signed in.
            </div>
          </div>
          <label className="flex flex-col gap-2">
            <span className="text-base font-semibold">Email</span>
            <input
              required
              type="email"
              autoComplete="email"
              maxLength={254}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="min-h-[54px] w-full rounded-md border border-border bg-card px-4 text-[17px] text-foreground"
            />
          </label>
          {signIn.isError && (
            <p role="alert" className="text-base font-semibold text-danger">
              {signInErrorMessage(signIn.error)}
            </p>
          )}
          <button
            type="submit"
            disabled={signIn.isPending}
            className="min-h-[54px] cursor-pointer rounded-lg bg-button hover:bg-button-hover text-[16px] font-semibold text-button-foreground disabled:opacity-50"
          >
            Sign in
          </button>
          <div className="text-center text-sm leading-normal text-muted-foreground">
            Already signed in on another device? Open Team there and choose Add a device.
          </div>
        </form>
      </div>
    </AuthLayout>
  );
}

export const Route = createFileRoute("/signin")({ component: SignInScreen });
