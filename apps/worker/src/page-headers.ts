/**
 * Security headers for pages and static files on the app's hostname. They match apps/web/public/_headers (a test
 * checks that). Since step 2.06 every request reaches the Worker first, and Cloudflare doesn't promise to apply
 * _headers to what the Worker returns, so the Worker adds any that are missing.
 */
export const PAGE_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Strict-Transport-Security": "max-age=31536000",
};

export function withPageHeaders(res: Response, local: boolean): Response {
  const missing = Object.entries(PAGE_HEADERS).filter(
    ([name]) => !res.headers.has(name) && !(local && name === "Strict-Transport-Security"),
  );
  if (missing.length === 0) return res;
  const headers = new Headers(res.headers);
  for (const [name, value] of missing) headers.set(name, value);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
