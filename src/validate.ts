import { Ajv, type ValidateFunction } from "ajv"
import { Ajv2019 } from "ajv/dist/2019.js"
import { Ajv2020 } from "ajv/dist/2020.js"
import addFormats from "ajv-formats"
import type { JsonSchema } from "effect"

export function isJsonSchema(value: unknown): value is JsonSchema.JsonSchema {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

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
export function normalizeSchema(schema: JsonSchema.JsonSchema): JsonSchema.JsonSchema {
  const clone = deepClone(schema) as JsonSchema.JsonSchema
  normalizeNode(clone)
  return clone
}

/**
 * Full JSON Schema validation of the model's submitted tool input. Returns the
 * list of problems (dotted instance paths, one per ajv error), or undefined when
 * the input is valid. A schema that cannot even be compiled is reported as a
 * problem rather than thrown, keeping the tool's retry contract; its wording
 * tells the model the schema — not the submitted input — is at fault, so it
 * does not keep retrying an unfixable call.
 */
export function problemsFor(input: unknown, schema: JsonSchema.JsonSchema | undefined): string[] | undefined {
  if (schema === undefined) return undefined
  let validate: ValidateFunction
  try {
    validate = compiledFor(schema)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return [
      `the output schema for this request is invalid (${reason}); the schema, not the submitted input, is at fault, so retrying with different data will not help`,
    ]
  }
  if (validate(input)) return undefined
  return (validate.errors ?? []).map(renderProblem)
}

function deepClone(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(deepClone)
  if (typeof value === "object" && value !== null) {
    const clone: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) clone[key] = deepClone(entry)
    return clone
  }
  return value
}

// Every keyword whose value is a schema, a list of schemas, or a map of schemas.
// The walk must cover all of them: a `required: true` left behind in any of
// these positions is non-standard, leaks to the model-facing tool schema, and
// makes ajv reject the whole schema at compile time.
const SCHEMA_KEYWORDS = [
  "items",
  "additionalItems",
  "additionalProperties",
  "unevaluatedProperties",
  "unevaluatedItems",
  "propertyNames",
  "not",
  "if",
  "then",
  "else",
  "contains",
]

const SCHEMA_LIST_KEYWORDS = ["anyOf", "allOf", "oneOf", "prefixItems"]

const SCHEMA_MAP_KEYWORDS = ["patternProperties", "definitions", "$defs", "dependencies", "dependentSchemas"]

function normalizeNode(schema: unknown): void {
  if (Array.isArray(schema)) {
    for (const branch of schema) normalizeNode(branch)
    return
  }
  if (typeof schema !== "object" || schema === null) return
  const node = schema as JsonSchema.JsonSchema

  const properties = node.properties
  if (isJsonSchema(properties)) {
    const lifted: string[] = []
    for (const [key, value] of Object.entries(properties)) {
      if (isJsonSchema(value)) {
        if (value.required === true) {
          delete (value as { required?: unknown }).required
          value.description = noteRequired(value.description)
          lifted.push(key)
        } else if (value.required === false) {
          // Stripped like its true counterpart; leaving it behind would make ajv
          // reject the whole schema, since `required` wants an array wherever it
          // is a real keyword.
          delete (value as { required?: unknown }).required
        }
      }
      normalizeNode(value)
    }
    if (lifted.length > 0) node.required = mergeRequired(node.required, lifted)
  }

  for (const keyword of SCHEMA_KEYWORDS) normalizeNode(node[keyword])
  for (const keyword of SCHEMA_LIST_KEYWORDS) {
    if (Array.isArray(node[keyword])) normalizeNode(node[keyword])
  }
  for (const keyword of SCHEMA_MAP_KEYWORDS) {
    const map = node[keyword]
    if (isJsonSchema(map)) for (const value of Object.values(map)) normalizeNode(value)
  }
}

function mergeRequired(existing: unknown, lifted: string[]): string[] {
  const merged: string[] = []
  if (Array.isArray(existing)) {
    for (const key of existing) {
      if (typeof key === "string" && !merged.includes(key)) merged.push(key)
    }
  }
  for (const key of lifted) {
    if (!merged.includes(key)) merged.push(key)
  }
  return merged
}

function noteRequired(description: unknown): string {
  return typeof description === "string" && description !== "" ? `${description} (required)` : "(required)"
}

type Draft = "draft-07" | "draft-2019-09" | "draft-2020-12"

// strict MUST stay off: caller schemas may carry keywords ajv does not know, and
// strict mode throws on those instead of ignoring them.
const instances: Partial<Record<Draft, Ajv | Ajv2019 | Ajv2020>> = {}

function ajvFor(draft: Draft): Ajv | Ajv2019 | Ajv2020 {
  const existing = instances[draft]
  if (existing) return existing
  const options = { allErrors: true, strict: false }
  const instance =
    draft === "draft-2019-09"
      ? new Ajv2019(options)
      : draft === "draft-2020-12"
        ? new Ajv2020(options)
        : new Ajv(options)
  addFormats(instance)
  instances[draft] = instance
  return instance
}

function draftOf(schema: JsonSchema.JsonSchema): Draft {
  const declared = typeof schema.$schema === "string" ? schema.$schema : ""
  if (declared.includes("2019-09")) return "draft-2019-09"
  if (declared.includes("2020-12")) return "draft-2020-12"
  return "draft-07"
}

// Compiling costs 10-25 ms while validating is per tool call, so compiled
// functions are cached per serialized schema and the oldest entries evicted.
const compiled = new Map<string, ValidateFunction>()
const COMPILED_CACHE_MAX = 100

function compiledFor(schema: JsonSchema.JsonSchema): ValidateFunction {
  const key = JSON.stringify(schema)
  const cached = compiled.get(key)
  if (cached) return cached
  const validate = ajvFor(draftOf(schema)).compile(schema)
  compiled.set(key, validate)
  if (compiled.size > COMPILED_CACHE_MAX) {
    const oldest = compiled.keys().next().value
    if (oldest !== undefined) compiled.delete(oldest)
  }
  return validate
}

type RenderedError = {
  instancePath: string
  message?: string
  params?: { additionalProperty?: string; allowedValues?: ReadonlyArray<unknown> }
}

function renderProblem(error: RenderedError): string {
  const extra = typeof error.params?.additionalProperty === "string" ? `.${error.params.additionalProperty}` : ""
  const base = (renderPath(error.instancePath) || "the tool input") + extra
  const allowed = error.params?.allowedValues
  const detail = Array.isArray(allowed) ? `: ${allowed.map((value) => JSON.stringify(value)).join(", ")}` : ""
  return `${base} ${error.message ?? "is invalid"}${detail}`
}

// JSON pointer "/plates/0/price" → dotted "plates[0].price"; the root renders as
// "the tool input" so even pathless errors name the thing the model must fix.
// Pointer escapes are decoded (~1 is "/", ~0 is "~"), and the first segment
// renders without a leading dot so a numeric one (root-level array) keeps its
// bracket instead of losing it to a dot strip.
function renderPath(instancePath: string): string {
  return instancePath
    .split("/")
    .filter(Boolean)
    .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))
    .map((part, index) => (/^\d+$/.test(part) ? `[${part}]` : index === 0 ? part : `.${part}`))
    .join("")
}
