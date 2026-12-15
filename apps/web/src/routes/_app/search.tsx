import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Search } from "@/components/Search";

export const Route = createFileRoute("/_app/search")({
  // Step 3.10: the palette's "Search everything for …" opens this with what was typed.
  validateSearch: z.object({ q: z.string().max(100).optional().catch(undefined) }),
  component: function SearchRoute() {
    const { q } = Route.useSearch();
    return <Search key={q ?? ""} initialQuery={q ?? ""} />;
  },
});
