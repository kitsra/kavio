import type { JsonSchema } from "../types.js";

const GEMINI_UNSUPPORTED_KEYS = new Set(["$schema", "$id", "additionalProperties"]);

/** Strip JSON Schema keys that Gemini's function-declaration subset rejects. */
export function stripForGemini(schema: JsonSchema): JsonSchema {
  // The function declaration subset uses a flat argument object. The
  // handlers still enforce the mutually exclusive variants at dispatch.
  const { if: condition, then: consequent, else: alternative, ...flat } = schema;
  return strip(flat) as JsonSchema;
}

function strip(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(strip);
  }
  if (value !== null && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      if (GEMINI_UNSUPPORTED_KEYS.has(key)) {
        continue;
      }
      output[key] = strip(nested);
    }
    return output;
  }
  return value;
}
