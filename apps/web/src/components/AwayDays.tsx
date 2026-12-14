import {
  addDays,
  ApiError,
  AWAY_REASON_LABELS,
  AWAY_REASONS,
  type AwayRange,
  type AwayReason,
  can,
  listMembersResponseSchema,
  okResponseSchema,
  queryKeys,
  setAwayResponseSchema,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { api } from "@/lib/api";
import { awayLine } from "@/lib/calendar";
import { actorOf, useMe } from "@/lib/me";
import { cn } from "@/lib/utils";

const fieldLabel = "text-sm font-semibold text-muted-foreground";
const box =
  "focus-box h-11 min-w-0 rounded-md border border-border bg-card px-3 text-md text-foreground [color-scheme:inherit]";

/**
 * Step 2.08, away days. There's no design for this part, so it follows the calendar's own cards and fields. Everyone
 * sets their own; owners and admins pick anyone from the team. The reason is a label, never typed text.
 */
export function AwayDays({ today, away }: { today: string; away: AwayRange[] }) {
  const me = useMe();
  const actor = actorOf(me);
  const queryClient = useQueryClient();
  const myId = me?.member.id ?? "";
  // Owners and admins may set anyone's: `can` decides, asked about someone who isn't them.
  const forAnyone = actor !== null && can(actor, "set_availability", { memberId: `${myId}-other` });
  const team = useQuery({
    queryKey: queryKeys.members,
    enabled: forAnyone,
    queryFn: () => api.get(listMembersResponseSchema, "/api/members"),
  });
  const people = (team.data?.members ?? []).filter(
    (person) =>
      person.id !== myId &&
      person.role !== "guest" &&
      (person.status === "active" || person.status === "invited"),
  );

  const [memberId, setMemberId] = useState(myId);
  const [fromDay, setFromDay] = useState(today);
  const [toDay, setToDay] = useState(today);
  const [reason, setReason] = useState<AwayReason>("exams");
  const who = memberId || myId;

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["availability"] });
  const add = useMutation({
    mutationFn: () =>
      api.post(setAwayResponseSchema, "/api/availability", {
        memberId: who,
        fromDay,
        toDay,
        reason,
      }),
    onSuccess: async () => {
      await Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ["projects"] })]);
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(okResponseSchema, `/api/availability/${id}`),
    onSuccess: refresh,
  });

  const order = toDay !== "" && fromDay !== "" && toDay < fromDay;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (order || !fromDay || !toDay) return;
    add.mutate();
  };
  // What's coming up and can be removed here: their own, or anyone's for owners and admins.
  const upcoming = away.filter((row) => row.toDay >= today && row.canRemove);

  return (
    <section
      aria-labelledby="away-heading"
      className="flex flex-col gap-3 border-t border-border px-4 pt-3.5 pb-5"
    >
      <h2 id="away-heading" className="text-md font-semibold">
        Away days
      </h2>
      <p className="text-sm text-muted-foreground">
        Reminders and the check-in nudge skip these days, and anyone giving you a task due then is
        warned.
      </p>

      {upcoming.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {upcoming.map((row) => (
            <li
              key={row.id}
              data-testid="away-row"
              className="flex items-center gap-2 rounded-md border border-border bg-card px-3 py-1.5"
            >
              <span className="min-w-0 flex-1 text-base">
                {row.memberId === myId ? "You" : row.memberName} · {awayLine(row)}
              </span>
              <button
                type="button"
                onClick={() => remove.mutate(row.id)}
                disabled={remove.isPending}
                aria-label={`Remove ${awayLine(row)}`}
                className="min-h-11 cursor-pointer px-2 text-sm font-semibold text-danger"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={submit} className="flex flex-col gap-2.5" aria-label="Add away days">
        {forAnyone && (
          <label className="flex flex-col gap-1">
            <span className={fieldLabel}>Who</span>
            <select value={who} onChange={(e) => setMemberId(e.target.value)} className={box}>
              <option value={myId}>Me</option>
              {people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="grid grid-cols-2 gap-2.5">
          <label className="flex flex-col gap-1">
            <span className={fieldLabel}>First day</span>
            <input
              type="date"
              required
              min={addDays(today, -31)}
              value={fromDay}
              onChange={(e) => {
                setFromDay(e.target.value);
                if (toDay < e.target.value) setToDay(e.target.value);
              }}
              className={box}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className={fieldLabel}>Last day</span>
            <input
              type="date"
              required
              min={fromDay}
              value={toDay}
              onChange={(e) => setToDay(e.target.value)}
              className={box}
            />
          </label>
        </div>
        <fieldset className="flex flex-col gap-1">
          <legend className={cn(fieldLabel, "mb-1")}>Reason</legend>
          <div className="flex gap-1.5">
            {AWAY_REASONS.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={reason === value}
                onClick={() => setReason(value)}
                className={cn(
                  "min-h-11 flex-1 cursor-pointer rounded-sm px-3 text-sm",
                  reason === value
                    ? "bg-foreground font-semibold text-background"
                    : "border border-border bg-card font-medium text-foreground",
                )}
              >
                {AWAY_REASON_LABELS[value]}
              </button>
            ))}
          </div>
        </fieldset>
        {order && (
          <p role="alert" className="text-sm text-danger">
            The last day can&apos;t be before the first.
          </p>
        )}
        {add.isError && (
          <p role="alert" className="text-sm text-danger">
            {add.error instanceof ApiError && add.error.detail
              ? add.error.detail
              : "Those days weren't saved. Check them and try again."}
          </p>
        )}
        {remove.isError && (
          <p role="alert" className="text-sm text-danger">
            That wasn&apos;t removed. Try again.
          </p>
        )}
        <button
          type="submit"
          disabled={add.isPending || order}
          className="min-h-11 cursor-pointer rounded-md bg-button px-4 text-md font-semibold text-button-foreground disabled:opacity-60"
        >
          {who === myId ? "Mark me away" : "Mark them away"}
        </button>
      </form>
    </section>
  );
}
