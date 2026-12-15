import { z } from "zod";
import { idSchema } from "./members";

/** Step 5.11: the public template gallery. */
export const GALLERY_CATEGORIES = [
  "onboarding",
  "hiring",
  "operations",
  "product",
  "engineering",
  "marketing",
  "sales",
  "other",
] as const;
export type GalleryCategory = (typeof GALLERY_CATEGORIES)[number];
export const gallerySchemaCategory = z.enum(GALLERY_CATEGORIES);

export const GALLERY_CATEGORY_LABELS: Record<GalleryCategory, string> = {
  onboarding: "Onboarding",
  hiring: "Hiring",
  operations: "Operations",
  product: "Product",
  engineering: "Engineering",
  marketing: "Marketing",
  sales: "Sales",
  other: "Other",
};

/** pending: waiting for an operator. removed: taken down by an operator, or withdrawn by the team. */
export const GALLERY_STATUSES = ["pending", "approved", "rejected", "removed"] as const;
export type GalleryStatus = (typeof GALLERY_STATUSES)[number];

/** Submissions a team may have waiting at once, so a script can't fill the operator's queue. */
export const MAX_PENDING_GALLERY = 10;
export const GALLERY_SUMMARY_MAX = 280;

/** 16 random bytes, base64url: the address of a public template. */
export const galleryPublicIdSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
export const galleryPath = (publicId: string) => `/gallery/${publicId}`;

export const submitGalleryRequestSchema = z.strictObject({
  templateId: idSchema,
  category: gallerySchemaCategory,
  summary: z.string().trim().min(1).max(GALLERY_SUMMARY_MAX),
});
export type SubmitGalleryRequest = z.input<typeof submitGalleryRequestSchema>;

export const galleryStepSchema = z.strictObject({
  dayOffset: z.number().int(),
  title: z.string(),
  description: z.string().nullable(),
  checklist: z.array(z.string()),
  guide: z.strictObject({ title: z.string(), bodyMd: z.string() }).nullable(),
});
export type GalleryStep = z.infer<typeof galleryStepSchema>;

/** Exactly what is public: no ids, no people, no projects, no team. */
export const galleryCopySchema = z.strictObject({
  title: z.string(),
  category: gallerySchemaCategory,
  summary: z.string(),
  kind: z.enum(["template", "playbook"]),
  steps: z.array(galleryStepSchema),
});
export type GalleryCopy = z.infer<typeof galleryCopySchema>;

export const galleryPreviewResponseSchema = z.strictObject({ copy: galleryCopySchema });

export const gallerySubmissionSchema = z.strictObject({
  id: z.string(),
  publicId: z.string(),
  title: z.string(),
  category: gallerySchemaCategory,
  status: z.enum(GALLERY_STATUSES),
  uses: z.number().int(),
  createdAt: z.number().int(),
  reviewedAt: z.number().int().nullable(),
});
export type GallerySubmission = z.infer<typeof gallerySubmissionSchema>;
export const gallerySubmissionsResponseSchema = z.strictObject({
  submissions: z.array(gallerySubmissionSchema),
});
export const submitGalleryResponseSchema = z.strictObject({
  submission: gallerySubmissionSchema,
});

export const galleryListQuerySchema = z.strictObject({
  category: gallerySchemaCategory.optional(),
});
export const galleryListItemSchema = z.strictObject({
  publicId: z.string(),
  title: z.string(),
  category: gallerySchemaCategory,
  summary: z.string(),
  kind: z.enum(["template", "playbook"]),
  steps: z.number().int(),
  uses: z.number().int(),
});
export type GalleryListItem = z.infer<typeof galleryListItemSchema>;
export const galleryListResponseSchema = z.strictObject({
  templates: z.array(galleryListItemSchema),
});
export type GalleryListResponse = z.infer<typeof galleryListResponseSchema>;

export const galleryTemplateResponseSchema = z.strictObject({
  template: galleryCopySchema.extend({ publicId: z.string(), uses: z.number().int() }),
});
export type GalleryTemplateResponse = z.infer<typeof galleryTemplateResponseSchema>;

export const useGalleryResponseSchema = z.strictObject({
  templateId: z.string(),
  /** Guides made in the team library; 0 when the person can't write team guides and the text went into the steps. */
  guides: z.number().int(),
});

export const operatorGalleryQuerySchema = z.strictObject({
  status: z.enum(GALLERY_STATUSES).optional(),
});
export const operatorGalleryItemSchema = z.strictObject({
  id: z.string(),
  publicId: z.string(),
  status: z.enum(GALLERY_STATUSES),
  copy: galleryCopySchema,
  uses: z.number().int(),
  reports: z.number().int(),
  createdAt: z.number().int(),
  reviewedAt: z.number().int().nullable(),
});
export type OperatorGalleryItem = z.infer<typeof operatorGalleryItemSchema>;
export const operatorGalleryResponseSchema = z.strictObject({
  items: z.array(operatorGalleryItemSchema),
});
export const operatorGalleryActionSchema = z.strictObject({
  reason: z.string().trim().max(500).default(""),
});

export type ScrubTerms = {
  people: readonly string[];
  projects: readonly string[];
  team: readonly string[];
};

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One pattern for a list of names, longest first, matched as whole words in any case. */
function namesPattern(names: readonly string[], flags = "giu"): RegExp | null {
  const unique = [...new Set(names.map((n) => n.trim()).filter((n) => n.length >= 3))].sort(
    (a, b) => b.length - a.length,
  );
  if (unique.length === 0) return null;
  return new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${unique.map(escape).join("|")})(?![\\p{L}\\p{N}])`,
    flags,
  );
}

/** Full names and each part of a name: "Asha Rao" also hides a lone "Asha". */
export function personTerms(names: readonly string[]): string[] {
  return names.flatMap((name) => [name, ...name.split(/\s+/)]);
}

/** Words too common to hide when they stand alone in a project or team name. */
const GENERIC_NAME_WORDS = new Set(
  (
    "project projects team teams the and for with from our new old labs lab works work website site app " +
    "apps launch marketing sales hiring onboarding product products design engineering operations ops " +
    "internal inc ltd llc company group studio studios main core beta alpha phase plan"
  ).split(" "),
);

/**
 * The distinctive single words of project and team names: "Project Nightjar" also hides "Nightjar".
 * Matched only as written with a capital, so ordinary lower-case words in a template stay.
 */
export function nameParts(names: readonly string[]): string[] {
  return names
    .flatMap((name) => name.split(/\s+/))
    .filter((part) => part.length >= 4 && !GENERIC_NAME_WORDS.has(part.toLowerCase()))
    .filter((part) => /^\p{Lu}/u.test(part));
}

export type Scrubber = (text: string) => string;

/**
 * Makes the public copy's text: links, emails, phone numbers and @mentions go, and every name of the team's people,
 * projects and the team itself becomes a placeholder. Markdown link text stays (and is scrubbed); its address goes.
 */
export function makeScrubber(terms: ScrubTerms): Scrubber {
  const people = namesPattern(personTerms(terms.people));
  const projects = namesPattern(terms.projects);
  const team = namesPattern(terms.team);
  const teamParts = namesPattern(nameParts(terms.team), "gu");
  const projectParts = namesPattern(nameParts(terms.projects), "gu");
  return (input) => {
    let text = input
      // Images first: their address is the whole point.
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>\s]+@[^>\s]+>/g, "[email]")
      .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu, "[email]")
      .replace(/\b(?:https?:\/\/|www\.)[^\s<>()]*[^\s<>().,;:!?'"]/gi, "[link]")
      .replace(/(?<![\p{L}\p{N}])@[\p{L}\p{N}._-]+/gu, "[person]")
      // Nine digits or more reads as a phone or account number; a date has eight.
      .replace(/\+?\d[\d ().-]{7,}\d/g, (match) =>
        match.replace(/\D/g, "").length >= 9 ? "[number]" : match,
      );
    // Projects before people: a project named after a person is still a project.
    if (team) text = text.replace(team, "[team]");
    if (projects) text = text.replace(projects, "[project]");
    if (teamParts) text = text.replace(teamParts, "[team]");
    if (projectParts) text = text.replace(projectParts, "[project]");
    if (people) text = text.replace(people, "[person]");
    return text;
  };
}
