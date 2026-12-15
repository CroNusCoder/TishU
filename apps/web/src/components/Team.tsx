import {
  canManageRole,
  type Device,
  devicesResponseSchema,
  formatStreak,
  formatWorkingDays,
  isManager,
  type MeResponse,
  okResponseSchema,
  queryKeys,
  ROLE_LABELS,
  signOutOthersResponseSchema,
  type TeamResponse,
  teamResponseSchema,
  type UpdatePreferencesRequest,
  type UpdateRhythmRequest,
  type UpdateSettingsRequest,
  WEEKDAY_LABELS,
  WEEKDAY_ORDER,
  type LanguageCode,
  languageCodeSchema,
  languageLabel,
  zoneLabel,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ConnectedApps } from "@/components/ConnectedApps";
import { TeamDataSection, YourDataSection } from "@/components/DataControls";
import { InstallCard } from "@/components/InstallCard";
import { PushCard } from "@/components/PushCard";
import { ShareLinksSection } from "@/components/ShareLinks";
import { ListSkeleton } from "@/components/Skeleton";
import { SignInMethodsSection, TeamSignInSettings } from "@/components/SignInMethods";
import { SkillGrid, skillMapQuery, TopSkills } from "@/components/Skills";
import { ThemeSwitch } from "@/components/ThemeSwitch";
import { LeaveTeam, YourTeams } from "@/components/TeamSwitcher";
import { aiStatusQuery } from "@/lib/ai";
import { api } from "@/lib/api";
import { managesSomeProject, useCan, useMe, useTeamTimeZone } from "@/lib/me";
import { ErrorNote } from "@/components/ErrorNote";
import { cn } from "@/lib/utils";

const sectionTitle = "text-sm font-semibold text-muted-foreground";
const card = "flex flex-col rounded-lg border border-border bg-card";
const toggleRow =
  "flex min-h-[50px] items-center justify-between gap-3 px-3.5 text-md [&:not(:first-child)]:border-t [&:not(:first-child)]:border-muted";

/** "Chrome on Android · this device", "Safari on iPhone · seen 3 days ago". */
function seen(device: Device, now: number) {
  if (device.current) return "This device";
  const minutes = Math.floor((now - device.lastSeenAt) / 60_000);
  if (minutes < 2) return "Active now";
  if (minutes < 60) return `Seen ${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Seen ${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `Seen ${days} ${days === 1 ? "day" : "days"} ago`;
}

function DevicesSection() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [now] = useState(() => Date.now());
  const devices = useQuery({
    queryKey: queryKeys.devices,
    queryFn: () => api.get(devicesResponseSchema, "/api/devices"),
  });
  const signedOutHere = async () => {
    queryClient.clear();
    await navigate({ to: "/signin", replace: true });
  };
  const signOutDevice = useMutation({
    mutationFn: (device: Device) => api.delete(okResponseSchema, `/api/devices/${device.id}`),
    onSuccess: (_, device) =>
      device.current
        ? signedOutHere()
        : queryClient.invalidateQueries({ queryKey: queryKeys.devices }),
  });
  const signOutOthers = useMutation({
    mutationFn: () => api.post(signOutOthersResponseSchema, "/api/devices/sign-out-others", {}),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.devices }),
  });
  // This device first, then the rest as the server orders them: most recently seen first.
  const list = [...(devices.data?.devices ?? [])].sort(
    (a, b) => Number(b.current) - Number(a.current),
  );
  const others = list.filter((device) => !device.current).length;
  const teams = new Set(list.map((device) => device.teamName)).size;

  return (
    <section className="flex max-w-md flex-col gap-2.5">
      <h2 className={sectionTitle}>Your devices</h2>
      <div className={card}>
        {devices.isPending && <ListSkeleton className="p-3.5" />}
        {list.map((device, index) => (
          <div
            key={device.id}
            data-testid="device"
            className={`flex items-center gap-3 px-3.5 py-3 ${index > 0 ? "border-t border-muted" : ""}`}
          >
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="text-md font-semibold">{device.label ?? "Unknown browser"}</div>
              <div className="text-xs text-muted-foreground">
                {seen(device, now)}
                {teams > 1 ? ` · ${device.teamName}` : ""}
              </div>
            </div>
            <button
              type="button"
              disabled={signOutDevice.isPending}
              onClick={() => signOutDevice.mutate(device)}
              aria-label={`Sign out ${device.current ? "this device" : (device.label ?? "this browser")}`}
              className="min-h-11 flex-none cursor-pointer rounded-lg border border-border bg-card px-2.5 text-sm font-semibold disabled:opacity-50"
            >
              Sign out
            </button>
          </div>
        ))}
        <div
          className={`flex flex-col gap-3 p-3.5 ${list.length > 0 ? "border-t border-muted" : ""}`}
        >
          {others > 0 && (
            <button
              type="button"
              disabled={signOutOthers.isPending}
              onClick={() => {
                const sure = window.confirm(
                  `Sign out ${others} other ${others === 1 ? "device" : "devices"}? This one stays signed in.`,
                );
                if (sure) signOutOthers.mutate();
              }}
              className="min-h-11 cursor-pointer rounded-md border border-border bg-card text-md font-semibold text-danger disabled:opacity-50"
            >
              Sign out everywhere else
            </button>
          )}
          <p className="text-sm leading-normal text-muted-foreground">
            To add a device, sign in on it.
          </p>
          {(devices.isError || signOutDevice.isError || signOutOthers.isError) && (
            <ErrorNote
              error={devices.error ?? signOutDevice.error ?? signOutOthers.error}
              fallback="That didn't work. Check your connection and try again."
            />
          )}
        </div>
      </div>
    </section>
  );
}

function MemberSettings({ settings }: { settings: TeamResponse["settings"] }) {
  const queryClient = useQueryClient();
  const update = useMutation({
    mutationFn: (change: UpdateSettingsRequest) =>
      api.patch(okResponseSchema, "/api/team/settings", change),
    // Tick straight away. If the save fails, the refetch below puts the real value back.
    onMutate: async (change) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.team });
      queryClient.setQueryData<TeamResponse>(
        queryKeys.team,
        (current) => current && { ...current, settings: { ...current.settings, ...change } },
      );
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.team }),
  });
  const box = "size-[22px] accent-primary";

  return (
    <section className="flex max-w-md flex-col gap-2.5">
      <h2 className={sectionTitle}>Members can</h2>
      <div className={card}>
        <label className={toggleRow}>
          View and copy prompts
          <input type="checkbox" checked disabled className={box} />
        </label>
        <label className={toggleRow}>
          Add and edit prompts
          <input
            type="checkbox"
            checked={settings.membersCanEditPrompts}
            onChange={(e) => update.mutate({ membersCanEditPrompts: e.target.checked })}
            className={box}
          />
        </label>
        <label className={toggleRow}>
          Mark their tasks done
          <input type="checkbox" checked disabled className={box} />
        </label>
        <label className={toggleRow}>
          Create tasks for others
          <input
            type="checkbox"
            checked={settings.membersCanAssign}
            onChange={(e) => update.mutate({ membersCanAssign: e.target.checked })}
            className={box}
          />
        </label>
        <label className={toggleRow}>
          Write and link guides
          <input
            type="checkbox"
            checked={settings.membersCanWriteGuides}
            onChange={(e) => update.mutate({ membersCanWriteGuides: e.target.checked })}
            className={box}
          />
        </label>
      </div>
      {update.isError && (
        <ErrorNote error={update.error} fallback="Couldn't save that. Try again." />
      )}
    </section>
  );
}

/** Step 3.05: the days people check in, and whether streaks show. Owners and admins only. */
function CheckinSettings({ rhythm }: { rhythm: TeamResponse["rhythm"] }) {
  const queryClient = useQueryClient();
  const update = useMutation({
    mutationFn: (change: UpdateRhythmRequest) =>
      api.patch(okResponseSchema, "/api/team/rhythm", change),
    // Tick straight away. If the save fails, the refetch below puts the real value back.
    onMutate: async (change) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.team });
      queryClient.setQueryData<TeamResponse>(
        queryKeys.team,
        (current) =>
          current && {
            ...current,
            rhythm: {
              workingDays: change.workingDays ?? current.rhythm.workingDays,
              streaksOn: change.streaksOn ?? current.rhythm.streaksOn,
            },
          },
      );
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.team });
      void queryClient.invalidateQueries({ queryKey: queryKeys.home });
    },
  });
  const box = "size-[22px] accent-primary";
  const toggleDay = (day: number, on: boolean) => {
    const next = on
      ? [...rhythm.workingDays, day]
      : rhythm.workingDays.filter((each) => each !== day);
    if (next.length > 0) update.mutate({ workingDays: next.sort((a, b) => a - b) });
  };

  return (
    <section className="flex max-w-md flex-col gap-2.5">
      <h2 className={sectionTitle}>Check-ins</h2>
      <div className={card}>
        <fieldset className="flex flex-col gap-2 px-3.5 py-3">
          <legend className="float-left mb-1 text-md">
            Working days{" "}
            <span className="text-sm text-muted-foreground">
              · {formatWorkingDays(rhythm.workingDays)}
            </span>
          </legend>
          <div className="clear-both grid grid-cols-7 gap-1">
            {WEEKDAY_ORDER.map((day) => {
              const on = rhythm.workingDays.includes(day);
              return (
                <label
                  key={day}
                  className={cn(
                    "flex min-h-11 cursor-pointer flex-col items-center justify-center rounded-md border text-sm font-semibold",
                    on
                      ? "border-transparent bg-accent text-link"
                      : "border-border text-muted-foreground",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={on && rhythm.workingDays.length === 1}
                    onChange={(e) => toggleDay(day, e.target.checked)}
                    className="sr-only"
                  />
                  {WEEKDAY_LABELS[day]}
                </label>
              );
            })}
          </div>
          <p className="text-sm leading-normal text-muted-foreground">
            Nobody is reminded on a day off, and days off don't break a streak.
          </p>
        </fieldset>
        <label className={toggleRow}>
          Show check-in streaks
          <input
            type="checkbox"
            checked={rhythm.streaksOn}
            onChange={(e) => update.mutate({ streaksOn: e.target.checked })}
            className={box}
          />
        </label>
      </div>
      {update.isError && (
        <ErrorNote error={update.error} fallback="Couldn't save that. Try again." />
      )}
    </section>
  );
}

/** The bottom tabs have no room for these, so this is how an admin reaches them on a phone. */
function AdminLinks() {
  const seesUsage = useCan("see_usage");
  const button =
    "flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-2 text-center text-base font-semibold text-foreground no-underline hover:text-foreground";
  return (
    <section className="flex max-w-md flex-col gap-2.5">
      <h2 className={sectionTitle}>Admin</h2>
      <div className={`${card} p-3.5`}>
        <div className="grid grid-cols-2 gap-2">
          <Link to="/admin" className={button}>
            Members
          </Link>
          <Link to="/admin/projects" className={button}>
            Projects
          </Link>
          <Link to="/map" className={button}>
            Project map
          </Link>
          <Link to="/certificates/new" className={button}>
            Issue a certificate
          </Link>
          <Link to="/admin/hiring" className={button}>
            Hiring
          </Link>
          <Link to="/admin/ai" className={button}>
            AI use
          </Link>
          {seesUsage && (
            <Link to="/admin/usage" className={button}>
              Plan and usage
            </Link>
          )}
        </div>
      </div>
    </section>
  );
}

/** A lead in charge of a branch reaches the projects screen from here, to change what's under it. */
function BranchLinks() {
  const button =
    "flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-2 text-center text-base font-semibold text-foreground no-underline hover:text-foreground";
  return (
    <section className="flex max-w-md flex-col gap-2.5">
      <h2 className={sectionTitle}>Your branches</h2>
      <div className={`${card} p-3.5`}>
        <div className="grid grid-cols-2 gap-2">
          <Link to="/admin/projects" className={button}>
            Projects
          </Link>
          <Link to="/map" className={button}>
            Project map
          </Link>
        </div>
      </div>
    </section>
  );
}

/** Step 4.03: the language guides and tasks are offered in first. Only shown when the team has AI on. */
function ReadingLanguage({
  value,
  onChange,
  className,
  select,
}: {
  value: LanguageCode | null;
  onChange: (value: LanguageCode | null) => void;
  className: string;
  select: string;
}) {
  const status = useQuery(aiStatusQuery).data;
  if (!status?.available) return null;
  return (
    <label className={className}>
      <span className="flex flex-col">
        Reading language
        <span className="text-sm text-muted-foreground">
          Offered first on guides and tasks, as an AI translation.
        </span>
      </span>
      <select
        value={value ?? ""}
        onChange={(e) => {
          const parsed = languageCodeSchema.safeParse(e.target.value);
          onChange(parsed.success ? parsed.data : null);
        }}
        className={select}
      >
        <option value="">As written</option>
        {status.languages.map((code) => (
          <option key={code} value={code}>
            {languageLabel(code)}
          </option>
        ))}
      </select>
    </label>
  );
}

function PreferencesCard() {
  const queryClient = useQueryClient();
  const preferences = useMe()?.preferences;
  const timeZone = useTeamTimeZone();
  const [openedAt] = useState(() => Date.now());
  const update = useMutation({
    mutationFn: (change: UpdatePreferencesRequest) =>
      api.patch(okResponseSchema, "/api/me/preferences", change),
    // Tick straight away. If the save fails, the refetch puts the real value back.
    onMutate: async (change) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.me });
      queryClient.setQueryData<MeResponse | null>(
        queryKeys.me,
        (current) => current && { ...current, preferences: { ...current.preferences, ...change } },
      );
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.me }),
  });
  if (!preferences) return null;
  const box = "size-[22px] flex-none accent-primary";
  const time =
    "h-11 min-w-0 rounded-md border border-border bg-background px-2 text-base text-foreground";

  return (
    <div className={card}>
      <label className={toggleRow}>
        Daily summary at 9:00 AM
        <input
          type="checkbox"
          checked={preferences.summary}
          onChange={(e) => update.mutate({ summary: e.target.checked })}
          className={box}
        />
      </label>
      <label className={toggleRow}>
        Tell me when a task is done
        <input
          type="checkbox"
          checked={preferences.taskDone}
          onChange={(e) => update.mutate({ taskDone: e.target.checked })}
          className={box}
        />
      </label>
      <label className={toggleRow}>
        Tell me when one goes overdue
        <input
          type="checkbox"
          checked={preferences.overdue}
          onChange={(e) => update.mutate({ overdue: e.target.checked })}
          className={box}
        />
      </label>
      <label className={toggleRow}>
        Email me the daily summary
        <input
          type="checkbox"
          checked={preferences.emailSummary}
          onChange={(e) => update.mutate({ emailSummary: e.target.checked })}
          className={box}
        />
      </label>
      <label className={toggleRow}>
        Email me when the weekly review is ready
        <input
          type="checkbox"
          checked={preferences.emailReview}
          onChange={(e) => update.mutate({ emailReview: e.target.checked })}
          className={box}
        />
      </label>
      <div className={`${toggleRow} flex-wrap py-2`}>
        <span id="quiet-hours">Quiet hours ({zoneLabel(timeZone, openedAt)})</span>
        <span role="group" aria-labelledby="quiet-hours" className="flex items-center gap-2">
          <input
            type="time"
            aria-label="Quiet hours start"
            value={preferences.quietHours.start}
            onChange={(e) =>
              e.target.value &&
              update.mutate({
                quietHours: { start: e.target.value, end: preferences.quietHours.end },
              })
            }
            className={time}
          />
          <span className="text-sm text-muted-foreground">to</span>
          <input
            type="time"
            aria-label="Quiet hours end"
            value={preferences.quietHours.end}
            onChange={(e) =>
              e.target.value &&
              update.mutate({
                quietHours: { start: preferences.quietHours.start, end: e.target.value },
              })
            }
            className={time}
          />
        </span>
      </div>
      <ReadingLanguage
        value={preferences.preferredLanguage}
        onChange={(preferredLanguage) => update.mutate({ preferredLanguage })}
        className={`${toggleRow} flex-wrap py-2`}
        select={time}
      />
      {update.isError && (
        <ErrorNote
          error={update.error}
          fallback="Couldn't save that. Try again."
          className="px-3.5 pb-3"
        />
      )}
    </div>
  );
}

/** "3 of 4 members have it on · Sai Kiran has it off", from Team.dc.html. */
function PushSummary({ members }: { members: TeamResponse["members"] }) {
  const joined = members.filter((m) => m.joined);
  const on = joined.filter((m) => m.notificationsOn);
  const off = joined.filter((m) => !m.notificationsOn);
  if (joined.length === 0) return null;
  const names = off.slice(0, 2).map((m) => m.name.split(/\s+/)[0]);
  const rest = off.length - names.length;
  const who =
    off.length === 0
      ? ""
      : ` · ${names.join(", ")}${rest > 0 ? ` and ${rest} more` : ""} ${off.length === 1 ? "has" : "have"} it off`;
  return (
    <p className="text-sm text-muted-foreground">
      {on.length} of {joined.length} {joined.length === 1 ? "member has" : "members have"} it on
      {who}
    </p>
  );
}

export function Team() {
  const team = useQuery({
    queryKey: queryKeys.team,
    queryFn: () => api.get(teamResponseSchema, "/api/team"),
  });

  const data = team.data;
  const yourRole = useMe()?.member.role;
  const isAdmin = yourRole !== undefined && isManager(yourRole);
  const leadsBranch = managesSomeProject(useMe());
  // Step 2.10: everyone's top skills, and the grid for owners, admins and leads. Guests don't see skills.
  const seesSkills = useCan("tag_skills");
  // Step 3.01: the Claude connector is for owners and admins.
  const usesConnector = useCan("use_connector");
  // Step 3.02: last week's review, for everyone but guests.
  const seesReview = useCan("see_weekly_review");
  const seesGoals = useCan("see_goals");
  const seesDecisions = useCan("see_decisions");
  const seesShipped = useCan("see_shipped");
  // Step 5.03: the team's ways in.
  const changesSettings = useCan("team_settings");
  const skillMap = useQuery({ ...skillMapQuery, enabled: seesSkills });

  return (
    // Team.dc.html is phone only. On a laptop it keeps the phone's order, with people on the left and settings on the right.
    <div className="flex w-full flex-col gap-[22px] px-5 pt-6 pb-6 md:mx-auto md:max-w-[512px] md:px-8 md:pt-7 md:pb-10 lg:max-w-[984px]">
      <div className="flex flex-col gap-0.5">
        {data && (
          <div className="text-sm font-semibold text-muted-foreground">
            {data.name} team · {data.members.length}{" "}
            {data.members.length === 1 ? "member" : "members"}
          </div>
        )}
        <h1 className="text-title font-bold tracking-[-0.02em]">Team</h1>
      </div>

      {team.isPending && <ListSkeleton className="max-w-md" />}
      {team.isError && (
        <ErrorNote error={team.error} fallback="Couldn't load your team. Reload to try again." />
      )}

      <div className="flex flex-col gap-[22px] lg:grid lg:grid-cols-2 lg:items-start lg:gap-6">
        <div data-testid="team-people" className="flex min-w-0 flex-col gap-[22px]">
          {data && (
            <section className="flex max-w-md flex-col gap-2.5">
              <h2 className={sectionTitle}>Members</h2>
              <div className={card}>
                {data.members.map((member, index) => (
                  <div
                    key={member.id}
                    data-testid="team-member"
                    className={`flex items-center gap-3 px-3.5 py-3 ${index > 0 ? "border-t border-muted" : ""}`}
                  >
                    <span className="flex size-10 flex-none items-center justify-center rounded-full bg-accent text-md font-bold text-link">
                      {member.name.charAt(0).toUpperCase()}
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <div className="text-md font-semibold">
                        {member.id === data.youId ? "You" : member.name}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {ROLE_LABELS[member.role]} ·{" "}
                        {!member.joined
                          ? "Not signed in yet"
                          : member.notificationsOn
                            ? "Notifications on"
                            : "Notifications off"}
                      </div>
                      {member.streak && (
                        <div data-testid="team-streak" className="text-xs font-semibold text-ok">
                          {formatStreak(member.streak)}
                        </div>
                      )}
                      <TopSkills
                        person={skillMap.data?.people.find((p) => p.memberId === member.id)}
                      />
                    </div>
                    {yourRole !== undefined &&
                      member.id !== data.youId &&
                      canManageRole(yourRole, member.role) && (
                        <Link
                          to="/admin/handover/$id"
                          params={{ id: member.id }}
                          search={{ action: "revoke" }}
                          className="flex min-h-11 flex-none items-center rounded-lg border border-border bg-card px-2.5 text-sm font-semibold text-danger no-underline hover:text-danger"
                        >
                          Revoke
                        </Link>
                      )}
                  </div>
                ))}
              </div>
              {yourRole !== undefined && yourRole !== "guest" && (
                <Link
                  to="/certificates"
                  className="flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-2 text-base font-semibold text-foreground no-underline hover:text-foreground"
                >
                  Certificates and portfolio
                </Link>
              )}
              {seesGoals && (
                <Link
                  to="/goals"
                  className="flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-2 text-base font-semibold text-foreground no-underline hover:text-foreground"
                >
                  Goals
                </Link>
              )}
              {seesShipped && (
                <Link
                  to="/shipped"
                  className="flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-2 text-base font-semibold text-foreground no-underline hover:text-foreground"
                >
                  Shipped this week
                </Link>
              )}
              {seesDecisions && (
                <Link
                  to="/decisions"
                  className="flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-2 text-base font-semibold text-foreground no-underline hover:text-foreground"
                >
                  Decisions
                </Link>
              )}
              {seesReview && (
                <Link
                  to="/review"
                  className="flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-2 text-base font-semibold text-foreground no-underline hover:text-foreground"
                >
                  Weekly review
                </Link>
              )}
            </section>
          )}

          {isAdmin && data && (
            <section className="flex max-w-md flex-col gap-2.5">
              <h2 className={sectionTitle}>Add someone</h2>
              <div className={`${card} gap-3 p-3.5`}>
                <Link
                  to="/admin"
                  className="flex min-h-[46px] items-center justify-center rounded-md bg-button hover:bg-button-hover text-md font-semibold text-button-foreground no-underline hover:text-button-foreground"
                >
                  + Add member
                </Link>
                <div className="text-sm leading-normal text-muted-foreground">
                  Add their name, email and projects. They sign in with that address. No codes to
                  share.
                </div>
              </div>
            </section>
          )}
          {/* Where Team.dc.html shows the team code: codes are gone, so this is how you see your devices. */}
          <DevicesSection />
          <SignInMethodsSection />
          <YourTeams />
          <YourDataSection />
          {isAdmin && <AdminLinks />}
          {!isAdmin && leadsBranch && <BranchLinks />}
        </div>
        <div data-testid="team-settings" className="flex min-w-0 flex-col gap-[22px]">
          {isAdmin && data && <MemberSettings settings={data.settings} />}
          {isAdmin && data && <CheckinSettings rhythm={data.rhythm} />}
          {changesSettings && data && (
            <TeamSignInSettings key={data.signInMethods.join()} current={data.signInMethods} />
          )}
          {usesConnector && <ConnectedApps />}
          {/* Step 5.10: the team settings page lists the live share links. */}
          {(isAdmin || leadsBranch) && <ShareLinksSection />}

          <section className="flex max-w-md flex-col gap-2.5">
            <h2 className={sectionTitle}>Notifications</h2>
            <PushCard />
            {data && <PushSummary members={data.members} />}
            <PreferencesCard />
          </section>
          <InstallCard />
          <ThemeSwitch />
          <TeamDataSection />
          {data && <LeaveTeam members={data.members} youId={data.youId} />}
        </div>
      </div>

      {skillMap.data?.grid && data && <SkillGrid map={skillMap.data} youId={data.youId} />}
    </div>
  );
}
