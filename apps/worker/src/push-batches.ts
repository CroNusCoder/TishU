import { WorkerEntrypoint } from "cloudflare:workers";
import { getDb } from "./db/client";
import { type PushBatch, sendPushBatch } from "./push";

/**
 * Sends one batch of pushes in an invocation of its own (step 2.02), so a notification to a whole team never puts all
 * the encryption into one request's 10 ms. Reached only through the `PUSH_BATCH` service binding, never from the web.
 */
export class PushBatches extends WorkerEntrypoint<Env> {
  async send(batch: PushBatch) {
    const result = await sendPushBatch(getDb(this.env), this.env, batch, Date.now());
    return result.sent;
  }
}
