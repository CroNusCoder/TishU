import { Link } from "@tanstack/react-router";
import { PlusIcon, PromptFileIcon } from "@/components/icons";
import { cn } from "@/lib/utils";
import { canCreateAnyTask, useMe } from "@/lib/me";

export function Avatar({
  name,
  size = 20,
  className,
}: {
  name: string;
  size?: number;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: size >= 32 ? 13 : size >= 28 ? 12 : 11 }}
      className={cn(
        "inline-flex flex-none items-center justify-center rounded-full bg-accent font-bold text-link",
        className,
      )}
    >
      {name.charAt(0).toUpperCase()}
    </span>
  );
}

/** On a card's main link, so the whole card is the tap target. The card needs `data-card` and `relative`. */
export const stretchedLink = "after:absolute after:inset-0 after:content-['']";

/** Anything else in a stretched card, so it stays tappable on its own. */
export const aboveStretch = "relative z-[1]";

const promptChip =
  "relative z-[1] inline-flex min-h-11 items-center gap-1.5 self-start rounded-xs bg-accent px-2 py-1 text-xs font-medium text-link no-underline";

export function PromptChip({ title, id }: { title: string; id?: string | null | undefined }) {
  if (!id) {
    return (
      <span className={promptChip}>
        <PromptFileIcon size={13} />
        {title}
      </span>
    );
  }
  return (
    <Link to="/prompts/$id" params={{ id }} className={promptChip}>
      <PromptFileIcon size={13} />
      {title}
    </Link>
  );
}

/** Floats above the tabs on a phone. Laptops get a normal button in the page header. */
export function NewTaskFab() {
  // Guests can look but not create, so they get no button.
  if (!canCreateAnyTask(useMe())) return null;
  return (
    <Link
      to="/tasks/new"
      className="fixed right-5 bottom-[calc(92px+env(safe-area-inset-bottom))] z-10 flex h-[52px] items-center gap-2 rounded-md bg-button hover:bg-button-hover px-5 text-md font-semibold text-button-foreground no-underline shadow-[0_1px_2px_rgba(15,15,15,0.08),0_6px_16px_rgba(15,15,15,0.10)] hover:text-button-foreground md:hidden"
    >
      <PlusIcon size={18} />
      New task
    </Link>
  );
}

export function NewTaskButton() {
  if (!canCreateAnyTask(useMe())) return null;
  return (
    <Link
      to="/tasks/new"
      className="hidden min-h-11 items-center gap-1.5 rounded-lg bg-button hover:bg-button-hover px-4 text-base font-semibold text-button-foreground no-underline hover:text-button-foreground md:flex"
    >
      <PlusIcon size={16} />
      New task
    </Link>
  );
}
