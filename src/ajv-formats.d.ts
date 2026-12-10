// ajv-formats ships an ESM-style declaration over a CJS build whose default export
// is the plugin function itself; under NodeNext the default import types as the
// module namespace instead, so this declares the callable shape the runtime has.
declare module "ajv-formats" {
  import type { Ajv } from "ajv"
  const addFormats: (ajv: Ajv) => void
  export default addFormats
}
