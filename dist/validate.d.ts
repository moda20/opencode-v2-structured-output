import type { JsonSchema } from "effect";
export declare function isJsonSchema(value: unknown): value is JsonSchema.JsonSchema;
/**
 * Returns a new schema where every property marked `required: true` next to its
 * name/description — a caller convenience, not a JSON Schema keyword — is lifted
 * into the parent's standard `required` array (merged and deduped with any
 * existing one) and reflected in the property's description, so the requirement
 * stays visible to the model and no vendor keyword leaks to providers. The
 * explicitly-optional counterpart `required: false` is stripped the same way.
 * Any other value is left in place to fail loudly at compile time. The input
 * schema is never mutated.
 */
export declare function normalizeSchema(schema: JsonSchema.JsonSchema): JsonSchema.JsonSchema;
/**
 * Full JSON Schema validation of the model's submitted tool input. Returns the
 * list of problems (dotted instance paths, one per ajv error), or undefined when
 * the input is valid. A schema that cannot even be compiled is reported as a
 * problem rather than thrown, keeping the tool's retry contract; its wording
 * tells the model the schema — not the submitted input — is at fault, so it
 * does not keep retrying an unfixable call.
 */
export declare function problemsFor(input: unknown, schema: JsonSchema.JsonSchema | undefined): string[] | undefined;
