/** Screens that work signed out. A 401 there is not a session that ended, so it sends no one anywhere. */
const SIGNED_OUT_PATHS = ["/signin", "/send", "/trial"];
/** Public pages (profiles, certificate checks) and the connector's own sign-in flow. */
const SIGNED_OUT_PREFIXES = ["/p/", "/verify/", "/oauth/", "/unsubscribe/", "/jobs/"];

/**
 * Where to go when a request says the session has ended, for example after an admin revoked it: sign-in, and back to
 * this screen after. `null` when they are already on a screen that works signed out. Home (`/`) shows the public page
 * to signed-out visitors, so a member whose session ends there is sent to sign-in on purpose rather than left on it.
 */
export function signedOutRedirect(location: { pathname: string; href: string }) {
  const { pathname } = location;
  if (
    SIGNED_OUT_PATHS.includes(pathname) ||
    SIGNED_OUT_PREFIXES.some((p) => pathname.startsWith(p))
  )
    return null;
  return pathname === "/" ? {} : { returnTo: location.href };
}
