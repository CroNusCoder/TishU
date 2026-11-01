import { cn } from "@/lib/utils";

/** A grey shape where content is coming. It holds still for people who've asked for less motion. */
export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn("motion-safe:animate-pulse rounded-lg bg-muted", className)}
    />
  );
}

/** Rows of cards, while a list loads. Says so to screen readers once. */
export function ListSkeleton({ rows = 3, className }: { rows?: number; className?: string }) {
  return (
    <div role="status" className={cn("flex flex-col gap-2.5", className)}>
      <span className="sr-only">Loading</span>
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-[86px] w-full" />
      ))}
    </div>
  );
}
