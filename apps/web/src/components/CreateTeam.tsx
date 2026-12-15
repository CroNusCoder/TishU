import { TEAM_NAME_MAX } from "@tishu/shared";
import { useState } from "react";
import { ErrorNote } from "@/components/ErrorNote";
import {
  type CreateTeamFields,
  deviceTimeZone,
  suggestFromName,
  timeZoneOptions,
  useCreateTeam,
} from "@/lib/teams";

const fieldLabel = "text-sm font-semibold text-muted-foreground";
const textInput =
  "h-12 w-full rounded-md border border-border bg-card px-3.5 text-md text-foreground";
const hint = "text-sm leading-normal text-muted-foreground";

/**
 * Step 5.01: a new team's name, address, timezone and task prefix. The address and prefix follow the name until
 * someone types in them. The server checks every field again, and whether the address is free.
 */
export function CreateTeamForm({
  via,
  onCancel,
}: {
  via: "setup" | "signed_in";
  onCancel?: () => void;
}) {
  const create = useCreateTeam(via);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState<string | null>(null);
  const [taskPrefix, setTaskPrefix] = useState<string | null>(null);
  const [timezone, setTimezone] = useState(() => deviceTimeZone());
  const [zones] = useState(() => timeZoneOptions(timezone));
  const suggested = suggestFromName(name);
  const fields: CreateTeamFields = {
    name: name.trim(),
    slug: slug ?? suggested.slug,
    timezone,
    taskPrefix: taskPrefix ?? suggested.taskPrefix,
  };

  return (
    <form
      aria-label="Start a team"
      onSubmit={(event) => {
        event.preventDefault();
        if (!create.isPending) create.mutate(fields);
      }}
      className="flex flex-col gap-[18px]"
    >
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Team name</span>
        <input
          required
          maxLength={TEAM_NAME_MAX}
          autoComplete="organization"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className={textInput}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Team address</span>
        <input
          required
          minLength={3}
          maxLength={40}
          pattern="[a-z0-9]+(-[a-z0-9]+)*"
          autoCapitalize="none"
          spellCheck={false}
          value={fields.slug}
          onChange={(e) => setSlug(e.target.value.toLowerCase())}
          className={textInput}
        />
        <span className={hint}>
          Small letters, digits and dashes. Your team’s own name in TishU.
        </span>
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Task prefix</span>
        <input
          required
          pattern="[A-Z]{2,4}"
          maxLength={4}
          autoCapitalize="characters"
          spellCheck={false}
          value={fields.taskPrefix}
          onChange={(e) => setTaskPrefix(e.target.value.toUpperCase())}
          className={textInput}
        />
        <span className={hint}>
          Two to four capitals before each task’s number, as in {fields.taskPrefix || "ABC"}-1.
        </span>
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Timezone</span>
        <select
          value={timezone}
          onChange={(e) => setTimezone(e.target.value)}
          className={textInput}
        >
          {zones.map((zone) => (
            <option key={zone} value={zone}>
              {zone.replaceAll("_", " ")}
            </option>
          ))}
        </select>
        <span className={hint}>Days, deadlines and check-ins follow it.</span>
      </label>
      {create.isError && (
        <ErrorNote error={create.error} fallback="Couldn't start the team. Try again." />
      )}
      <div className="flex gap-2.5">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="flex min-h-[54px] flex-1 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-[16px] font-semibold"
          >
            Cancel
          </button>
        )}
        <button
          type="submit"
          disabled={create.isPending || create.isSuccess}
          className="flex min-h-[54px] flex-1 cursor-pointer items-center justify-center rounded-lg bg-button text-[16px] font-semibold text-button-foreground hover:bg-button-hover disabled:cursor-default disabled:opacity-60"
        >
          {create.isPending || create.isSuccess ? "Starting…" : "Start the team"}
        </button>
      </div>
      <p className={hint}>
        You’ll be its owner. It starts with a sample project, guide and task you can delete.
      </p>
    </form>
  );
}
