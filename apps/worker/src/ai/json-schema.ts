import { z } from "zod";

/**
 * Turns a feature's Zod schema into the JSON Schema that structured outputs accept.
 *
 * Structured outputs reject some keywords Zod writes (string and array lengths, number ranges, patterns) and need
 * `additionalProperties: false` on every object. Those limits are dropped here and still enforced afterwards, because
 * the client checks every answer against the Zod schema itself.
 */

const DROPPED = new Set([
  "$schema",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minItems",
  "maxItems",
  "uniqueItems",
  "pattern",
  "format",
  "default",
]);

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function clean(node: Json): Json {
  if (Array.isArray(node)) return node.map(clean);
  if (node === null || typeof node !== "object") return node;
  const out: { [key: string]: Json } = {};
  for (const [key, value] of Object.entries(node)) {
    if (DROPPED.has(key)) continue;
    out[key] = clean(value);
  }
  if (
    out.type === "object" ||
    (Array.isArray(out.type) && out.type.includes("object")) ||
    "properties" in out
  ) {
    out.additionalProperties = false;
  }
  return out;
}

const cache = new WeakMap<z.ZodType, Json>();

export function jsonSchemaFor(schema: z.ZodType): Json {
  const cached = cache.get(schema);
  if (cached) return cached;
  const result = clean(z.toJSONSchema(schema, { io: "output", unrepresentable: "throw" }) as Json);
  cache.set(schema, result);
  return result;
}
