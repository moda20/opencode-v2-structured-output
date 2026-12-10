import { describe, expect, test } from "bun:test"
import { normalizeSchema, problemsFor } from "../src/index.js"

// Realistic extraction schema: one array-form required at the top level,
// everything else marked per-attribute.
const menuSchema = {
  type: "object",
  properties: {
    summary: { type: "string", description: "One-line summary of the menu", required: true },
    plates: {
      type: "array",
      description: "The main plates",
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: "Plate name", required: true },
          price: { type: "string", description: "Price as written in the post, e.g. '27 €'" },
          isSide: { type: "boolean", description: "True for side dishes rather than main plates" },
        },
      },
    },
    services: {
      type: "array",
      description: "Services offered alongside the food",
      items: {
        type: "object",
        properties: { name: { type: "string", description: "Service name", required: true } },
      },
    },
  },
  required: ["plates", "services"],
}

const normalizedMenu = normalizeSchema(menuSchema)

const validMenu = {
  summary: "Menu with 3 plates and delivery",
  plates: [
    { name: "Spaghettis fruits de mer", price: "27 €", isSide: false },
    { name: "Brik à l'œuf", price: "3 €" },
  ],
  services: [{ name: "delivery" }],
}

const invalidMenu = {
  summary: "Menu",
  plates: [
    { name: "Spaghettis fruits de mer", price: 27, isSide: "no" },
    { price: "3 €" },
  ],
}

const node = (value: unknown) => value as Record<string, unknown>

function deepFreeze(value: unknown): unknown {
  if (typeof value === "object" && value !== null) {
    for (const entry of Object.values(value)) deepFreeze(entry)
    Object.freeze(value)
  }
  return value
}

describe("normalizeSchema", () => {
  test("lifts per-attribute required into the parent array and notes it in the description", () => {
    const schema = {
      type: "object",
      properties: {
        name: { type: "string", required: true },
        note: { type: "string" },
      },
    }
    const normalized = normalizeSchema(schema)

    expect(normalized.required).toEqual(["name"])
    expect(node(node(normalized.properties)).name).toEqual({ type: "string", description: "(required)" })
    expect(node(node(normalized.properties)).note).toEqual({ type: "string" })
  })

  test("appends ' (required)' to an existing description", () => {
    const normalized = normalizeSchema({
      type: "object",
      properties: { name: { type: "string", description: "The plate name", required: true } },
    })
    expect(node(node(normalized.properties)).name.description).toBe("The plate name (required)")
  })

  test("merges and dedupes with an existing required array, order preserved", () => {
    const normalized = normalizeSchema({
      type: "object",
      properties: {
        summary: { type: "string", required: true },
        plates: { type: "array", required: true },
        note: { type: "string" },
      },
      required: ["plates"],
    })

    expect(normalized.required).toEqual(["plates", "summary"])
  })

  test("strips required: false as the explicitly-optional marker, leaves junk values alone", () => {
    const schema = {
      type: "object",
      properties: {
        a: { type: "string", required: false },
        b: { type: "string", required: "yes" },
      },
    }
    const normalized = normalizeSchema(schema)

    expect(normalized.required).toBeUndefined()
    expect(node(node(normalized.properties)).a).toEqual({ type: "string" })
    expect(node(node(normalized.properties)).b).toEqual({ type: "string", required: "yes" })
  })

  test("a false marker compiles: missing optional key passes, missing required key fails", () => {
    const schema = normalizeSchema({
      type: "object",
      properties: {
        answer: { type: "string", required: true },
        note: { type: "string", required: false },
      },
    })

    expect(problemsFor({ answer: "42" }, schema)).toBeUndefined()
    expect(problemsFor({ answer: "42", note: "hi" }, schema)).toBeUndefined()
    expect(problemsFor({ note: "hi" }, schema)).toEqual(["the tool input must have required property 'answer'"])
  })

  test("recurses into nested object properties via items", () => {
    const normalized = normalizeSchema({
      type: "object",
      properties: {
        plates: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string", required: true },
              nested: {
                type: "object",
                properties: { deep: { type: "string", required: true } },
              },
            },
          },
        },
      },
    })

    const plateItem = node(node(node(normalized.properties)).plates).items
    expect(node(plateItem).required).toEqual(["name"])
    const nested = node(node(node(plateItem).properties)).nested
    expect(node(nested).required).toEqual(["deep"])
  })

  test("recurses into anyOf, allOf, oneOf, prefixItems and additionalItems", () => {
    const normalized = normalizeSchema({
      type: "object",
      properties: {
        a: { anyOf: [{ type: "object", properties: { x: { type: "string", required: true } } }] },
        b: { allOf: [{ type: "object", properties: { y: { type: "string", required: true } } }] },
        c: { oneOf: [{ type: "object", properties: { z: { type: "string", required: true } } }] },
        d: { prefixItems: [{ type: "object", properties: { w: { type: "string", required: true } } }] },
        e: { additionalItems: { type: "object", properties: { v: { type: "string", required: true } } } },
      },
    })
    const properties = node(normalized.properties)

    expect(node(node(node(properties.a).anyOf)[0]).required).toEqual(["x"])
    expect(node(node(node(properties.b).allOf)[0]).required).toEqual(["y"])
    expect(node(node(node(properties.c).oneOf)[0]).required).toEqual(["z"])
    expect(node(node(properties.d).prefixItems)[0].required).toEqual(["w"])
    expect(node(node(properties.e).additionalItems).required).toEqual(["v"])
  })

  test("recurses into an object-valued additionalProperties schema", () => {
    const normalized = normalizeSchema({
      type: "object",
      additionalProperties: {
        type: "object",
        properties: { label: { type: "string", required: true } },
      },
    })

    expect(node(node(normalized.additionalProperties)).required).toEqual(["label"])
  })

  test("recurses into patternProperties and leaves no inline required behind", () => {
    const normalized = normalizeSchema({
      type: "object",
      patternProperties: { "^x-": { type: "object", properties: { label: { type: "string", required: true } } } },
    })

    expect(node(node(normalized.patternProperties))["^x-"].required).toEqual(["label"])
    expect(JSON.stringify(normalized)).not.toContain('"required":true')
  })

  test("recurses into not, if/then/else and contains subschemas", () => {
    const normalized = normalizeSchema({
      type: "object",
      properties: {
        a: { not: { type: "object", properties: { x: { type: "string", required: true } } } },
        b: {
          if: { properties: { y: { type: "string", required: true } } },
          then: { properties: { z: { type: "string", required: true } } },
          else: { properties: { w: { type: "string", required: true } } },
        },
        c: { contains: { type: "object", properties: { v: { type: "string", required: true } } } },
      },
    })
    const properties = node(normalized.properties)

    expect(node(node(properties.a).not).required).toEqual(["x"])
    expect(node(node(properties.b).if).required).toEqual(["y"])
    expect(node(node(properties.b).then).required).toEqual(["z"])
    expect(node(node(properties.b).else).required).toEqual(["w"])
    expect(node(node(properties.c).contains).required).toEqual(["v"])
  })

  test("does not mutate the input schema", () => {
    const schema = {
      type: "object",
      properties: { name: { type: "string", description: "The name", required: true } },
      required: [],
    }
    const snapshot = JSON.parse(JSON.stringify(schema))
    deepFreeze(schema)

    const normalized = normalizeSchema(schema)

    expect(normalized).not.toBe(schema)
    expect(schema).toEqual(snapshot)
    expect(normalized.required).toEqual(["name"])
  })

  test("normalizing an already-standard schema is a no-op value-wise", () => {
    const standard = {
      type: "object",
      properties: {
        summary: { type: "string", description: "A summary" },
        plates: {
          type: "array",
          items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
        },
      },
      required: ["summary", "plates"],
      additionalProperties: false,
    }

    expect(normalizeSchema(standard)).toEqual(standard)
    expect(normalizeSchema(standard)).not.toBe(standard)
  })

  test("normalizing twice yields equal values", () => {
    expect(normalizeSchema(menuSchema)).toEqual(normalizedMenu)
  })
})

describe("problemsFor", () => {
  test("accepts a valid nested menu payload", () => {
    expect(problemsFor(validMenu, normalizedMenu)).toBeUndefined()
  })

  test("reports every violation with dotted instance paths", () => {
    const problems = problemsFor(invalidMenu, normalizedMenu)

    expect(problems).toContain("plates[0].price must be string")
    expect(problems).toContain("plates[0].isSide must be boolean")
    expect(problems).toContain("plates[1] must have required property 'name'")
    expect(problems).toContain("the tool input must have required property 'services'")
  })

  test("a schema using only per-attribute required rejects a payload missing the property", () => {
    const schema = normalizeSchema({
      type: "object",
      properties: { answer: { type: "string", required: true } },
    })

    expect(problemsFor({ answer: "42" }, schema)).toBeUndefined()
    expect(problemsFor({}, schema)).toEqual(["the tool input must have required property 'answer'"])
  })

  test("enum violations name the allowed values", () => {
    const schema = {
      type: "object",
      properties: { status: { enum: ["open", "closed"] } },
      required: ["status"],
    }
    const problems = problemsFor({ status: "maybe" }, schema)?.join("; ")

    expect(problems).toContain("must be equal to one of the allowed values")
    expect(problems).toContain('"open"')
    expect(problems).toContain('"closed"')
  })

  test("additionalProperties violations name the extra property", () => {
    const schema = {
      type: "object",
      properties: { a: { type: "string" } },
      additionalProperties: false,
    }
    const problems = problemsFor({ a: "x", extra: 1 }, schema)?.join("; ")

    expect(problems).toContain("the tool input.extra")
    expect(problems).toContain("must NOT have additional properties")
  })

  test("normalizes and validates a $ref into definitions (draft-07)", () => {
    const schema = normalizeSchema({
      type: "object",
      properties: { item: { $ref: "#/definitions/thing" } },
      required: ["item"],
      definitions: { thing: { type: "object", properties: { name: { type: "string", required: true } } } },
    })

    expect(node(node(schema.definitions).thing).required).toEqual(["name"])
    expect(problemsFor({ item: { name: "croissant" } }, schema)).toBeUndefined()
    expect(problemsFor({ item: {} }, schema)).toEqual(["item must have required property 'name'"])
  })

  test("normalizes and validates a $ref into $defs (2020-12)", () => {
    const schema = normalizeSchema({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: { item: { $ref: "#/$defs/thing" } },
      required: ["item"],
      $defs: { thing: { type: "object", properties: { name: { type: "string", required: true } } } },
    })

    expect(node(node(schema.$defs).thing).required).toEqual(["name"])
    expect(problemsFor({ item: { name: "croissant" } }, schema)).toBeUndefined()
    expect(problemsFor({ item: {} }, schema)).toEqual(["item must have required property 'name'"])
  })

  test("renders paths for root-level array schemas without losing brackets", () => {
    const arraySchema = { type: "array", items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } }

    expect(problemsFor([{}], arraySchema)).toEqual(["[0] must have required property 'name'"])
    expect(problemsFor([0], { type: "array", items: { type: "string" } })).toEqual(["[0] must be string"])
  })

  test("decodes JSON-pointer escapes in property names containing / and ~", () => {
    const schema = {
      type: "object",
      properties: {
        "a/b": { type: "string" },
        "a~b": { type: "string" },
      },
      required: ["a/b", "a~b"],
    }

    expect(problemsFor({ "a/b": 1, "a~b": 2 }, schema)).toEqual(["a/b must be string", "a~b must be string"])
  })

  test("routes schemas by $schema across drafts", () => {
    for (const $schema of [
      "https://json-schema.org/draft/2020-12/schema",
      "https://json-schema.org/draft/2019-09/schema",
    ]) {
      const schema = normalizeSchema({
        $schema,
        type: "object",
        properties: { answer: { type: "string", required: true } },
      })

      expect(problemsFor({ answer: "ok" }, schema)).toBeUndefined()
      expect(problemsFor({}, schema)).toEqual(["the tool input must have required property 'answer'"])
    }
  })

  test("reports a problem instead of throwing when the schema cannot compile", () => {
    const problems = problemsFor({}, { $ref: "#/definitions/missing" })

    expect(Array.isArray(problems)).toBe(true)
    expect(problems?.length).toBeGreaterThan(0)
    expect(problems?.join("; ")).toContain("the output schema for this request is invalid")
    expect(problems?.join("; ")).toContain("not the submitted input, is at fault")
  })

  test("accepts any input when no schema is armed", () => {
    expect(problemsFor("junk", undefined)).toBeUndefined()
    expect(problemsFor(null, undefined)).toBeUndefined()
  })

  test("junk inputs report problems without unexpected exceptions", () => {
    const circular: Record<string, unknown> = {}
    circular.self = circular
    let deeplyNested: unknown = { leaf: true }
    for (let i = 0; i < 50; i++) deeplyNested = { child: deeplyNested }

    const junkInputs: unknown[] = [
      undefined,
      null,
      true,
      false,
      0,
      -1,
      1.5,
      NaN,
      Infinity,
      -Infinity,
      "",
      "x",
      "42",
      "null",
      [],
      [[]],
      [1, 2, 3],
      [null, undefined],
      {},
      { a: 1 },
      { summary: 5 },
      { plates: "nope" },
      { plates: [{}, {}] },
      { plates: [{ name: "x", price: 3 }] },
      new Date(0),
      new Map([[1, 2]]),
      circular,
      deeplyNested,
    ]

    for (const junk of junkInputs) {
      const problems = problemsFor(junk, normalizedMenu)
      expect(Array.isArray(problems)).toBe(true)
      expect(problems?.length).toBeGreaterThan(0)
    }
  })

  test("repeated calls with the same schema stay consistent", () => {
    for (let i = 0; i < 3; i++) {
      expect(problemsFor(validMenu, normalizedMenu)).toBeUndefined()
      expect(problemsFor(invalidMenu, normalizedMenu)).toEqual(problemsFor(invalidMenu, normalizedMenu))
    }
  })
})
