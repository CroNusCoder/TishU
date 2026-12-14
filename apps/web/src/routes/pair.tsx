import { ApiError, signInResponseSchema, queryKeys } from "@tishu/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useLocation, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { AuthLayout } from "@/components/AuthLayout";
import { api } from "@/lib/api";

function pairErrorMessage(error: unknown) {
  if (error instanceof ApiError && error.status === 429) {
    return "Too many tries. Wait a few minutes and try again.";
  }
  if (error instanceof ApiError && (error.status === 401 || error.status === 400)) {
    return "That code didn't work. Codes last 5 minutes, so make a new one on your other device.";
  }
  return "Couldn't reach TishU. Check your connection and try again.";
}

function PairScreen() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // The QR code links here with the code after the #, which never reaches a server.
  const fromLink = useLocation({ select: (location) => location.hash });
  const [code, setCode] = useState(/^\d{6}$/.test(fromLink) ? fromLink : "");

  const pair = useMutation({
    mutationFn: () => api.post(signInResponseSchema, "/api/pair", { code }),
    onSuccess: async () => {
      // A pairing's answer has less than /api/me's, so fetch the full record.
      queryClient.removeQueries({ queryKey: queryKeys.me });
      await navigate({ to: "/", replace: true });
    },
  });

  return (
    <AuthLayout>
      <form
        className="flex flex-col gap-[22px]"
        onSubmit={(e) => {
          e.preventDefault();
          pair.mutate();
        }}
      >
        <div className="flex flex-col gap-1.5">
          <h1 className="text-[30px] font-bold tracking-[-0.02em]">Add this device</h1>
          <div className="text-md leading-normal text-muted-foreground">
            On a device that’s already signed in, open Team and choose Add a device. Enter the
            6-digit code it shows.
          </div>
        </div>
        <label className="flex flex-col gap-2">
          <span className="text-base font-semibold">Pairing code</span>
          <input
            required
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            className="min-h-[58px] w-full rounded-md border-2 border-primary bg-card px-4 text-center font-mono text-[28px] font-bold tracking-[0.2em] text-foreground"
          />
        </label>
        {pair.isError && (
          <p role="alert" className="text-base font-semibold text-danger">
            {pairErrorMessage(pair.error)}
          </p>
        )}
        <button
          type="submit"
          disabled={pair.isPending}
          className="min-h-[54px] cursor-pointer rounded-lg bg-button hover:bg-button-hover text-[16px] font-semibold text-button-foreground disabled:opacity-50"
        >
          Add this device
        </button>
      </form>
    </AuthLayout>
  );
}

export const Route = createFileRoute("/pair")({ component: PairScreen });
