import { billingConfig, type BillingEnv } from "./config";

/**
 * Step 5.05: the checkout page, on its own hostname (BILLING_PAY_ORIGIN). Paddle sends the owner here with
 * `?_ptxn=<transaction>`, and its script opens the payment form over the page. Paddle calls this the default payment
 * link; its live mode needs the hostname approved.
 *
 * Why a separate hostname: the page has to run Paddle's script, and on its own origin that script can't reach the
 * app's session or call the API as the owner. The page has no cookies and nothing else on it.
 */

const PADDLE_SCRIPT = "https://cdn.paddle.com/paddle/v2/paddle.js";

/** JSON that is safe inside a <script>: nothing in it can close the tag or start a comment. */
const scriptJson = (value: unknown) =>
  JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");

function nonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

const notFound = () =>
  new Response("Not found", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });

export function payPage(request: Request, env: BillingEnv): Response {
  const config = billingConfig(env);
  const url = new URL(request.url);
  if (
    !config ||
    url.pathname !== "/pay" ||
    (request.method !== "GET" && request.method !== "HEAD")
  ) {
    return notFound();
  }
  const scriptNonce = nonce();
  const settings = {
    sandbox: config.mode === "test",
    token: config.clientToken,
    done: `${config.appOrigin}/admin/usage?paid=1`,
    back: `${config.appOrigin}/admin/usage`,
  };
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>TishU checkout</title>
<style nonce="${scriptNonce}">
body{margin:0;font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;padding:24px;box-sizing:border-box;background:#fff;color:#111}
@media (prefers-color-scheme:dark){body{background:#111;color:#eee}a{color:#9cf}}
main{max-width:28rem;text-align:center}
a{display:inline-flex;align-items:center;min-height:44px}
</style>
<script src="${PADDLE_SCRIPT}"></script>
</head>
<body>
<main>
<h1>Opening the secure checkout…</h1>
<p>Your card details go to Paddle, TishU's payment provider. TishU never sees them.</p>
<p><a href="${settings.back}">Back to TishU</a></p>
</main>
<script nonce="${scriptNonce}">
(function () {
  var s = ${scriptJson(settings)};
  if (!window.Paddle) return;
  if (s.sandbox) window.Paddle.Environment.set("sandbox");
  window.Paddle.Initialize({
    token: s.token,
    checkout: { settings: { displayMode: "overlay", successUrl: s.done } },
    eventCallback: function (event) {
      if (event && event.name === "checkout.closed") window.location.assign(s.back);
    }
  });
})();
</script>
</body>
</html>`;
  // Paddle's script, frames and API live on paddle.com subdomains; nothing else may load or be framed.
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${scriptNonce}' https://cdn.paddle.com`,
    `style-src 'nonce-${scriptNonce}' https://*.paddle.com`,
    "img-src https://*.paddle.com data:",
    "font-src https://*.paddle.com",
    "connect-src https://*.paddle.com",
    "frame-src https://*.paddle.com",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
  return new Response(request.method === "HEAD" ? null : html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": csp,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "x-robots-tag": "noindex",
      // Paddle checks which approved site opened the checkout, so the origin goes with its requests.
      "referrer-policy": "strict-origin-when-cross-origin",
      ...(env.ENVIRONMENT === "local" ? {} : { "strict-transport-security": "max-age=31536000" }),
    },
  });
}
