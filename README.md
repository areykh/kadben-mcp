# kadben-mcp

A local stdio MCP server that runs the kadben.com tools (converters, compressors,
PDF, image, audio/video, calculators, text and developer tools) from the built
site on disk, in a headless Chrome. Files never leave the machine: the pages are
served from 127.0.0.1 and the browser cannot reach any other host (dead proxy for
all non-loopback traffic, DNS mapped to nothing, no WebRTC UDP).

## Tools
- `list_tools(query?)`: id, name, short description, input kind, in/out formats, maxMB.
- `describe_tool(id)`: the page's form read from the DOM: fields (id, label, type,
  options, default, min/max, visible), file inputs (accept, multiple), buttons.
- `run_tool(id, files?, fields?, actions?, out_dir?, timeout_s?)`: sets fields in
  order, gives `files` to the first file input (another file input: its id in
  `fields` with a list of paths), clicks `actions` buttons (idle between them,
  e.g. `["k-sample","vf-half"]`), presses a `...-go`
  button once, waits until the page is done, saves its downloads to `out_dir`
  (default `~/kadben-mcp-out/<timestamp>`). Returns result/status texts, errors
  the page shows, saved files. Default timeout 120 s.

Inputs are checked first: id in the list, files absolute/existing/readable and
within the tool's `maxMB` (else `KADBEN_MAX_MB`, default 1024), field ids and
select/radio values exist, button ids exist.

## Setup
Needs Node >= 20 and Google Chrome (`KADBEN_CHROME` to override). No runtime
dependencies: the JSON-RPC layer is hand-written; the official SDK
(`@modelcontextprotocol/sdk` 1.32.3) is a dev dependency used by the tests.

    export TMPDIR=~/.cache/kadben-tmp   # /tmp is small on this laptop
    KADBEN_DOCS=/path/to/site/docs node server.js   # default ~/research/business-100/ideas/tool-site-converters/docs
Tool list: `<docs>/../src/site.json` and `src/i18n/en/tools/*.json`.

## Tests
- `node test/e2e.mjs`: MCP client over stdio; real files; outputs checked by
  magic bytes, pdfinfo, ffprobe, JSON parse, QR read back; error cases; network block.
- `node test/sweep.mjs [ids] > sweep.tsv`: every tool with its own sample input.
Limits (sweep 22.12, 257 tools): tools without an English page are refused;
live-input tools (mic, camera, GPS, keyboard, screen) and the currency converter
(needs network) give no useful result; some video tools need AAC encoding, which
this headless Chrome lacks.
