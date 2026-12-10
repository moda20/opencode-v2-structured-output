import { Plugin } from "@opencode/plugin"
import type { JsonSchema } from "effect"
import { isJsonSchema, normalizeSchema, problemsFor } from "./validate.js"

export { normalizeSchema, problemsFor } from "./validate.js"

export const TOOL_NAME = "structured_output_submit"
export const METADATA_KEY = "outputSchema"

/**
 * V1-style per-prompt structured output, rebuilt as a V2 server plugin.
 *
 * The caller attaches the wanted shape to the prompt's metadata (metadata is stored
 * on the message and never sent to the model, but plugins can read it):
 *
 *   await client.session.prompt({
 *     sessionID,
 *     text: "Extract the menu from this post: ...",
 *     metadata: { outputSchema: { type: "object", properties: { ... }, required: [...] } },
 *   })
 *
 * On every model call of that session the plugin then:
 *   1. arms a tool whose input IS the caller's schema, and
 *   2. instructs the model, via the system prompt, to answer by calling that tool.
 *
 * The schema may mark properties required inline — `{ type: "string", required: true }`
 * next to the description — instead of (or in addition to) the standard `required`
 * array; normalizeSchema lifts that flag into the array and notes it in the
 * description, so the model only ever sees standard JSON Schema. Validation is
 * full-depth too (ajv, draft-07/2019-09/2020-12 chosen by $schema, formats
 * included) — see validate.ts.
 *
 * The tool's execute validates the submitted input against that schema and throws a
 * descriptive error listing every mismatch — the error goes back to the model as a
 * failed tool call it can retry, which is the enforcement the permissive registered
 * schema cannot provide. The accepted input is stored as the tool call's input on
 * the assistant message, where the client reads it after the run finishes:
 *
 *   const page = await client.message.list({ sessionID, type: "assistant" })
 *   for (const message of page.data) {
 *     for (const part of message.content) {
 *       if (part.type === "tool" && part.name === TOOL_NAME && part.state.status === "completed") {
 *         const data = part.state.input
 *       }
 *     }
 *   }
 *
 * Only the NEWEST user message decides whether the tool is armed, so a later prompt
 * without an outputSchema disarms it (V1's per-prompt semantics). Constraint
 * inherited from V2: plugins cannot force toolChoice, so the model is instructed
 * rather than compelled; the client falls back to parsing text if needed.
 */
export const structuredOutput = Plugin.define({
  id: "structured-output",
  setup: async (ctx) => {
    const toolRegistration = await ctx.tool.transform((editor) => {
      editor.add({
        name: TOOL_NAME,
        description:
          "Submit the structured answer for the current task. Call it exactly once, with the complete data as the tool input.",
        // Permissive on purpose: the per-request schema is swapped in by the context
        // hook for the model to see, and the execute below enforces it. The runtime
        // validates tool input against this registered schema, which must accept
        // whatever the caller's schema asks for.
        input: {},
        execute: async (input, context) => {
          const messages = await ctx.session.context({ sessionID: context.sessionID })
          const schema = schemaFromStoredMessages(messages)
          const problems = problemsFor(input, schema)
          if (problems) {
            throw new Error(
              `Invalid structured output (${problems.join("; ")}). Pass the data object itself as the tool input, matching the schema exactly.`,
            )
          }
          return { content: "Structured answer recorded." }
        },
      })
    })

    // "context" fires for every model call of the agent loop (session.prompt runs),
    // including tool continuations; "generate" would only fire for transient
    // session.generate calls.
    const contextHook = await ctx.session.hook("context", (session) => {
      const schema = latestOutputSchema(session.messages)

      if (!schema) {
        // The newest user message carries no schema: disarm and stay out of the way.
        delete session.tools[TOOL_NAME]
        return
      }

      session.tools[TOOL_NAME] = {
        description: "Submit the structured answer. The tool input must match this schema exactly.",
        input: schema,
      }

      session.system.push({
        type: "text",
        text:
          `This request requires a structured answer. When you have the answer, call the tool "${TOOL_NAME}" ` +
          "exactly once with the complete data as the tool input: the data object itself, never wrapped in another " +
          "object, never stringified. The tool input must strictly conform to this JSON Schema:\n" +
          JSON.stringify(schema) +
          "\nA failed call reports what was wrong, and you may retry with corrected input. Do not write the answer as plain text.",
      })
    })

    return async () => {
      await toolRegistration.dispose()
      await contextHook.dispose()
    }
  },
})

// The host's plugin loader requires a default definition; the release shim
// re-exports the same default, so both shapes load identically.
export default structuredOutput

// The newest user message decides: a valid outputSchema arms the tool, anything else
// (missing key, non-schema value) disarms it for the rest of the session's run. The
// schema is normalized on the way out, so the model-facing tool schema and the
// validator both see standard JSON Schema.
function latestOutputSchema(
  messages: ReadonlyArray<{ role: string; metadata?: Record<string, unknown> }>,
): JsonSchema.JsonSchema | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== "user") continue
    const schema = messages[i].metadata?.[METADATA_KEY]
    return isJsonSchema(schema) ? normalizeSchema(schema) : undefined
  }
  return undefined
}

// Same lookup on stored session messages, where user messages are typed, not roled.
function schemaFromStoredMessages(
  messages: ReadonlyArray<{ type?: string; metadata?: Record<string, unknown> }>,
): JsonSchema.JsonSchema | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].type !== "user") continue
    const schema = messages[i].metadata?.[METADATA_KEY]
    return isJsonSchema(schema) ? normalizeSchema(schema) : undefined
  }
  return undefined
}
