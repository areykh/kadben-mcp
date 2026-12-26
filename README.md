# kadben-mcp

An MCP server (stdio) that lets an AI agent run the [kadben.com](https://kadben.com) tools: converters,
compressors, PDF, image, audio/video, calculators, text and developer tools. It drives the real tool
pages in a headless Chrome on your machine and saves their outputs to a folder.

Needs Node >= 20 and Google Chrome or Chromium (`KADBEN_CHROME=/path/to/chrome` to override). No runtime
dependencies, no npm account: npx installs it from GitHub.

## Install
Claude Code: `claude mcp add kadben -- npx -y github:areykh/kadben-mcp`

Claude Desktop (`claude_desktop_config.json`) and Cursor (`~/.cursor/mcp.json`):

    { "mcpServers": { "kadben": { "command": "npx", "args": ["-y", "github:areykh/kadben-mcp"] } } }

VS Code (`.vscode/mcp.json`):

    { "servers": { "kadben": { "type": "stdio", "command": "npx", "args": ["-y", "github:areykh/kadben-mcp"] } } }

Codex (`~/.codex/config.toml`; the first npx run downloads, so allow a longer start):

    [mcp_servers.kadben]
    command = "npx"
    args = ["-y", "github:areykh/kadben-mcp"]
    startup_timeout_sec = 60

## Tools
- `list_tools(query?)`: id, name, short description, input/output formats, size limit.
- `describe_tool(id)`: the page's form: fields (id, label, type, options, default), file inputs, buttons.
- `run_tool(id, files?, fields?, actions?, out_dir?, timeout_s?)`: sets fields, gives files (absolute
  paths), clicks buttons, waits until the page is done, saves its downloads to `out_dir` (default
  `~/kadben-mcp-out/<timestamp>`). Returns the texts the page shows, errors, saved files. Timeout 120 s.

## Privacy
- Chrome opens pages from https://kadben.com and cannot reach any other host (all other traffic goes
  to a dead proxy, other host names resolve to nothing, loopback included, no WebRTC UDP).
- Your files go into the page's file input and are processed in that local browser. kadben.com pages
  forbid scripts to make network requests (CSP `connect-src 'none'`), so file contents are not uploaded.
- kadben.com still receives ordinary page requests, as in any browser visit; the server also fetches
  https://kadben.com/tools.json for the tool list.
- Offline or local build: `KADBEN_DOCS=/path/to/site/docs` serves a built copy of the site from
  127.0.0.1, and Chrome may then reach 127.0.0.1 only.

## Limits
- Tested on Linux with Google Chrome; macOS and Windows are untested.
- Tools without an English page are refused. Live-input tools (microphone, camera, GPS, keyboard,
  screen) and the currency converter (needs a rates API) give no useful result. Some video tools need
  AAC encoding, which headless Chrome may lack.
- File size: each tool's own limit (`list_tools` shows it), else `KADBEN_MAX_MB` (default 1024).

## Tests
`npm install` (dev: the official MCP SDK client), then `node --test test/*.test.mjs` (live site,
needs internet) and `node test/e2e.mjs` (local build; Chrome, pdfinfo, ffprobe).

MIT licence, (c) 2026 Kadben.
