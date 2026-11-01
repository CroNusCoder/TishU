import {
  okResponseSchema,
  pushStatusResponseSchema,
  queryKeys,
  type SubscribeRequest,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "@/lib/api";

/** Off in `pnpm dev`, which has no service worker. On an iPhone, only in an app added to the Home Screen. */
const pushSupported = () =>
  import.meta.env.PROD &&
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;

function fromBase64Url(value: string) {
  const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** Asks for permission, so call it only from a tap: tech-plan §7 rules out asking on page load. */
async function subscribe(publicKey: string) {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return false;
  const registration = await navigator.serviceWorker.ready;
  // After the VAPID keys are rotated, subscribing fails for as long as the old subscription exists.
  const old = await registration.pushManager.getSubscription();
  await old?.unsubscribe();
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: fromBase64Url(publicKey),
  });
  const { endpoint, keys } = subscription.toJSON();
  if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error("The browser gave no subscription");
  const body: SubscribeRequest = { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
  await api.post(okResponseSchema, "/api/devices", body);
  return true;
}

async function unsubscribe() {
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  await subscription?.unsubscribe();
  await api.delete(okResponseSchema, "/api/devices");
}

export type PushState = "unavailable" | "blocked" | "off" | "on";

export function usePush(enabled = true) {
  const queryClient = useQueryClient();
  const supported = pushSupported();
  const [permission, setPermission] = useState(() =>
    supported ? Notification.permission : "default",
  );
  const status = useQuery({
    queryKey: queryKeys.push,
    enabled: enabled && supported,
    queryFn: () => api.get(pushStatusResponseSchema, "/api/devices/push"),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.push });

  const allow = useMutation({
    mutationFn: () => subscribe(status.data?.publicKey ?? ""),
    onSettled: () => {
      setPermission(Notification.permission);
      return refresh();
    },
  });
  const turnOff = useMutation({ mutationFn: unsubscribe, onSettled: refresh });

  let state: PushState = "unavailable";
  if (supported && status.data?.publicKey) {
    if (permission === "denied") state = "blocked";
    else if (status.data.subscribed && permission === "granted") state = "on";
    else state = "off";
  }
  return { state, allow, turnOff };
}
