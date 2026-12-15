// Must stay first: it sets Zod up before any schema below is built.
import "./zod-setup";

export * from "./api";
export * from "./auth";
export * from "./availability";
export * from "./branch-health";
export * from "./checkins";
export * from "./codes";
export * from "./connector";
export * from "./dates";
export * from "./files";
export * from "./guides";
export * from "./handover";
export * from "./members";
export * from "./mentions";
export * from "./notifications";
export * from "./permissions";
export * from "./projects";
export * from "./prompts";
export * from "./push";
export * from "./query-keys";
export * from "./quicksend";
export * from "./review";
export * from "./search";
export * from "./skills";
export * from "./certificates";
export * from "./tasks";
export * from "./team";
export * from "./templates";
export * from "./timezone";
export * from "./waitlist";
export * from "./weekly-review";
export * from "./goals";
export * from "./decisions";
export * from "./rhythm";
export * from "./map-overlays";
export * from "./map-history";
export * from "./live";
export * from "./captures";
export * from "./palette";
export * from "./views";
export * from "./ai";

import { z } from "zod";

export const healthResponseSchema = z.object({ ok: z.literal(true) });
export type HealthResponse = z.infer<typeof healthResponseSchema>;
export * from "./via";
