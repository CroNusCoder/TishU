import { cn } from "@/lib/utils";

/** Marks what someone did through the Claude connector (step 3.01), next to their name. */
export function ViaClaude({ via, className }: { via: "claude" | null; className?: string }) {
  if (via !== "claude") return null;
  return (
    <span data-testid="via-claude" className={cn("text-muted-foreground", className)}>
      via Claude
    </span>
  );
}
