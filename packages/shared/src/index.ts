export * from "./api";
export * from "./auth";
export * from "./codes";
export * from "./dates";
export * from "./members";
export * from "./query-keys";
export * from "./quicksend";

import { z } from "zod";

export const healthResponseSchema = z.object({ ok: z.literal(true) });
export type HealthResponse = z.infer<typeof healthResponseSchema>;
