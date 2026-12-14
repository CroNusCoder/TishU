import { Link } from "@tanstack/react-router";
import type { ComponentType } from "react";
import {
  ChevronRightIcon,
  GuideIcon,
  type IconProps,
  PromptsIcon,
  TasksIcon,
} from "@/components/icons";
import { Screen } from "@/components/Screen";
import { stretchedLink } from "@/components/TaskBits";
import { cn } from "@/lib/utils";

type Shelf = {
  to: "/guides" | "/prompts" | "/templates";
  title: string;
  about: string;
  icon: ComponentType<IconProps>;
};

// Step 1.03: Library holds what the team writes once and reuses. Guides joined it in step 1.12.
const SHELVES: Shelf[] = [
  {
    to: "/guides",
    title: "Guides",
    about: "How each kind of work is done, written once and shown on the tasks that need it.",
    icon: GuideIcon,
  },
  {
    to: "/prompts",
    title: "Prompts",
    about: "Tested prompts to copy, fill in and improve together.",
    icon: PromptsIcon,
  },
  {
    to: "/templates",
    title: "Templates",
    about: "Sets of tasks to start a project or a weekly routine in one go.",
    icon: TasksIcon,
  },
];

export function Library() {
  return (
    <Screen title="Library">
      <ul className="flex flex-col gap-2.5">
        {SHELVES.map(({ to, title, about, icon: ShelfIcon }) => (
          <li
            key={to}
            data-card
            className="relative flex items-center gap-3 rounded-lg border border-border bg-card p-4"
          >
            <span className="flex size-10 flex-none items-center justify-center rounded-md bg-accent text-link">
              <ShelfIcon size={20} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <Link
                to={to}
                data-stretched
                className={cn(stretchedLink, "text-md font-semibold text-foreground no-underline")}
              >
                {title}
              </Link>
              <span className="text-sm text-muted-foreground">{about}</span>
            </span>
            <span className="text-muted-foreground">
              <ChevronRightIcon size={18} />
            </span>
          </li>
        ))}
      </ul>
    </Screen>
  );
}
