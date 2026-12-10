# Contributing

## Set up the repo

```sh
git clone https://github.com/moda20/opencode-v2-structured-output
cd opencode-v2-structured-output
bun install
```

`bun install` resolves `ajv` and `ajv-formats`, the two runtime dependencies the
installer also pulls on a git install. Two commands cover the development loop:

```sh
bun test          # the unit suite, 27 tests in test/validate.test.ts
bun run bundle    # the release artifact: dist/index.js with ajv inlined, plus the .d.ts files
```

Running the plugin needs no build. The `exports` map in `package.json` points
at `src/index.ts`, and the server runs Bun, which compiles TypeScript on
import.

## Why the build script is named `bundle`

A `package.json` script named `build` breaks every OpenCode git install of this
repo. The names `prepare`, `preinstall`, `install`, `postinstall`, and
`prepack`, and a `workspaces` field, do the same. When npm's pacote prepares a
git dependency and sees one of those names, it spawns a nested `npm install`
inside the clone. Under OpenCode that nested npm is the OpenCode binary itself,
which rejects npm's flags. The install then fails with
`git dep preparation failed`. The name `bundle` and the absence of lifecycle
scripts are constraints on every change to the manifest.

## Where the code lives

- `src/index.ts` wires the plugin. It registers the `structured_output_submit`
  tool and subscribes to the session `context` hook, which fires on every model
  call. The hook reads the newest user message, swaps the per-request tool
  definition to the caller's schema, and injects the system instruction.
- `src/validate.ts` owns the schema logic. `normalizeSchema` lifts inline
  `required: true` flags into the parent `required` array, and `problemsFor`
  runs ajv and renders every error with its instance path.
- `test/validate.test.ts` is the unit suite, 27 tests over normalization and
  validation.

## Why master is source-only

`master` carries only the TypeScript source. That is the shape the official
OpenCode plugins ship. It follows from how OpenCode installs: a git ref is
packed and loaded with no build step and no scripts, so the ref itself must be
loadable. The `exports` map points at `src/index.ts`, and `ajv` and
`ajv-formats` are regular `dependencies` the installer resolves from the npm
registry.

`@opencode/plugin` and `effect` are peer dependencies. The host maps both to
its own copies at load time and rejects plugin-local ones, so both must stay
external. The `bundle` script passes `--external '@opencode/plugin'
--external 'effect'`. Never bundle `effect`. The `@opencode/plugin`
devDependency exists only for type checking during development.

The self-contained bundle, `dist/index.js` with ajv inlined plus the
`server.js` shim, exists only inside release tags. CI builds it, commits it in
a release commit, and pushes only the tag. `dist/` and `server.js` are
gitignored on master, so build output can never land on the branch.

## Test a change end to end

Run the unit suite:

```sh
bun test
```

Build the artifact and smoke-import it, the check the CI verify job runs on
every push to `master`:

```sh
bun run bundle
bun -e 'const m = await import("./dist/index.js"); if (typeof m.structuredOutput !== "object" || m.TOOL_NAME !== "structured_output_submit") throw new Error("bad exports"); if (typeof m.default !== "object" || m.default.id !== "structured-output") throw new Error("bad default export")'
```

The smoke import fails when the bundle loses a named export or the default
export.

To probe a real install, commit your change, clone this repo into a scratch
directory, tag the commit under test, and install from the clone:

```sh
git clone /path/to/opencode-v2-structured-output /path/to/scratch/probe
git -C /path/to/scratch/probe tag v1.0.1
opencode plugin add "git+file:///path/to/scratch/probe#v1.0.1"
opencode plugin list
```

The tag exists only in the clone, so this repo stays tagless. `opencode plugin
list` must show `structured-output` loaded. The cheaper probe is a local path:
add the checkout to the `plugins` array of an `opencode.json` in a scratch
project and start the server there. Watched plugin files reload live.

## How releases work

The maintainer cuts a release by bumping `version` in `package.json`,
committing, and pushing to `master`. The workflow run started by that push
does the rest.

The `verify` job installs with the frozen lockfile, runs the tests, bundles,
and smoke-imports the artifact. The `release` job runs when the remote has no
`v<version>` tag yet. It builds the bundle, rewrites the manifest with
`scripts/rewrite-manifest-for-release.mjs`, and commits `dist/`, `server.js`,
and the rewritten `package.json` as a `chore(release)` commit marked `[skip ci]`.
It tags that commit with an annotated `v<version>` tag and pushes only the tag,
so `master` never receives the release commit. The same job creates the GitHub
release on the tag with auto-generated notes.

The workflow has no tag-push trigger by design. Events created with
`GITHUB_TOKEN` never start another workflow run, so all release work happens
inside the run the maintainer's push started.

If you need your change released, say so in your PR or open an issue asking for a release.
