// The parts of the load test that don't touch the network, so they can have tests of their own.

export type Sample = { label: string; status: number; ms: number };
export type SummaryRow = {
  label: string;
  count: number;
  failures: number;
  p50: number;
  p95: number;
  max: number;
};

// tech-plan §11: staging and production share 100,000 requests a day.
export const REQUEST_CAP = 10_000;

/** Only ever staging or this machine. A wrong address must not be able to load production. */
export function isAllowedTarget(url: string) {
  const { hostname } = new URL(url);
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    /^tishu-staging\.[a-z0-9-]+\.workers\.dev$/.test(hostname)
  );
}

function percentile(sorted: number[], share: number) {
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? 0;
}

/** One row per endpoint, slowest first. */
export function summarise(samples: Sample[]): SummaryRow[] {
  const byLabel = new Map<string, Sample[]>();
  for (const sample of samples) {
    byLabel.set(sample.label, [...(byLabel.get(sample.label) ?? []), sample]);
  }
  return [...byLabel]
    .map(([label, group]) => {
      const times = group.map((sample) => sample.ms).sort((a, b) => a - b);
      return {
        label,
        count: group.length,
        failures: group.filter((sample) => sample.status < 200 || sample.status >= 400).length,
        p50: Math.round(percentile(times, 0.5)),
        p95: Math.round(percentile(times, 0.95)),
        max: Math.round(times.at(-1) ?? 0),
      };
    })
    .sort((a, b) => b.p95 - a.p95);
}

/** Reads one value from a .dev.vars file's text. */
export function readDevVar(text: string, name: string) {
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith(`${name}=`)) {
      return line
        .slice(name.length + 1)
        .trim()
        .replace(/^"(.*)"$/, "$1");
    }
  }
  return undefined;
}
