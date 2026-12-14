import {
  ApiError,
  type MeResponse,
  okResponseSchema,
  type PairingCodeResponse,
  pairingCodeResponseSchema,
  queryKeys,
  type Role,
  type TeamResponse,
  teamResponseSchema,
  type UpdatePreferencesRequest,
  type UpdateSettingsRequest,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import qrcode from "qrcode-generator";
import { useEffect, useRef, useState } from "react";
import { InstallCard } from "@/components/InstallCard";
import { PushCard } from "@/components/PushCard";
import { ListSkeleton } from "@/components/Skeleton";
import { ThemeSwitch } from "@/components/ThemeSwitch";
import { api } from "@/lib/api";
import { useMe } from "@/lib/me";

const ROLE_LABELS: Record<Role, string> = { admin: "Admin", member: "Member", intern: "Intern" };
const sectionTitle = "text-sm font-semibold text-muted-foreground";
const card = "flex flex-col rounded-lg border border-border bg-card";
const toggleRow =
  "flex min-h-[50px] items-center justify-between gap-3 px-3.5 text-md [&:not(:first-child)]:border-t [&:not(:first-child)]:border-muted";

function qrDataUrl(text: string) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createDataURL(5, 2);
}

function PairingPanel({ pairing, onClose }: { pairing: PairingCodeResponse; onClose: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panel.current?.scrollIntoView({ block: "center" });
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000));
  const link = `${location.origin}/pair#${pairing.code}`;

  return (
    <div className="flex flex-col items-center gap-3">
      <div data-testid="pairing-code" className="font-mono text-[38px] font-bold tracking-[0.16em]">
        {pairing.code}
      </div>
      <img
        src={qrDataUrl(link)}
        alt="QR code that opens the pairing page"
        className="rounded-md bg-white p-1"
      />
      <p className="text-center text-sm leading-normal text-muted-foreground">
        On the new device, scan this or open {location.host}/pair and type the code.
      </p>
      <div className="rounded-lg bg-warn-soft px-2.5 py-1 text-sm font-semibold text-warn">
        {left > 0
          ? `Expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`
          : "Expired"}
      </div>
      <button
        type="button"
        onClick={onClose}
        className="min-h-11 w-full cursor-pointer rounded-md border border-border bg-card text-md font-semibold text-foreground"
      >
        Done
      </button>
    </div>
  );
}

function DevicesSection() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [pairing, setPairing] = useState<PairingCodeResponse | null>(null);

  const makeCode = useMutation({
    mutationFn: () => api.post(pairingCodeResponseSchema, "/api/devices/pairing-code"),
    onSuccess: setPairing,
  });
  const signOutAll = useMutation({
    mutationFn: () => api.post(okResponseSchema, "/api/logout/all"),
    onSuccess: async () => {
      queryClient.clear();
      await navigate({ to: "/join", replace: true });
    },
  });

  return (
    <section className="flex max-w-md flex-col gap-2.5">
      <h2 className={sectionTitle}>Your devices</h2>
      <div className={`${card} gap-3 p-3.5`}>
        {pairing ? (
          <PairingPanel pairing={pairing} onClose={() => setPairing(null)} />
        ) : (
          <>
            <button
              type="button"
              disabled={makeCode.isPending}
              onClick={() => makeCode.mutate()}
              className="min-h-[46px] cursor-pointer rounded-md bg-button hover:bg-button-hover text-md font-semibold text-button-foreground disabled:opacity-50"
            >
              Add a device
            </button>
            <button
              type="button"
              onClick={() => {
                const sure = window.confirm(
                  "Sign out on every device, including this one? To get back in, you'll need a new code from an admin.",
                );
                if (sure) signOutAll.mutate();
              }}
              className="min-h-11 cursor-pointer rounded-md border border-border bg-card text-md font-semibold text-danger"
            >
              Sign out all my devices
            </button>
          </>
        )}
        {(makeCode.isError || signOutAll.isError) && (
          <p role="alert" className="text-sm text-danger">
            That didn&apos;t work. Check your connection and try again.
          </p>
        )}
      </div>
    </section>
  );
}

function InternSettings({
  settings,
}: {
  settings: { internsCanEditPrompts: boolean; internsCanAssign: boolean };
}) {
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
      <h2 className={sectionTitle}>Interns can</h2>
      <div className={card}>
        <label className={toggleRow}>
          View and copy prompts
          <input type="checkbox" checked disabled className={box} />
        </label>
        <label className={toggleRow}>
          Add and edit prompts
          <input
            type="checkbox"
            checked={settings.internsCanEditPrompts}
            onChange={(e) => update.mutate({ internsCanEditPrompts: e.target.checked })}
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
            checked={settings.internsCanAssign}
            onChange={(e) => update.mutate({ internsCanAssign: e.target.checked })}
            className={box}
          />
        </label>
      </div>
      {update.isError && (
        <p role="alert" className="text-sm text-danger">
          Couldn&apos;t save that. Try again.
        </p>
      )}
    </section>
  );
}

/** The bottom tabs have no room for these, so this is how an admin reaches them on a phone. */
function AdminLinks() {
  const button =
    "flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-2 text-center text-base font-semibold text-foreground no-underline hover:text-foreground";
  return (
    <section className="flex max-w-md flex-col gap-2.5">
      <h2 className={sectionTitle}>Admin</h2>
      <div className={`${card} p-3.5`}>
        <div className="grid grid-cols-3 gap-2">
          <Link to="/admin" className={button}>
            Members
          </Link>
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

function PreferencesCard() {
  const queryClient = useQueryClient();
  const preferences = useMe()?.preferences;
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
      <div className={`${toggleRow} flex-wrap py-2`}>
        <span id="quiet-hours">Quiet hours (IST)</span>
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
      {update.isError && (
        <p role="alert" className="px-3.5 pb-3 text-sm text-danger">
          Couldn&apos;t save that. Try again.
        </p>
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
  const queryClient = useQueryClient();
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const team = useQuery({
    queryKey: queryKeys.team,
    queryFn: () => api.get(teamResponseSchema, "/api/team"),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.post(okResponseSchema, `/api/members/${id}/revoke`),
    onSuccess: () => {
      setRevokeError(null);
      return queryClient.invalidateQueries({ queryKey: queryKeys.team });
    },
    onError: (error) =>
      setRevokeError(
        error instanceof ApiError && error.code === "last_admin"
          ? "A team needs at least one admin."
          : "Couldn't revoke them. Try again.",
      ),
  });

  const data = team.data;
  const isAdmin = data?.teamCode !== null && data?.teamCode !== undefined;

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
        <p role="alert" className="text-sm text-danger">
          Couldn&apos;t load your team. Reload to try again.
        </p>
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
                          ? "Not joined yet"
                          : member.notificationsOn
                            ? "Notifications on"
                            : "Notifications off"}
                      </div>
                    </div>
                    {member.isOwner && (
                      <span className="flex-none rounded-xs bg-accent px-2 py-[3px] text-xs font-semibold text-link">
                        Owner
                      </span>
                    )}
                    {isAdmin && member.id !== data.youId && !member.isOwner && (
                      <button
                        type="button"
                        onClick={() => {
                          if (
                            window.confirm(`Revoke ${member.name}? All their devices sign out.`)
                          ) {
                            revoke.mutate(member.id);
                          }
                        }}
                        className="min-h-11 flex-none cursor-pointer rounded-lg border border-border bg-card px-2.5 text-sm font-semibold text-danger"
                      >
                        Revoke
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {revokeError && (
                <p role="alert" className="text-sm text-danger">
                  {revokeError}
                </p>
              )}
            </section>
          )}

          {isAdmin && data && (
            <section className="flex max-w-md flex-col gap-2.5">
              <h2 className={sectionTitle}>Add someone</h2>
              <div className={`${card} gap-3 p-3.5`}>
                <div className="flex min-h-[50px] items-center justify-between gap-2 rounded-lg bg-background px-3">
                  <span className="text-sm font-semibold text-muted-foreground">Team code</span>
                  <span className="font-mono text-[17px] font-bold tracking-[0.06em] break-all">
                    {data.teamCode}
                  </span>
                </div>
                <Link
                  to="/admin"
                  className="flex min-h-[46px] items-center justify-center rounded-md bg-button hover:bg-button-hover text-md font-semibold text-button-foreground no-underline hover:text-button-foreground"
                >
                  + Add member &amp; get their code
                </Link>
                <div className="text-sm leading-normal text-muted-foreground">
                  Fill in their name and projects. They join with the team code plus their own
                  one-time member code.
                </div>
              </div>
            </section>
          )}
          {isAdmin && <AdminLinks />}
        </div>
        <div data-testid="team-settings" className="flex min-w-0 flex-col gap-[22px]">
          {isAdmin && data && <InternSettings settings={data.settings} />}

          <section className="flex max-w-md flex-col gap-2.5">
            <h2 className={sectionTitle}>Notifications</h2>
            <PushCard />
            {data && <PushSummary members={data.members} />}
            <PreferencesCard />
          </section>
          <InstallCard />
          <DevicesSection />
          <ThemeSwitch />
        </div>
      </div>
    </div>
  );
}
