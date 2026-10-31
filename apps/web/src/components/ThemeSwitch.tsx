import { cn } from "@/lib/utils";
import { setTheme, THEMES, useTheme } from "@/lib/theme";

const LABELS = { system: "System", light: "Light", dark: "Dark" } as const;

// The Appearance control from Team.dc.html.
export function ThemeSwitch() {
  const current = useTheme();

  return (
    <section className="flex max-w-md flex-col gap-2.5">
      <h2 className="text-sm font-semibold text-muted-foreground">Appearance</h2>
      <div
        role="radiogroup"
        aria-label="Theme"
        className="grid grid-cols-3 gap-1 rounded-md border border-border bg-card p-1"
      >
        {THEMES.map((theme) => (
          <button
            key={theme}
            type="button"
            role="radio"
            aria-checked={current === theme}
            onClick={() => setTheme(theme)}
            className={cn(
              "min-h-11 cursor-pointer rounded-sm text-base font-semibold",
              current === theme ? "bg-muted text-foreground" : "text-muted-foreground",
            )}
          >
            {LABELS[theme]}
          </button>
        ))}
      </div>
    </section>
  );
}
