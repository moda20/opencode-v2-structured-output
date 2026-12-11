import { Plugin } from "@opencode/plugin";
export { normalizeSchema, problemsFor } from "./validate.js";
export declare const TOOL_NAME = "structured_output_submit";
export declare const METADATA_KEY = "outputSchema";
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
export declare const structuredOutput: Plugin.Plugin;
export default structuredOutput;
