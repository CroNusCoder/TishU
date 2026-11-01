import { memberOptionsResponseSchema, queryKeys } from "@tishu/shared";
import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useLocation } from "@tanstack/react-router";
import type { ComponentType, ReactNode } from "react";
import { homeQuery } from "@/components/Home";
import {
  HomeIcon,
  type IconProps,
  ProjectsIcon,
  PromptsIcon,
  SendIcon,
  TasksIcon,
  TeamIcon,
} from "@/components/icons";
import { api } from "@/lib/api";
import { useChangePolling } from "@/lib/changes";
import { useMe } from "@/lib/me";

type NavItem = {
  to: "/" | "/prompts" | "/tasks" | "/send" | "/team" | "/admin" | "/admin/projects" | "/map";
  tab: string;
  sidebar: string;
  icon: ComponentType<IconProps>;
};

// The tab and sidebar labels differ on purpose: they follow Main.dc.html and Desktop.dc.html.
const NAV_ITEMS: NavItem[] = [
  { to: "/", tab: "Home", sidebar: "Due soon", icon: HomeIcon },
  { to: "/prompts", tab: "Prompts", sidebar: "Prompts", icon: PromptsIcon },
  { to: "/tasks", tab: "Tasks", sidebar: "Tasks", icon: TasksIcon },
  { to: "/send", tab: "Send", sidebar: "Quick Send", icon: SendIcon },
  { to: "/team", tab: "Team", sidebar: "Team", icon: TeamIcon },
];

// Admin.dc.html's sidebar. Projects is the plain editor from Step 09. The design's Reminders page has no design of its own.
const ADMIN_NAV_ITEMS: NavItem[] = [
  { to: "/", tab: "Home", sidebar: "Due soon", icon: HomeIcon },
  { to: "/prompts", tab: "Prompts", sidebar: "Prompts", icon: PromptsIcon },
  { to: "/tasks", tab: "Tasks", sidebar: "Tasks", icon: TasksIcon },
  { to: "/map", tab: "Map", sidebar: "Project map", icon: ProjectsIcon },
  { to: "/admin", tab: "Members", sidebar: "Members", icon: TeamIcon },
  { to: "/admin/projects", tab: "Projects", sidebar: "Projects", icon: ProjectsIcon },
];

// So an admin on any other screen can reach these. The designs only show them once you're already in the admin area.
const ADMIN_LINKS: NavItem[] = [
  { to: "/admin", tab: "Members", sidebar: "Members", icon: TeamIcon },
  { to: "/admin/projects", tab: "Projects", sidebar: "Projects", icon: ProjectsIcon },
  { to: "/map", tab: "Map", sidebar: "Project map", icon: ProjectsIcon },
];

function SidebarLink({
  item: { to, sidebar, icon: NavIcon },
  children,
}: {
  item: NavItem;
  children?: ReactNode;
}) {
  return (
    <Link
      to={to}
      activeOptions={{ exact: to !== "/tasks" && to !== "/prompts" }}
      className="flex min-h-11 items-center gap-2.5 rounded-lg px-3 text-base font-semibold text-secondary-foreground no-underline hover:bg-muted hover:text-secondary-foreground"
      activeProps={{
        className: "bg-accent text-foreground hover:bg-accent hover:text-foreground",
      }}
    >
      <NavIcon size={18} />
      {sidebar}
      {children}
    </Link>
  );
}

function TeamCodeCard() {
  const options = useQuery({
    queryKey: queryKeys.memberOptions,
    queryFn: () => api.get(memberOptionsResponseSchema, "/api/members/options"),
  });
  if (!options.data) return null;
  return (
    <div className="mt-auto flex flex-col gap-1.5 rounded-md bg-background p-3.5">
      <div className="text-xs font-semibold text-muted-foreground">Team code</div>
      <div className="font-mono text-[18px] font-bold tracking-[0.06em] break-all">
        {options.data.teamCode}
      </div>
      <div className="text-xs leading-[1.45] text-muted-foreground">
        Same for everyone. Useless without a member code.
      </div>
    </div>
  );
}

function Sidebar() {
  const isAdmin = useLocation({ select: (location) => location.pathname.startsWith("/admin") });
  const items = isAdmin ? ADMIN_NAV_ITEMS : NAV_ITEMS;
  const me = useMe();
  const overdue = useQuery({ ...homeQuery, enabled: me !== null }).data?.overdue.length ?? 0;

  return (
    <aside className="hidden w-[220px] flex-none flex-col gap-6 overflow-y-auto border-r border-border bg-card px-4 py-6 md:flex">
      <div className="flex flex-col gap-0.5 px-2">
        <div className="flex items-center gap-2.5">
          <img src="/logo-mark.png" alt="" className="size-8 rounded-[7px]" />
          <span className="text-lg font-bold tracking-[-0.02em] text-foreground">TishU</span>
        </div>
        {me && (
          <div className="text-sm text-muted-foreground">
            {me.team.name} team{isAdmin ? " · Admin" : ""}
          </div>
        )}
      </div>
      <nav aria-label="Main" className="flex flex-col gap-0.5">
        {items.map((item) => (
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
      {!isAdmin && me?.member.role === "admin" && (
        <nav aria-label="Admin" className="flex flex-col gap-0.5">
          <div className="px-3 pb-1 text-sm font-semibold text-muted-foreground">Admin</div>
          {ADMIN_LINKS.map((item) => (
            <SidebarLink key={item.to} item={item} />
          ))}
        </nav>
      )}
      {isAdmin && <TeamCodeCard />}
    </aside>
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
      className="flex flex-none border-t border-border bg-card px-1.5 pt-1.5 pb-[calc(14px+env(safe-area-inset-bottom))] md:hidden"
    >
      {NAV_ITEMS.map(({ to, tab, icon: NavIcon }) => (
        <Link
          key={to}
          to={to}
          activeOptions={{ exact: to === "/" }}
          className="flex min-h-12 flex-1 flex-col items-center justify-center gap-[3px] text-tab font-semibold text-muted-foreground no-underline hover:text-muted-foreground"
          activeProps={{ className: "text-foreground hover:text-foreground" }}
        >
          <NavIcon size={22} />
          {tab}
        </Link>
      ))}
    </nav>
  );
}

export function AppShell() {
  // Quick Send has this shell too and works signed out, so there may be nobody to poll for.
  useChangePolling(useMe() !== null);
  return (
    <div className="flex h-dvh flex-col bg-background text-foreground md:flex-row">
      <a
        href="#main"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("main")?.focus();
        }}
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:flex focus:min-h-11 focus:items-center focus:rounded-md focus:bg-primary focus:px-4 focus:font-semibold focus:text-primary-foreground"
      >
        Skip to content
      </a>
      <Sidebar />
      <main id="main" tabIndex={-1} className="min-h-0 min-w-0 flex-1 overflow-y-auto outline-none">
        <Outlet />
      </main>
      <BottomTabs />
    </div>
  );
}
