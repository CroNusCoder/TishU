/**
 * Step 5.02: the email settings for one environment, read from its variables and the EMAIL_API_KEY secret. Email is
 * off unless every piece is there, and then nothing is sent: invites can still be copied by hand, and summaries still
 * arrive as notifications and pushes.
 */

export interface EmailConfig {
  provider: "resend";
  apiKey: string;
  /** The service's API. Only tests and a local stand-in change it. */
  apiUrl: string;
  /** "TishU <hello@example.com>": a sender the domain's SPF and DKIM records allow. */
  from: string;
  /** Where the app is served, for the links inside emails. No trailing slash. */
  appOrigin: string;
  /** The most emails one team may send in a day, and the most the whole app may. */
  teamDailyLimit: number;
  dailyLimit: number;
}

export interface EmailEnv {
  EMAIL_PROVIDER?: string;
  EMAIL_API_KEY?: string;
  EMAIL_API_URL?: string;
  EMAIL_FROM?: string;
  APP_ORIGIN?: string;
  EMAIL_TEAM_DAILY_LIMIT?: string;
  EMAIL_DAILY_LIMIT?: string;
  /** The webhook's signing secret, "whsec_<base64>". Bounces and complaints are refused without it. */
  EMAIL_WEBHOOK_SECRET?: string;
}

export const RESEND_API = "https://api.resend.com";
/** Resend's free plan sends 100 a day; a paid plan raises EMAIL_DAILY_LIMIT. */
const DEFAULT_DAILY_LIMIT = 100;
const DEFAULT_TEAM_DAILY_LIMIT = 200;

function readLimit(value: string | undefined, fallback: number) {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

/** The https origin with nothing after it, or null. http is allowed only for a local machine. */
export function readOrigin(value: string | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function emailConfig(env: EmailEnv): EmailConfig | null {
  if (env.EMAIL_PROVIDER?.trim() !== "resend") return null;
  const apiKey = env.EMAIL_API_KEY?.trim();
  const from = env.EMAIL_FROM?.trim();
  const appOrigin = readOrigin(env.APP_ORIGIN);
  // A sender with a line break in it could add headers of its own.
  if (!apiKey || !from || /[\r\n]/.test(from) || !appOrigin) return null;
  return {
    provider: "resend",
    apiKey,
    apiUrl: (env.EMAIL_API_URL?.trim() || RESEND_API).replace(/\/$/, ""),
    from,
    appOrigin,
    teamDailyLimit: readLimit(env.EMAIL_TEAM_DAILY_LIMIT, DEFAULT_TEAM_DAILY_LIMIT),
    dailyLimit: readLimit(env.EMAIL_DAILY_LIMIT, DEFAULT_DAILY_LIMIT),
  };
}
