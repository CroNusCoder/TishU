import { z } from "zod";

/**
 * The services browsers use for push. The Worker fetches whatever endpoint a browser registers, so anything else is refused:
 * otherwise anyone signed in could make it send requests to any address.
 */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.push\.services\.mozilla\.com$/,
  /^[a-z0-9.-]+\.push\.apple\.com$/,
  /^[a-z0-9.-]+\.notify\.windows\.com$/,
];

// Written as a pattern because this package has no DOM types, so no `URL`. A port or a username can't match it.
const HTTPS_HOST = /^https:\/\/([a-z0-9.-]+)(?:[/?#]|$)/;

export function isPushEndpoint(endpoint: string) {
  const host = HTTPS_HOST.exec(endpoint)?.[1];
  return host !== undefined && PUSH_HOSTS.some((pattern) => pattern.test(host));
}

const base64Url = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/);

export const subscribeRequestSchema = z.object({
  endpoint: z.string().max(2048).refine(isPushEndpoint),
  keys: z.object({
    // A P-256 public key is 65 bytes, and the auth secret is 16.
    p256dh: base64Url(87, 88),
    auth: base64Url(22, 24),
  }),
  appVersion: z.string().trim().max(40).nullable().optional(),
});
export type SubscribeRequest = z.input<typeof subscribeRequestSchema>;

export const pushStatusResponseSchema = z.object({
  /** `null` when this environment has no VAPID key yet, so push can't work. */
  publicKey: z.string().nullable(),
  subscribed: z.boolean(),
});
export type PushStatusResponse = z.infer<typeof pushStatusResponseSchema>;
