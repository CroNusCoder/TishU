import {
  GUIDE_BODY_MAX_BYTES,
  guideDetailSchema,
  type GuideSummary,
  listGuidesResponseSchema,
  queryKeys,
} from "@tishu/shared";
import type { QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";

export const guidesQuery = {
  queryKey: queryKeys.guides,
  queryFn: () => api.get(listGuidesResponseSchema, "/api/guides"),
};

export const guideQuery = (id: string) => ({
  queryKey: queryKeys.guide(id),
  queryFn: () => api.get(guideDetailSchema, `/api/guides/${id}`),
});

export function invalidateGuides(queryClient: QueryClient, id?: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.guides }),
    ...(id ? [queryClient.invalidateQueries({ queryKey: queryKeys.guide(id) })] : []),
    // A guide's text shows on tasks too.
    queryClient.invalidateQueries({ queryKey: ["task"] }),
  ]);
}

export type GuideGroup = { key: string; name: string; guides: GuideSummary[] };

/**
 * Guides grouped by project for the library: the team's own guides first, then projects by name. Only guides whose
 * title has every searched word, in any order and case.
 */
export function groupGuides(guides: readonly GuideSummary[], search = ""): GuideGroup[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const groups = new Map<string, GuideGroup>();
  for (const guide of guides) {
    const title = guide.title.toLowerCase();
    if (!words.every((word) => title.includes(word))) continue;
    const key = guide.projectId ?? "team";
    const group = groups.get(key) ?? {
      key,
      name: guide.projectName ?? "Whole team",
      guides: [],
    };
    group.guides.push(guide);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) =>
    a.key === "team" ? -1 : b.key === "team" ? 1 : a.name.localeCompare(b.name),
  );
}

/** A guide's size as people read it: "12 KB of 100 KB". */
export const sizeText = (bytes: number) =>
  `${Math.ceil(bytes / 1024)} KB of ${GUIDE_BODY_MAX_BYTES / 1024} KB`;

/** Guides are read as documents, so headings stand out more than in a comment. */
export const guideProse =
  "gap-3 text-md leading-[1.6] [&_h1]:mt-1 [&_h1]:text-lg [&_h1]:font-bold [&_h2]:mt-1 [&_h2]:text-md [&_h2]:font-bold";
