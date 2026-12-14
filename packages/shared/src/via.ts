import { z } from "zod";

/** Marks what someone did through the Claude connector, shown as "via Claude" (step 3.01). */
export const viaSchema = z.enum(["claude"]).nullable();
export type Via = z.infer<typeof viaSchema>;
