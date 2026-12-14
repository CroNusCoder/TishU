import { afterEach, describe, expect, it, vi } from "vitest";
import { applyUpdate, resetUpdateState, updateWaiting, watchRegistration } from "./update";

class FakeWorker extends EventTarget {
  state = "installing";
  postMessage = vi.fn();
  become(state: string) {
    this.state = state;
    this.dispatchEvent(new Event("statechange"));
  }
}

class FakeRegistration extends EventTarget {
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  find(worker: FakeWorker) {
    this.installing = worker;
    this.dispatchEvent(new Event("updatefound"));
  }
}

class FakeContainer extends EventTarget {
  constructor(public controller: object | null) {
    super();
  }
}

const asRegistration = (r: FakeRegistration) => r as unknown as ServiceWorkerRegistration;
const asContainer = (c: FakeContainer) => c as unknown as ServiceWorkerContainer;

afterEach(() => resetUpdateState());

describe("update available", () => {
  it("says so when a new version finishes installing under an open page", () => {
    const registration = new FakeRegistration();
    watchRegistration(asRegistration(registration), asContainer(new FakeContainer({})));
    const worker = new FakeWorker();
    registration.find(worker);
    expect(updateWaiting()).toBe(false);
    worker.become("installed");
    expect(updateWaiting()).toBe(true);
  });

  it("says so for a version that was already waiting when the page opened", () => {
    const registration = new FakeRegistration();
    registration.waiting = new FakeWorker();
    watchRegistration(asRegistration(registration), asContainer(new FakeContainer({})));
    expect(updateWaiting()).toBe(true);
  });

  it("stays quiet on the first install, when nothing controlled the page yet", () => {
    const registration = new FakeRegistration();
    watchRegistration(asRegistration(registration), asContainer(new FakeContainer(null)));
    const worker = new FakeWorker();
    registration.find(worker);
    worker.become("installed");
    expect(updateWaiting()).toBe(false);
  });

  it("hands over to the waiting version and reloads only once it has taken over", () => {
    const registration = new FakeRegistration();
    const container = new FakeContainer({});
    registration.waiting = new FakeWorker();
    watchRegistration(asRegistration(registration), asContainer(container));
    const reload = vi.fn();

    applyUpdate(asContainer(container), reload);
    expect(registration.waiting.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
    expect(reload).not.toHaveBeenCalled();

    container.dispatchEvent(new Event("controllerchange"));
    container.dispatchEvent(new Event("controllerchange"));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does nothing when no version is waiting", () => {
    const reload = vi.fn();
    applyUpdate(asContainer(new FakeContainer({})), reload);
    expect(reload).not.toHaveBeenCalled();
  });
});
