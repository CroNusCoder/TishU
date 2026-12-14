import { z } from "zod";
import { taskStatusSchema } from "./tasks";

/**
 * Step 3.10: the command palette. Typing in it asks the API for a few of each kind of thing the member may open:
 * tasks (a key such as KOV-42 goes straight to its task), projects, people and guides. Commands such as "New task"
 * live in the app; they need no request.
 */

/** Results of each kind. The palette shows a short list to move through with the arrow keys. */
export const PALETTE_LIMIT = 5;

export const paletteQuerySchema = z.object({ q: z.string().trim().min(1).max(100) }).strict();

export const paletteResponseSchema = z.object({
  /** A task key typed on its own, for a task they may open. */
  jump: z.object({ id: z.string(), key: z.string(), title: z.string() }).nullable(),
  tasks: z.array(
    z.object({
      id: z.string(),
      key: z.string(),
      title: z.string(),
      status: taskStatusSchema,
      projectName: z.string(),
    }),
  ),
  projects: z.array(z.object({ id: z.string(), name: z.string() })),
  /** People on the team. Empty for guests, who see only what they're given. */
  people: z.array(z.object({ id: z.string(), name: z.string() })),
  guides: z.array(
    z.object({ id: z.string(), title: z.string(), projectName: z.string().nullable() }),
  ),
});
export type PaletteResponse = z.infer<typeof paletteResponseSchema>;

/** Names that contain what was typed, ignoring case. `%` and `_` are escaped so they match only themselves. */
export function likePattern(text: string) {
  return `%${text.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
