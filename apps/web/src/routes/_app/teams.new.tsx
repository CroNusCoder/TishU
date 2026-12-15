import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { CreateTeamForm } from "@/components/CreateTeam";
import { ListSkeleton } from "@/components/Skeleton";
import { myTeamsQuery, SETUP_BLOCK_MESSAGES } from "@/lib/teams";

/** Step 5.01: a signed-in person starts another team. This device moves to it; the others stay where they are. */
function NewTeam() {
  const teams = useQuery(myTeamsQuery);
  const router = useRouter();
  return (
    <div className="mx-auto flex w-full max-w-[480px] flex-col gap-5 px-5 pt-6 pb-10 md:px-8 md:pt-7">
      <div className="flex flex-col gap-1.5">
        <h1 className="text-title font-bold tracking-[-0.02em]">Start a team</h1>
        <p className="text-md leading-normal text-muted-foreground">
          A team of its own, with its own people and work. You stay on your other teams.
        </p>
      </div>
      {teams.isPending && <ListSkeleton />}
      {teams.data?.canCreate && (
        <CreateTeamForm via="signed_in" onCancel={() => router.history.back()} />
      )}
      {teams.data && !teams.data.canCreate && (
        <div className="flex flex-col gap-3">
          <p className="text-md leading-normal">
            {teams.data.blocked
              ? SETUP_BLOCK_MESSAGES[teams.data.blocked]
              : "You can't start a team right now."}
          </p>
          <Link to="/team" className="text-md font-semibold">
            Back to Team
          </Link>
        </div>
      )}
    </div>
  );
}

export const Route = createFileRoute("/_app/teams/new")({ component: NewTeam });
