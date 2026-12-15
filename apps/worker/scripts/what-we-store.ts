// Step 5.06: writes the "What we store" page's content from the schema. Run after changing the schema or a note:
//   pnpm --filter @tishu/worker what-we-store
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { whatWeStoreFile } from "../src/data/what-we-store";

const target = fileURLToPath(
  new URL("../../web/src/generated/what-we-store.json", import.meta.url),
);
writeFileSync(target, whatWeStoreFile());
console.log(`Wrote ${target}`);
