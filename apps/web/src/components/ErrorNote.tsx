import { errorReference, errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";

/** An error in plain words, with the request id to quote when the server gave one (step 2.13). */
export function ErrorNote({
  error,
  fallback,
  text,
  className,
}: {
  error: unknown;
  fallback: string;
  /** This screen's own words for the error, in place of the server's. */
  text?: string;
  className?: string;
}) {
  const reference = errorReference(error);
  return (
    <p role="alert" className={cn("text-sm text-danger", className)}>
      {text ?? errorText(error, fallback)}
      {reference && (
        <span className="ml-1.5 whitespace-nowrap text-xs text-muted-foreground">
          Reference {reference}
        </span>
      )}
    </p>
  );
}
