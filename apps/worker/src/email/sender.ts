import type { EmailConfig } from "./config";

/** One finished email, ready for the service. */
export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
}

export type FetchFn = typeof fetch;

/** Anything that can send an email. Resend today; another service only needs another one of these. */
export interface EmailSender {
  /** The service's id for the email, or throws with the HTTP status when it was refused. */
  send(email: OutgoingEmail): Promise<{ id: string | null }>;
}

export class EmailRefused extends Error {
  constructor(readonly status: number) {
    super(`Email service answered ${status}`);
  }
}

const SEND_TIMEOUT_MS = 10_000;

/** Resend's `POST /emails`. The key never leaves this function, and nothing it sends is logged. */
export function resendSender(config: EmailConfig, fetchFn?: FetchFn): EmailSender {
  return {
    async send(email) {
      // The global fetch is looked up on each send, not when the sender is made.
      const res = await (fetchFn ?? fetch)(`${config.apiUrl}/emails`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          from: config.from,
          to: [email.to],
          subject: email.subject,
          text: email.text,
          html: email.html,
          headers: email.headers,
        }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (!res.ok) throw new EmailRefused(res.status);
      const body: unknown = await res.json().catch(() => null);
      const id =
        typeof body === "object" && body !== null && "id" in body && typeof body.id === "string"
          ? body.id
          : null;
      return { id };
    },
  };
}
