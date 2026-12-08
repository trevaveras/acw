# Vendored libraries

Copied unchanged from npm (only the `topojson-client` import in `topojson-simplify` is repointed to
`../topojson-client/index.js`), so the toolkit, and acw, which runs it without installing packages,
can build and simplify TopoJSON. Each folder holds the library's `src/`, its `LICENSE` (ISC,
Michael Bostock) and the `VERSION` copied. To update: `npm pack <name>`, replace the folder, redo the
import edit.
