# opencode-v2-structured-output

Per-prompt structured output for OpenCode **v2**. The v2 API has no
`format: { type: "json_schema" }` on the prompt, and maintainers say a plugin
cannot re-add that field. This plugin routes around the limit with the surfaces
a plugin does have: per-request tool definitions, the system prompt, and
readable prompt metadata.

## Install

Add one of these to your `opencode.json(c)` `plugins` array. The server installs
the plugin straight from GitHub on startup, no npm publish involved. The
recommended specs install a **tag**: each `v<version>` tag carries a
self-contained bundle (`server.js` + `dist/index.js` with ajv inlined), so there
is no registry round-trip at load time:

```jsonc
{ "plugins": ["github:moda20/opencode-v2-structured-output#v1.0.0"] }        // pinned tag, stays until updated
{ "plugins": ["github:moda20/opencode-v2-structured-output#semver:^1.0.0"] } // follows 1.x tags, auto-updates
```

Or via the CLI, which installs and writes the global config:

```sh
opencode plugin add 'github:moda20/opencode-v2-structured-output#v1.0.0'
```

The branch specs work too and are fully supported:

```jsonc
{ "plugins": ["github:moda20/opencode-v2-structured-output"] }        // default branch once: raw TS source
{ "plugins": ["github:moda20/opencode-v2-structured-output#master"] } // tracks the branch, auto-updates
```

They install the raw TypeScript source of `master`, with `ajv` and
`ajv-formats` resolved from the npm registry at install time: the same code, the
same behavior, and the shape the official OpenCode plugins ship. Behavior per
spec: a bare repo installs the default branch once and stays; `#v1.0.0` pins a
tag (`opencode plugin check` reports newer tags, `opencode plugin update`
installs them); `#semver:^1.0.0` and `#master` follow, OpenCode re-checks on
startup and every 24 hours, installs newer versions, and reloads in place.
GitHub **release assets are for humans only**: OpenCode cannot install tarballs,
only git refs.

Or skip GitHub entirely with a local path; the source checkout works as-is (see
[CONTRIBUTING.md](CONTRIBUTING.md)):

```json
{ "plugins": ["/path/to/opencode-v2-structured-output"] }
```

## How it works

```mermaid
sequenceDiagram
    participant C as Caller
    participant S as OpenCode server
    participant P as Plugin
    participant M as Model

    C->>S: prompt with metadata.outputSchema
    Note over S,P: the context hook fires on every model call
    P->>P: normalize the schema and lift inline required flags
    P->>P: arm structured_output_submit and add the system instruction
    S->>M: request with the schema as the tool definition
    M->>S: tool call with schema-shaped data
    S->>P: execute the tool
    alt ajv validation fails
        P-->>S: error report
        S-->>M: failed call, retry
        M->>S: corrected call
        S->>P: execute the tool
    else validation passes
        P-->>S: answer recorded
    end
    S-->>C: run finishes
    C->>S: message.list
    S-->>C: structured JSON as the tool part input
```

- The prompt's `metadata` carries the schema: stored on the message, never sent
  to the model, readable by plugins.
- The per-request tool definition the model sees **is** the caller's schema, so
  providers shape the tool arguments to match.
- A prompt without `metadata.outputSchema` disarms the tool for that request.

## Marking properties required: array or inline

The standard form always works:

```js
{ type: "object", properties: { ... }, required: ["summary", "plates"] }
```

You can also mark a property required right where you describe it:

```js
{
  type: "object",
  properties: {
    summary: { type: "string", description: "One-line summary of the menu", required: true },
    plates: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: "Plate name", required: true },
          price: { type: "string" },
        },
      },
    },
  },
  required: ["plates"], // both forms merge (deduped, array entries first)
}
```

`required: true` is a caller convenience, not a JSON Schema keyword. The plugin
lifts it into the parent's `required` array, merged and deduped with any
existing one, and appends `" (required)"` to the property's description so the
model sees the requirement next to the name. The lift runs at every nesting
position: `items`, `prefixItems`, `additionalProperties`, `patternProperties`,
`$defs`, `definitions`, `not`, `if`, `then`, `else`, `contains`, and the
`anyOf`, `allOf`, `oneOf` branches. Only booleans are touched: `true` is lifted,
`false` is stripped, and any other value is left in place to fail loudly at
compile time. The schema the model sees stays standard JSON Schema, nothing
vendor-specific.

## Validation

The tool's `execute` validates the submitted input with
[ajv](https://ajv-validator.org/): draft-07, 2019-09, and 2020-12, routed by the
schema's `$schema` (no `$schema` means draft-07), plus the standard format
keywords via ajv-formats. Every error is collected and rendered with its
instance path, and the failed call tells the model what to fix so it can retry:

```text
Invalid structured output (plates[0].price must be string; plates[1] must have
required property 'name'; the tool input must have required property 'services').
Pass the data object itself as the tool input, matching the schema exactly.
```

The root of the document renders as `the tool input`, so a missing top-level
property reads `the tool input must have required property 'services'`.

## Use it from the client

```js
import { OpenCode } from "@opencode/client"

const client = OpenCode.make({ baseUrl: "http://localhost:4096" })
const session = await client.session.create({ model: { id: "claude-sonnet-4", providerID: "anthropic" } })

await client.session.prompt({
  sessionID: session.id,
  text: "Extract the menu from this post...",
  metadata: {
    outputSchema: {
      type: "object",
      properties: {
        summary: { type: "string", required: true },
        plates: { /* ... */ },
      },
    },
  },
})

await client.experimental.session.wait({ sessionID: session.id })

const page = await client.message.list({ sessionID: session.id, type: "assistant", order: "asc" })
for (const message of page.data) {
  for (const part of message.content) {
    if (part.type === "tool" && part.name === "structured_output_submit" && part.state.status === "completed") {
      console.log(part.state.input) // the structured JSON
    }
  }
}
```

The answer arrives as the input of the `structured_output_submit` tool call,
schema-shaped, instead of freeform text to parse. For the fallback case, take
the first `{` to the last `}` of the assistant text and try `JSON.parse`.

## Caveats

- Plugins cannot force `toolChoice`, so the model is **instructed**, not
  compelled. Keep a text-parse fallback for the rare plain-text answer.
- Only the **newest user message** decides whether the tool is armed: a later
  prompt without an `outputSchema` disarms it for that run.
- Code Mode agents wrap the call in their `execute` tool. The data is identical
  but nested in `state.metadata.toolCalls`.
- Provider-enforced structured output, where the model is compelled to answer in
  schema, requires an upstream API change. See
  https://github.com/anomalyco/opencode/issues/65530.

## Develop

```sh
git clone https://github.com/moda20/opencode-v2-structured-output
cd opencode-v2-structured-output
bun install
bun test
```

The server loads the TypeScript source directly, so no build is needed to run
the plugin, locally or from a branch. For the repo layout, the end-to-end test
ritual, the release process, and the packaging rules, see
[CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
