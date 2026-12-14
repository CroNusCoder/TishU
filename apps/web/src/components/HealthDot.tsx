import { HEALTH_LABELS, type HealthLevel } from "@tishu/shared";
import { HEALTH_DOT } from "@/lib/map";
import { cn } from "@/lib/utils";

/** The health colour of a branch. The dot is never the only sign: screen readers hear its label. */
export function HealthDot({
  level,
  className,
  labelled = true,
}: {
  level: HealthLevel;
  className?: string;
  /** Leave the label out where the words already sit beside the dot. */
  labelled?: boolean;
}) {
  return (
    <span className={cn("inline-flex shrink-0 items-center", className)}>
      <span
        aria-hidden="true"
        data-health={level}
        className={cn(
          "inline-block size-2.5 rounded-full",
          HEALTH_DOT[level],
          level === "grey" && "opacity-50",
        )}
      />
      {labelled && <span className="sr-only">{`, ${HEALTH_LABELS[level]}`}</span>}
    </span>
  );
}
