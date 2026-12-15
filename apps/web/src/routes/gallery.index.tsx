import { GALLERY_CATEGORIES, type GalleryCategory } from "@tishu/shared";
import { createFileRoute } from "@tanstack/react-router";
import { GalleryIndex } from "@/components/Gallery";

type GallerySearch = { category?: GalleryCategory };

const isCategory = (value: unknown): value is GalleryCategory =>
  typeof value === "string" && (GALLERY_CATEGORIES as readonly string[]).includes(value);

// Step 5.11: public and indexable. Approved templates only.
export const Route = createFileRoute("/gallery/")({
  validateSearch: (search: Record<string, unknown>): GallerySearch =>
    isCategory(search.category) ? { category: search.category } : {},
  component: function GalleryRoute() {
    return <GalleryIndex category={Route.useSearch().category} />;
  },
});
