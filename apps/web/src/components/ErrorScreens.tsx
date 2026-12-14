import { type ErrorComponentProps, Link } from "@tanstack/react-router";
import { errorReference } from "@/lib/errors";

const page =
  "flex min-h-dvh flex-col items-center justify-center gap-4 bg-background px-6 text-center";
const homeLink =
  "flex min-h-11 items-center rounded-md bg-button hover:bg-button-hover px-5 text-md font-semibold text-button-foreground no-underline hover:text-button-foreground";

export function NotFound() {
  return (
    <main className={page}>
      <img src="/logo-mark.png" alt="" className="size-14 rounded-xl" />
      <h1 className="text-title font-bold tracking-[-0.02em]">We can’t find that page</h1>
      <p className="max-w-sm text-md leading-normal text-muted-foreground">
        The link may be old, or it may be something you don’t have access to.
      </p>
      <Link to="/" className={homeLink}>
        Go to Home
      </Link>
    </main>
  );
}

/**
 * For anything unexpected while loading a screen. Says nothing technical, as there's nothing to do with it but try
 * again, except the request id to quote when the server gave one (step 2.13).
 */
export function ErrorScreen({ error }: Partial<ErrorComponentProps>) {
  const reference = errorReference(error);
  return (
    <main className={page}>
      <img src="/logo-mark.png" alt="" className="size-14 rounded-xl" />
      <h1 className="text-title font-bold tracking-[-0.02em]">Something went wrong</h1>
      <p role="alert" className="max-w-sm text-md leading-normal text-muted-foreground">
        That didn’t load. Check your connection, then try again.
      </p>
      {reference && <p className="text-sm text-muted-foreground">Reference {reference}</p>}
      <button
        type="button"
        onClick={() => location.reload()}
        className={`${homeLink} cursor-pointer`}
      >
        Try again
      </button>
    </main>
  );
}
