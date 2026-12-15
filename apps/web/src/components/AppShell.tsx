import { isManager } from "@tishu/shared";
import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useLocation } from "@tanstack/react-router";
import type { ComponentType, ReactNode } from "react";
import { PastDueBanner } from "@/components/Billing";
import { StatusNoteBanner } from "@/components/StatusNote";
import { SuspendedBanner } from "@/components/SuspendedBanner";
import { CaptureProvider, useCapture } from "@/components/Capture";
import { DeletionNotice } from "@/components/DataControls";
import { homeQuery } from "@/components/Home";
import { Kbd, ShortcutsProvider, useShortcuts } from "@/components/Shortcuts";
import { SidebarTeams } from "@/components/TeamSwitcher";
import {
  CalendarIcon,
  DecisionIcon,
  ShippedIcon,
  GoalIcon,
  CheckinIcon,
  HomeIcon,
  type IconProps,
  PlusIcon,
  LibraryIcon,
  MapIcon,
  ProjectsIcon,
  SearchIcon,
  SendIcon,
  ShieldIcon,
  TasksIcon,
  TeamIcon,
} from "@/components/icons";
import { useChangePolling } from "@/lib/changes";
import { useCan, useMe } from "@/lib/me";
import { cn } from "@/lib/utils";

type NavItem = {
  to:
    | "/"
    | "/map"
    | "/tasks"
    | "/checkin"
    | "/library"
    | "/team"
    | "/admin"
    | "/admin/projects"
    | "/admin/hiring"
    | "/send"
    | "/review"
    | "/goals"
    | "/decisions"
    | "/shipped";
  label: string;
  icon: ComponentType<IconProps>;
  /** Pages under this one that keep the item highlighted (Library holds prompts and templates). */
  also?: RegExp;
};

// Step 1.03: the sidebar from 768px up. Admin is added for owners and admins.
const SIDEBAR_ITEMS: NavItem[] = [
  { to: "/", label: "Home", icon: HomeIcon },
  { to: "/map", label: "Map", icon: MapIcon },
  { to: "/tasks", label: "Tasks", icon: TasksIcon },
  { to: "/checkin", label: "Check-ins", icon: CheckinIcon },
  { to: "/library", label: "Library", icon: LibraryIcon, also: /^\/(prompts|templates)(\/|$)/ },
  { to: "/team", label: "Team", icon: TeamIcon },
];

// Under 768px: four bottom tabs.
const TAB_ITEMS: NavItem[] = [
  { to: "/", label: "Home", icon: HomeIcon },
  { to: "/tasks", label: "Tasks", icon: TasksIcon },
  { to: "/library", label: "Library", icon: LibraryIcon, also: /^\/(prompts|templates)(\/|$)/ },
  { to: "/team", label: "Team", icon: TeamIcon },
];

const ADMIN_ITEMS: NavItem[] = [
  { to: "/admin", label: "Members", icon: ShieldIcon },
  { to: "/admin/projects", label: "Projects", icon: ProjectsIcon },
  // Step 5.12: openings and applicants.
  { to: "/admin/hiring", label: "Hiring", icon: TeamIcon },
];

// Quick Send moves to its own domain in phase 7; until then it stays one click away (step 7.08 swaps this
// for an outside link).
const QUICK_SEND: NavItem = { to: "/send", label: "Quick Send", icon: SendIcon };

// Step 3.02: the weekly review, for everyone but guests. On phones it's on the Team screen.
const WEEKLY_REVIEW: NavItem = { to: "/review", label: "Weekly review", icon: CalendarIcon };
// Step 3.03: the quarter's goals, for everyone but guests. On phones they're on the Team screen too.
const GOALS: NavItem = { to: "/goals", label: "Goals", icon: GoalIcon };
// Step 3.04: the decision log, for everyone but guests. On phones it's on the Team screen too.
const DECISIONS: NavItem = { to: "/decisions", label: "Decisions", icon: DecisionIcon };
// Step 3.05: the shipped wall, for everyone but guests. On phones it's a card on Home and a link on Team.
const SHIPPED: NavItem = { to: "/shipped", label: "Shipped", icon: ShippedIcon };

function useIsActive(item: NavItem) {
  return useLocation({ select: (location) => item.also?.test(location.pathname) ?? false });
}

const sidebarActive = "bg-accent text-foreground hover:bg-accent hover:text-foreground";

function SidebarLink({ item, children }: { item: NavItem; children?: ReactNode }) {
  const { to, label, icon: NavIcon } = item;
  const alsoActive = useIsActive(item);
  return (
    <Link
      to={to}
      activeOptions={{ exact: to === "/" || to === "/admin" }}
      className={cn(
        "flex min-h-11 items-center gap-2.5 rounded-lg px-3 text-base font-semibold text-secondary-foreground no-underline hover:bg-muted hover:text-secondary-foreground",
        alsoActive && sidebarActive,
      )}
      activeProps={{ className: sidebarActive }}
      aria-current={alsoActive ? "page" : undefined}
    >
      <NavIcon size={18} />
      {label}
      {children}
    </Link>
  );
}

/** Step 3.10: the palette from the sidebar, for people who'd rather click; the shortcut is shown beside it. */
function JumpButton() {
  const { openPalette, mod } = useShortcuts();
  return (
    <button
      type="button"
      onClick={openPalette}
      className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border border-border bg-background px-3 text-base text-muted-foreground hover:text-foreground"
    >
      <SearchIcon size={16} />
      <span className="flex-1 text-left">Jump to…</span>
      <span className="flex gap-0.5">
        <Kbd>{mod}</Kbd>
        <Kbd>K</Kbd>
      </span>
    </button>
  );
}

function Sidebar() {
  const me = useMe();
  const overdue = useQuery({ ...homeQuery, enabled: me !== null }).data?.overdue.length ?? 0;
  const isAdmin = me !== null && isManager(me.member.role);
  const seesReview = useCan("see_weekly_review");
  const seesGoals = useCan("see_goals");
  const seesDecisions = useCan("see_decisions");
  const seesShipped = useCan("see_shipped");

  return (
    <aside className="hidden w-[220px] flex-none print:hidden flex-col gap-6 overflow-y-auto border-r border-border bg-card px-4 py-6 md:flex">
      <div className="flex flex-col gap-0.5 px-2">
        <div className="flex items-center gap-2.5">
          <img src="/logo-mark.png" alt="" className="size-8 rounded-[7px]" />
          <span className="text-lg font-bold tracking-[-0.02em] text-foreground">TishU</span>
        </div>
        {me && <SidebarTeams />}
      </div>
      {me && <JumpButton />}
      <nav aria-label="Main" className="flex flex-col gap-0.5">
        {SIDEBAR_ITEMS.map((item) => (
          <SidebarLink key={item.to} item={item}>
            {item.to === "/" && overdue > 0 && (
              <span className="ml-auto rounded-lg bg-danger-soft px-[7px] py-px text-xs font-bold text-danger">
                <span className="sr-only">, overdue: </span>
                {overdue}
              </span>
            )}
          </SidebarLink>
        ))}
      </nav>
      {isAdmin && (
        <nav aria-label="Admin" className="flex flex-col gap-0.5">
          <div className="px-3 pb-1 text-sm font-semibold text-muted-foreground">Admin</div>
          {ADMIN_ITEMS.map((item) => (
            <SidebarLink key={item.to} item={item} />
          ))}
        </nav>
      )}
      <nav aria-label="Tools" className="flex flex-col gap-0.5">
        {seesShipped && <SidebarLink item={SHIPPED} />}
        {seesGoals && <SidebarLink item={GOALS} />}
        {seesDecisions && <SidebarLink item={DECISIONS} />}
        {seesReview && <SidebarLink item={WEEKLY_REVIEW} />}
        <SidebarLink item={QUICK_SEND} />
      </nav>
    </aside>
  );
}

function TabLink({ item }: { item: NavItem }) {
  const { to, label, icon: NavIcon } = item;
  const alsoActive = useIsActive(item);
  return (
    <Link
      to={to}
      activeOptions={{ exact: to === "/" }}
      className={cn(
        "flex min-h-12 flex-1 flex-col items-center justify-center gap-[3px] text-tab font-semibold text-muted-foreground no-underline hover:text-muted-foreground",
        alsoActive && "text-foreground hover:text-foreground",
      )}
      activeProps={{ className: "text-foreground hover:text-foreground" }}
      aria-current={alsoActive ? "page" : undefined}
    >
      <NavIcon size={22} />
      {label}
    </Link>
  );
}

/** Step 3.09: quick capture in the middle of the phone tab bar, on every screen that has it. */
function CaptureTab() {
  const { open, allowed } = useCapture();
  if (!allowed) return null;
  return (
    <button
      type="button"
      aria-label="Quick capture"
      onClick={() => open()}
      className="flex min-h-12 flex-1 cursor-pointer items-center justify-center"
    >
      <span className="flex size-11 items-center justify-center rounded-full bg-button text-button-foreground">
        <PlusIcon size={22} />
      </span>
    </button>
  );
}

function BottomTabs() {
  // Task and prompt screens have their own bottom bar or none, as in the designs.
  const hidden = useLocation({
    select: (location) =>
      /^\/((tasks|prompts)\/.+|notifications|checkin|templates|search)/.test(location.pathname),
  });
  if (hidden) return null;
  return (
    <nav
      aria-label="Main"
      className="flex flex-none border-t border-border bg-card px-1.5 pt-1.5 pb-[calc(14px+env(safe-area-inset-bottom))] md:hidden print:hidden"
    >
      {TAB_ITEMS.slice(0, 2).map((item) => (
        <TabLink key={item.to} item={item} />
      ))}
      <CaptureTab />
      {TAB_ITEMS.slice(2).map((item) => (
        <TabLink key={item.to} item={item} />
      ))}
    </nav>
  );
}

export function AppShell() {
  const me = useMe();
  // Quick Send has this shell too and works signed out, so there may be nobody to poll for.
  useChangePolling(me !== null && !me.deletion);
  // Step 5.06: a team waiting to be deleted is closed; the notice says why and gives the owner the way back.
  if (me?.deletion) return <DeletionNotice />;
  return (
    <CaptureProvider>
      <ShortcutsProvider>
        <div className="flex h-dvh flex-col bg-background text-foreground md:flex-row print:block print:h-auto">
          <a
            href="#main"
            onClick={(event) => {
              event.preventDefault();
              document.getElementById("main")?.focus();
            }}
            className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:flex focus:min-h-11 focus:items-center focus:rounded-md focus:bg-button focus:px-4 focus:font-semibold focus:text-button-foreground"
          >
            Skip to content
          </a>
          <Sidebar />
          <main
            id="main"
            tabIndex={-1}
            className="min-h-0 min-w-0 flex-1 overflow-y-auto outline-none print:overflow-visible"
          >
            <StatusNoteBanner />
            <SuspendedBanner />
            <PastDueBanner />
            <Outlet />
          </main>
          <BottomTabs />
        </div>
      </ShortcutsProvider>
    </CaptureProvider>
  );
}
