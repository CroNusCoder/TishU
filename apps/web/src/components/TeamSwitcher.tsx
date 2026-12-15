import { type Role, ROLE_LABELS } from "@tishu/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ErrorNote } from "@/components/ErrorNote";
import { useMe } from "@/lib/me";
import {
  myTeamsQuery,
  SETUP_BLOCK_MESSAGES,
  useLeaveTeam,
  useSwitchTeam,
  useTransferOwnership,
} from "@/lib/teams";

const sectionTitle = "text-sm font-semibold text-muted-foreground";
const card = "flex flex-col rounded-lg border border-border bg-card";

/**
 * Step 5.01: the teams this person is on, the one this device is in first. Switching moves this device only. Shown
 * on the Team screen, where phones reach it; the sidebar has the short version.
 */
export function YourTeams() {
  const me = useMe();
  const teams = useQuery({ ...myTeamsQuery, enabled: me !== null });
  const switchTeam = useSwitchTeam();
  const data = teams.data;
  if (!data) return null;
  const list = [...data.teams].sort((a, b) => Number(b.current) - Number(a.current));

  return (
    <section className="flex max-w-md flex-col gap-2.5">
      <h2 className={sectionTitle}>Your teams</h2>
      <div className={card}>
        {list.map((team, index) => (
          <div
            key={team.id}
            data-testid="my-team"
            className={`flex items-center gap-3 px-3.5 py-3 ${index > 0 ? "border-t border-muted" : ""}`}
          >
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="truncate text-md font-semibold">{team.name}</div>
              <div className="text-xs text-muted-foreground">
                {ROLE_LABELS[team.role]}
                {team.current ? " · This device" : ""}
              </div>
            </div>
            {!team.current && (
              <button
                type="button"
                disabled={switchTeam.isPending || switchTeam.isSuccess}
                onClick={() => switchTeam.mutate(team.id)}
                aria-label={`Switch to ${team.name}`}
                className="min-h-11 flex-none cursor-pointer rounded-lg border border-border bg-card px-2.5 text-sm font-semibold disabled:cursor-default disabled:opacity-60"
              >
                Switch
              </button>
            )}
          </div>
        ))}
        <div className="flex flex-col gap-2 border-t border-muted p-3.5">
          {data.canCreate ? (
            <Link
              to="/teams/new"
              className="flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-2 text-base font-semibold text-foreground no-underline hover:text-foreground"
            >
              Start another team
            </Link>
          ) : (
            data.blocked && (
              <p className="text-sm leading-normal text-muted-foreground">
                {SETUP_BLOCK_MESSAGES[data.blocked]}
              </p>
            )
          )}
          {switchTeam.isError && (
            <ErrorNote error={switchTeam.error} fallback="Couldn't switch teams. Try again." />
          )}
        </div>
      </div>
    </section>
  );
}

/** The sidebar's team line: the current team, and the others one click away. */
export function SidebarTeams() {
  const me = useMe();
  const teams = useQuery({ ...myTeamsQuery, enabled: me !== null });
  const switchTeam = useSwitchTeam();
  if (!me) return null;
  const list = teams.data?.teams ?? [];
  const current = list.find((team) => team.current);
  const others = list.filter((team) => !team.current);
  if (!current || others.length === 0) {
    return <div className="text-sm text-muted-foreground">{me.team.name} team</div>;
  }
  return (
    <label className="flex flex-col gap-1">
      <span className="sr-only">Team on this device</span>
      <select
        data-testid="team-switcher"
        value={current.id}
        disabled={switchTeam.isPending || switchTeam.isSuccess}
        onChange={(event) => switchTeam.mutate(event.target.value)}
        className="min-h-11 w-full cursor-pointer rounded-md border border-border bg-background px-2 text-sm font-semibold text-foreground disabled:opacity-60"
      >
        <option value={current.id}>{current.name} team</option>
        {others.map((team) => (
          <option key={team.id} value={team.id}>
            {team.name} team
          </option>
        ))}
      </select>
      {switchTeam.isError && (
        <ErrorNote error={switchTeam.error} fallback="Couldn't switch teams. Try again." />
      )}
    </label>
  );
}

type Member = { id: string; name: string; role: Role; joined: boolean };

/**
 * Step 5.01: handing the team to someone else, and leaving it. An owner hands over before leaving: the server refuses
 * to leave a team with no owner.
 */
export function LeaveTeam({ members, youId }: { members: Member[]; youId: string }) {
  const me = useMe();
  const isOwner = me?.member.role === "owner";
  const owners = members.filter((member) => member.role === "owner").length;
  const eligible = members.filter(
    (member) => member.id !== youId && member.joined && member.role !== "guest",
  );
  const [to, setTo] = useState("");
  const chosen = eligible.find((member) => member.id === to) ?? eligible[0];
  const transfer = useTransferOwnership();
  const leave = useLeaveTeam();
  const mustHandOver = isOwner && owners <= 1;
  if (!me) return null;

  return (
    <section className="flex max-w-md flex-col gap-2.5">
      <h2 className={sectionTitle}>Leave or hand over</h2>
      <div className={`${card} gap-3 p-3.5`}>
        {isOwner && (
          <div className="flex flex-col gap-2">
            <label className="flex flex-col gap-1.5">
              <span className="text-sm font-semibold">Make someone else the owner</span>
              {eligible.length > 0 ? (
                <select
                  value={chosen?.id ?? ""}
                  onChange={(event) => setTo(event.target.value)}
                  className="h-11 rounded-md border border-border bg-background px-2.5 text-md"
                >
                  {eligible.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.name} · {ROLE_LABELS[member.role]}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-sm leading-normal text-muted-foreground">
                  Only someone who has signed in can be the owner. Add a member first.
                </span>
              )}
            </label>
            {chosen && (
              <button
                type="button"
                disabled={transfer.isPending || transfer.isSuccess}
                onClick={() => {
                  const sure = window.confirm(
                    `Make ${chosen.name} the owner of ${me.team.name}? You'll stay on as an admin.`,
                  );
                  if (sure) transfer.mutate(chosen.id);
                }}
                className="flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-border bg-background px-3 text-base font-semibold disabled:cursor-default disabled:opacity-60"
              >
                Hand over to {chosen.name}
              </button>
            )}
            {transfer.isError && (
              <ErrorNote
                error={transfer.error}
                fallback="Couldn't hand over the team. Try again."
              />
            )}
          </div>
        )}
        <div className="flex flex-col gap-2">
          <button
            type="button"
            disabled={mustHandOver || leave.isPending || leave.isSuccess}
            onClick={() => {
              const sure = window.confirm(
                `Leave ${me.team.name}? Your devices are signed out of it and you'll need to be added again to come back.`,
              );
              if (sure) leave.mutate();
            }}
            className="flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-border bg-background px-3 text-base font-semibold text-danger disabled:cursor-default disabled:opacity-60"
          >
            Leave {me.team.name}
          </button>
          {mustHandOver && (
            <p className="text-sm leading-normal text-muted-foreground">
              You’re the only owner. Hand the team over before you leave.
            </p>
          )}
          {leave.isError && (
            <ErrorNote error={leave.error} fallback="Couldn't leave the team. Try again." />
          )}
        </div>
      </div>
    </section>
  );
}
