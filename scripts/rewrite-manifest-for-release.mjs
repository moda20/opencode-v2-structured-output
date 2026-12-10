import { existsSync, readFileSync, writeFileSync } from "node:fs"

if (!existsSync("dist/index.js")) {
  throw new Error("dist/index.js is missing — run `bun run bundle` first")
}

const pkg = JSON.parse(readFileSync("package.json", "utf8"))

pkg.exports = {
  ".": "./server.js",
  "./server": "./server.js"
}
pkg.files = ["server.js", "dist", "README.md", "LICENSE"]

writeFileSync("server.js", [
  'export { structuredOutput, TOOL_NAME, METADATA_KEY } from "./dist/index.js"',
  'export { structuredOutput as default } from "./dist/index.js"',
  ""
].join("\n"))

writeFileSync("package.json", JSON.stringify(pkg, null, 2) + "\n")

console.log(`rewrote package.json and server.js to the release shape for v${pkg.version}`)
