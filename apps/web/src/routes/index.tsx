import { healthResponseSchema } from "@tishu/shared";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";

async function fetchHealth() {
  const res = await fetch("/api/health");
  if (!res.ok) throw new Error(`Health check failed: ${res.status}`);
  return healthResponseSchema.parse(await res.json());
}

function HealthPage() {
  const health = useQuery({ queryKey: ["health"], queryFn: fetchHealth });

  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 p-4">
      <h1 className="text-2xl font-semibold">TishU</h1>
      <p data-testid="health">
        {health.isPending && "Checking the API…"}
        {health.isError && "API unreachable"}
        {health.data && `API ok: ${String(health.data.ok)}`}
      </p>
      <Button onClick={() => void health.refetch()}>Check again</Button>
    </main>
  );
}

export const Route = createFileRoute("/")({ component: HealthPage });
