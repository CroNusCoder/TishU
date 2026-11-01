import { expect, test } from "@playwright/test";

// Real delivery needs a real phone and push service, so these stop the browser at the edge: the permission prompt and the
// push service's subscribe call are stubbed, and everything from there to the database is real.

// This file's types come from the page, so describe the bits of the service worker the test reaches for.
type WorkerScope = {
  shown: unknown[];
  registration: { showNotification: (title: string, options: object) => Promise<void> };
  dispatchEvent: (event: Event) => boolean;
  PushEvent: new (type: string, init?: { data?: string }) => Event;
  ExtendableEvent: new (type: string) => Event;
};

const FAKE_ENDPOINT = "https://fcm.googleapis.com/fcm/send/playwright";
// A valid-looking P-256 key and auth secret.
const P256DH =
  "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const AUTH = "BTBZMqHH6r4Tts7J_aSIgg";

test.use({ baseURL: "http://localhost:8787", viewport: { width: 390, height: 844 } });

test("Allow only asks when tapped, saves the subscription, and can be turned off", async ({
  page,
}) => {
  await page.addInitScript(
    ({ endpoint, p256dh, auth }) => {
      // A browser remembers its answer between pages, so the stub has to as well.
      const state = {
        asked: 0,
        unsubscribed: 0,
        permission: (sessionStorage.getItem("permission") ?? "default") as NotificationPermission,
      };
      (window as unknown as { pushStub: typeof state }).pushStub = state;
      Object.defineProperty(Notification, "permission", { get: () => state.permission });
      Notification.requestPermission = async () => {
        state.asked += 1;
        state.permission = "granted";
        sessionStorage.setItem("permission", "granted");
        return "granted";
      };
      const subscription = {
        endpoint,
        toJSON: () => ({ endpoint, keys: { p256dh, auth } }),
        unsubscribe: async () => {
          state.unsubscribed += 1;
          return true;
        },
      };
      PushManager.prototype.subscribe = async () => subscription as unknown as PushSubscription;
      PushManager.prototype.getSubscription = async () =>
        subscription as unknown as PushSubscription;
    },
    { endpoint: FAKE_ENDPOINT, p256dh: P256DH, auth: AUTH },
  );

  // Nothing asks on load, on any of these.
  for (const path of ["/", "/tasks", "/team"]) {
    await page.goto(path);
    await page.getByRole("heading", { level: 1 }).waitFor();
  }
  const asked = () =>
    page.evaluate(() => (window as unknown as { pushStub: { asked: number } }).pushStub.asked);
  expect(await asked()).toBe(0);

  const card = page.getByTestId("push-card");
  await expect(card).toContainText("Turn on notifications");
  await page.evaluate(() => document.fonts.ready);
  await card.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "tmp/team-390-push-off.png" });

  await card.getByRole("button", { name: "Allow" }).click();
  await expect(card).toContainText("Push is on");
  expect(await asked()).toBe(1);
  // The stub already holds a subscription, like a device still on the old key after a rotation. Subscribing over it would fail.
  const unsubscribed = await page.evaluate(
    () => (window as unknown as { pushStub: { unsubscribed: number } }).pushStub.unsubscribed,
  );
  expect(unsubscribed).toBe(1);

  // It's on the server, for this session.
  const status = await page.evaluate(() => fetch("/api/devices/push").then((r) => r.json()));
  expect(status.subscribed).toBe(true);
  expect(status.publicKey).toMatch(/^[\w-]{87}$/);

  await page.goto("/notifications");
  await expect(page.getByText("Push is on for this device")).toBeVisible();

  await page.goto("/team");
  await card.getByRole("button", { name: "Turn off" }).click();
  await expect(card).toContainText("Turn on notifications");
  const after = await page.evaluate(() => fetch("/api/devices/push").then((r) => r.json()));
  expect(after.subscribed).toBe(false);
});

test("the service worker shows a push with what was sent, and tapping it opens the link", async ({
  page,
  context,
}) => {
  await page.goto("/send");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));

  // Runs the worker's own handlers. Headless Chrome has nowhere to draw a notification, so showNotification is recorded.
  const shown = await worker.evaluate(async () => {
    const scope = self as unknown as WorkerScope;
    scope.shown = [];
    scope.registration.showNotification = async (title, options) => {
      scope.shown.push({ title, ...options });
    };
    const payload = JSON.stringify({
      title: "Asha Rao",
      body: 'assigned you "T"',
      link: "/tasks/abc",
    });
    scope.dispatchEvent(new scope.PushEvent("push", { data: payload }));
    scope.dispatchEvent(new scope.PushEvent("push"));
    return scope.shown;
  });
  expect(shown).toEqual([
    {
      title: "Asha Rao",
      body: 'assigned you "T"',
      icon: "/icons/icon-192.png",
      data: { link: "/tasks/abc" },
    },
    { title: "TishU", body: "", icon: "/icons/icon-192.png", data: { link: "/" } },
  ]);

  const tap = (link: string) =>
    worker.evaluate((target) => {
      const scope = self as unknown as WorkerScope;
      const event = new scope.ExtendableEvent("notificationclick");
      Object.defineProperty(event, "notification", {
        value: { close: () => undefined, data: { link: target } },
      });
      scope.dispatchEvent(event);
    }, link);

  await tap("/prompts");
  await expect(page).toHaveURL(/\/prompts$/);

  // A link that leaves the app goes home instead.
  await tap("https://evil.example/");
  await expect(page).toHaveURL(/localhost:8787\/$/);
});
