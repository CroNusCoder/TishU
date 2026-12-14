// Measures the CPU cost of sending pushes: `pnpm --filter @tishu/worker exec tsx scripts/measure-push.ts`. Runs push.ts on
// Node with the network stubbed out, so it counts encryption and signing, and leaves out waiting on anything.
import {
  clearJwtCache,
  type FetchFn,
  PUSH_BATCH,
  pushToSubscriptions,
  toBase64Url,
} from "../src/push";

async function makeKeys() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
  ])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  const publicRaw = new Uint8Array(
    (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
  );
  return {
    VAPID_PUBLIC_KEY: toBase64Url(publicRaw),
    VAPID_PRIVATE_KEY: jwk.d ?? "",
    VAPID_SUBJECT: "https://tishu.test",
  };
}

async function makeSubscription(index: number) {
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/${index}`,
    p256dh: toBase64Url(
      new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer),
    ),
    auth: toBase64Url(crypto.getRandomValues(new Uint8Array(16))),
  };
}

const message = {
  title: "Asha Rao",
  body: 'on "Draft 20 MCQs": can you check this?',
  link: "/tasks/1",
};
const fetchFn: FetchFn = async () => ({ status: 201 });
const keys = await makeKeys();

// Windows only counts CPU time in steps of about 16 ms, so time many runs and divide.
const RUNS = 500;

async function cpuMs(count: number, coldJwt: boolean) {
  const subscriptions = await Promise.all(
    Array.from({ length: count }, (_, i) => makeSubscription(i)),
  );
  const start = process.cpuUsage();
  for (let run = 0; run < RUNS; run += 1) {
    if (coldJwt) clearJwtCache();
    await pushToSubscriptions(subscriptions, message, keys, Date.now(), fetchFn);
  }
  const used = process.cpuUsage(start);
  return (used.user + used.system) / 1000 / RUNS;
}

for (const [label, count, cold] of [
  ["1 push, JWT cached", 1, false],
  ["1 push, new JWT", 1, true],
  [`${PUSH_BATCH} pushes (one batch), JWT cached`, PUSH_BATCH, false],
  [`${PUSH_BATCH} pushes (one batch), new JWT`, PUSH_BATCH, true],
  ["15 pushes, JWT cached", 15, false],
  ["15 pushes, new JWT", 15, true],
] as const) {
  console.log(`${label}: ${(await cpuMs(count, cold)).toFixed(2)} ms`);
}
