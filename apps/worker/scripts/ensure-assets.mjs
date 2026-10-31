// Wrangler refuses to start when the assets directory is missing, even for API-only work.
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

mkdirSync(fileURLToPath(import.meta.resolve("../../web/dist")), { recursive: true });
