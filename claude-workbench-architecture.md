# Claude Workbench — Full Architecture Specification

## What This Is

A desktop application that gives Claude Code a visual development environment. One window: terminal on the left running Claude Code, real browser on the right showing the app being built. Claude has programmatic access to both sides — it can spawn processes, read their output, navigate the browser, inspect the DOM, check console errors, capture screenshots, and monitor network requests.

The user goes to any project directory, runs `workbench`, and gets this window. Nothing starts automatically. Claude decides what to run based on the conversation.

---

## User Experience

### Launch

```bash
cd ~/my-project
workbench
```

The window opens. The left side shows a terminal. Claude Code starts in that terminal in the project directory with `--dangerously-skip-permissions`. The right side shows a blank/splash state. The user starts talking to Claude.

No dev servers start. No framework detection. No port scanning. Claude reads the project, figures out what's needed, and uses its tools to start services and navigate the browser.

### Typical Session

1. User: "Get this project running and show me the app"
2. Claude reads `package.json`, sees it's a Vite + React project
3. Claude runs `npm install` in a sub-terminal tab called "install"
4. Claude watches the install finish
5. Claude runs `npm run dev` in a sub-terminal tab called "dev"
6. Claude reads the dev server output, sees "ready on localhost:5173"
7. Claude navigates the browser pane to `http://localhost:5173`
8. Claude takes a screenshot to verify it loaded
9. Claude reports: "App is running. Homepage loads correctly. I can see the nav bar, hero section, and footer."

The user watches all of this happen — sub-terminal tabs appearing, the browser loading. Then they continue: "The hero section CTA button doesn't do anything. Fix it."

Claude inspects the browser, finds the button, reads the code, fixes the handler, waits for HMR, verifies the button works via the browser tools, and reports back.

---

## Window Layout

```
┌─────────────────────────────┬────────────────────────────────────────────┐
│                             │                                            │
│  PRIMARY TERMINAL           │  BROWSER PANE                              │
│  (Claude Code session)      │                                            │
│                             │  ┌──────────────────────────────────────┐  │
│  This is where Claude       │  │  ◀  ▶  ↻   http://localhost:5173   │  │
│  thinks, plans, and talks   │  ├──────────────────────────────────────┤  │
│  to the user.               │  │                                      │  │
│                             │  │                                      │  │
│                             │  │        App renders here              │  │
│                             │  │        (real Chromium)               │  │
│                             │  │                                      │  │
│                             │  │                                      │  │
├─────────────────────────────┤  │                                      │  │
│ ▸ dev (3000)  ▸ tests  ▸ db│  │                                      │  │
├─────────────────────────────┤  │                                      │  │
│  $ npm run dev              │  │                                      │  │
│  > Local: http://localhost: │  │                                      │  │
│    5173/                    │  │                                      │  │
│  > ready in 423ms           │  └──────────────────────────────────────┘  │
└─────────────────────────────┴────────────────────────────────────────────┘
```

### Regions

**1. Primary Terminal (top-left)**
- Always visible. Never replaced or hidden.
- Runs Claude Code via PTY.
- Full xterm.js terminal with 256-color, mouse events, scrollback.
- This is the user's main interaction surface.

**2. Sub-Terminal Area (bottom-left)**
- A tab strip + output area below the primary terminal.
- Each tab is a named process Claude spawned (e.g., "dev", "tests", "db").
- Clicking a tab shows that process's terminal output.
- When no sub-terminals exist, this area collapses to zero height and the primary terminal gets the full left column.
- When sub-terminals exist, the vertical split between primary and sub-terminal area is draggable.

**3. Browser Pane (right)**
- An Electron BrowserView rendering real Chromium.
- Has a minimal toolbar: back, forward, reload, URL bar, connection status badge.
- Starts showing `about:blank` or a minimal splash ("Waiting for Claude...").
- Claude navigates it programmatically. User can also type URLs manually.
- Receives HMR updates from dev servers like any normal browser.

### Resizing

- **Left/right split**: Draggable vertical divider between terminal column and browser pane. Default is 33% / 67%.
- **Primary/sub-terminal split**: Draggable horizontal divider within the left column. Only visible when sub-terminals exist. Default is 65% / 35%.
- All splits persist in memory for the session. No need to save across restarts.

### Window Chrome

- Custom titlebar (frameless Electron window with custom drag region).
- Title: "Claude Workbench — {project_folder_name}"
- Minimize, maximize, close buttons in platform-appropriate positions (right on Windows/Linux, left on macOS).
- No menu bar. Keyboard shortcuts only for window operations.

---

## Technology Stack

| Component | Technology | Why |
|-----------|-----------|-----|
| Shell | Electron | Bundles Chromium for the browser pane + Node.js for PTY. One dependency provides both. |
| Primary terminal | xterm.js + node-pty | Industry standard. Full VT100/256-color/mouse support. Claude Code renders perfectly. |
| Sub-terminals | Same (xterm.js + node-pty per tab) | Each sub-process gets its own PTY. Independent lifecycle. |
| Browser pane | Electron BrowserView | Not `<webview>` tag. BrowserView has direct `webContents.debugger` access for CDP. Better performance. Not semi-deprecated. |
| MCP server | Node.js, bundled in the Electron app | Speaks MCP stdio protocol. Bridges Claude Code to terminal manager + browser pane. |
| IPC | Electron IPC (main ↔ renderer) | Standard Electron pattern. Main process owns PTYs and BrowserView. Renderer owns UI. |

### Key Dependencies

```
electron           — App shell + Chromium
@xterm/xterm       — Terminal rendering
@xterm/addon-fit   — Auto-resize terminal to container
@xterm/addon-web-links — Clickable URLs in terminal
node-pty           — Pseudo-terminal for shell processes
```

No other runtime dependencies. The MCP server is pure Node.js using Electron's built-in modules.

---

## Process Architecture

```
┌──────────────────────────────────────────────────────────────┐
│                    Electron Main Process                      │
│                                                              │
│  ┌─────────────────────────────────────────────────────┐     │
│  │  PTY Manager                                        │     │
│  │                                                     │     │
│  │  primary: PTY (runs "claude --dangerously-skip-     │     │
│  │           permissions")                             │     │
│  │                                                     │     │
│  │  tabs: Map<string, {                                │     │
│  │    pty: PTY,                                        │     │
│  │    buffer: RingBuffer(10000 lines),                 │     │
│  │    status: "running" | "exited",                    │     │
│  │    exitCode: number | null                          │     │
│  │  }>                                                 │     │
│  └────────────────────────┬────────────────────────────┘     │
│                           │ IPC                              │
│  ┌────────────────────────┴────────────────────────────┐     │
│  │  MCP Server (stdio, spawned as child process)       │     │
│  │                                                     │     │
│  │  Talks to Claude Code via stdin/stdout (MCP proto)  │     │
│  │  Talks to Electron main via IPC / local socket      │     │
│  │                                                     │     │
│  │  Tools:                                             │     │
│  │    terminal_create, terminal_read, terminal_write,  │     │
│  │    terminal_kill, terminal_list                      │     │
│  │    browser_navigate, browser_snapshot,               │     │
│  │    browser_screenshot, browser_console,              │     │
│  │    browser_network, browser_evaluate                 │     │
│  └─────────────────────────────────────────────────────┘     │
│                                                              │
│  ┌─────────────────────────────────────────────────────┐     │
│  │  BrowserView                                        │     │
│  │  (Chromium renderer process)                        │     │
│  │                                                     │     │
│  │  webContents.debugger → CDP access                  │     │
│  │    • DOM inspection (accessibility tree)            │     │
│  │    • Console message capture                        │     │
│  │    • Network request interception                   │     │
│  │    • JavaScript evaluation                          │     │
│  │    • Screenshot capture                             │     │
│  └─────────────────────────────────────────────────────┘     │
│                                                              │
│  Electron app launched with --remote-debugging-port=9222     │
│  (exposes CDP externally for optional advanced tooling)       │
└──────────────────────────────────────────────────────────────┘

         ▲ stdin/stdout (MCP protocol)
         │
┌────────┴─────────┐
│  Claude Code      │
│  (running in      │
│   primary PTY)    │
│                   │
│  Sees MCP tools:  │
│  terminal_*       │
│  browser_*        │
└──────────────────┘
```

### Process Lifecycle

1. **Electron main process starts.**
2. Creates the BrowserWindow (renderer process for the UI).
3. Creates the BrowserView (renderer process for the app preview). Attaches it to the window.
4. Attaches CDP debugger to BrowserView's webContents. Enables `Runtime`, `Network`, `Page` domains.
5. Starts the MCP server as a child process. Establishes IPC channel.
6. Writes/updates MCP config so Claude Code will discover the workbench MCP server on startup (details in MCP Registration section).
7. Spawns the primary PTY: `claude --dangerously-skip-permissions --mcp-config /tmp/workbench-mcp-{pid}.json` in the project directory.
8. Bridges PTY ↔ renderer via IPC (PTY data events → renderer, renderer keystrokes → PTY).

On window close:
1. Kill all sub-terminal PTYs.
2. Kill the primary PTY (sends SIGHUP to Claude Code).
3. Kill the MCP server.
4. Clean up any temp MCP config files.
5. Exit.

---

## MCP Server Specification

### Registration

The workbench MCP server must be available to Claude Code without the user running `claude mcp add`. Two approaches (implement whichever is simpler):

**Option A: `--mcp-config` flag**
Write a temp JSON file with the MCP server config. Launch Claude Code with `--mcp-config /path/to/config.json`. The config points to the workbench MCP server's stdio interface.

**Option B: Write to project `.claude/mcp.json`**
Before launching Claude Code, ensure `.claude/mcp.json` in the project directory contains the workbench MCP entry. Restore original on exit if it was modified.

Option A is cleaner (no filesystem side effects). Use it if Claude Code supports the flag. Fall back to Option B.

### Transport

The MCP server communicates with Claude Code over stdio (stdin/stdout). It communicates with the Electron main process over a local IPC channel (Unix domain socket or Electron's built-in `child_process` IPC).

```
Claude Code ←──stdio──→ MCP Server ←──IPC──→ Electron Main Process
                                                ├── PTY Manager
                                                └── BrowserView.webContents.debugger
```

### Tool Definitions

#### `terminal_create`

Spawn a new named sub-terminal running a command.

```
Input: {
  name: string,        // Display name for the tab. Must be unique.
  command: string,      // Shell command to execute (e.g., "npm run dev")
  cwd?: string          // Working directory. Default: project root.
}

Output: {
  name: string,
  pid: number,
  status: "running"
}

Errors:
  - Name already exists → return error, don't overwrite
  - Command fails to spawn → return error with details
```

The Electron main process:
1. Creates a new PTY with the given command and cwd.
2. Allocates a 10K-line ring buffer for output.
3. Registers it in the tabs Map.
4. Notifies the renderer to add a tab to the UI.
5. Pipes PTY output to both the ring buffer and the renderer (if that tab is active/visible).

#### `terminal_read`

Read recent output from a named sub-terminal.

```
Input: {
  name: string,        // Tab name
  lines?: number       // Number of lines to return. Default: 50. Max: 500.
}

Output: {
  name: string,
  output: string,      // The last N lines of terminal output, raw text
  status: "running" | "exited",
  exitCode?: number    // Present only if status is "exited"
}

Errors:
  - Name not found → return error
```

This reads from the in-memory ring buffer, not from the PTY directly. It works even if the tab isn't currently visible in the UI. The output should strip ANSI escape codes to return clean text (Claude doesn't need color codes — it needs readable content).

#### `terminal_write`

Send input to a running sub-terminal.

```
Input: {
  name: string,
  input: string        // Data to write. Use "\n" for Enter, "\x03" for Ctrl+C.
}

Output: {
  success: boolean
}

Errors:
  - Name not found → error
  - Process already exited → error
```

#### `terminal_kill`

Kill the process in a sub-terminal.

```
Input: {
  name: string,
  signal?: string      // Default: "SIGTERM". Options: "SIGTERM", "SIGKILL", "SIGINT"
}

Output: {
  success: boolean
}
```

The tab remains in the UI with an "exited" indicator. Claude can later call `terminal_create` with the same name to reuse it (the old tab is replaced).

#### `terminal_list`

List all sub-terminals and their status.

```
Input: {}

Output: {
  terminals: [{
    name: string,
    pid: number,
    status: "running" | "exited",
    exitCode?: number
  }]
}
```

#### `browser_navigate`

Navigate the browser pane to a URL.

```
Input: {
  url: string          // Full URL, e.g., "http://localhost:3000/dashboard"
}

Output: {
  success: boolean,
  url: string,         // Final URL after redirects
  title: string        // Page title
}
```

Implementation: `browserView.webContents.loadURL(url)`. Wait for `did-finish-load` event before returning. Timeout after 30 seconds.

The renderer updates the URL bar and status badge.

#### `browser_snapshot`

Get the accessibility tree of the current page. This is how Claude "sees" the page structure without screenshots.

```
Input: {}

Output: {
  tree: string         // Text representation of the accessibility tree
}
```

Implementation: Use CDP `Accessibility.getFullAXTree` via `webContents.debugger.sendCommand()`. Format the tree as indented text with element roles, names, and states:

```
document "My App"
  navigation "Main navigation"
    link "Home" [focused]
    link "About"
    link "Contact"
  main
    heading level=1 "Welcome to My App"
    paragraph "This is the hero section."
    button "Get Started"
  footer
    paragraph "© 2025"
```

This is the primary tool Claude uses for understanding page content. It's fast, cheap (no image), and deterministic.

#### `browser_screenshot`

Capture the browser pane as an image.

```
Input: {
  width?: number,      // Viewport width to set before capture. Default: current.
  height?: number,     // Viewport height to set before capture. Default: current.
  fullPage?: boolean   // Capture full scrollable page. Default: false.
}

Output: {
  image: string,       // Base64-encoded PNG
  width: number,
  height: number
}
```

Implementation: If width/height provided, resize the BrowserView first, wait for resize, then capture. Use `webContents.capturePage()` for viewport screenshots. For fullPage, use CDP `Page.captureScreenshot` with `captureBeyondViewport: true`.

After capture, restore original BrowserView size if it was changed.

#### `browser_console`

Read console messages captured from the browser pane.

```
Input: {
  clear?: boolean      // Clear the message buffer after reading. Default: false.
}

Output: {
  messages: [{
    level: "log" | "warn" | "error" | "info" | "debug",
    text: string,
    url?: string,      // Source file URL
    line?: number,      // Source line number
    timestamp: number   // Unix timestamp ms
  }]
}
```

Implementation: The main process listens for `Runtime.consoleAPICalled` and `Runtime.exceptionThrown` CDP events continuously once the debugger is attached. Messages accumulate in a buffer (capped at 1000 entries). This tool reads and optionally clears that buffer.

#### `browser_network`

Read captured network requests from the browser pane.

```
Input: {
  clear?: boolean      // Clear after reading. Default: false.
}

Output: {
  requests: [{
    method: string,    // "GET", "POST", etc.
    url: string,
    status: number,    // HTTP status code (0 if pending/failed)
    statusText: string,
    duration: number,  // ms from request start to response end
    size: number,      // Response body size in bytes
    type: string,      // "document", "script", "xhr", "fetch", "stylesheet", etc.
    error?: string     // Present if the request failed
  }]
}
```

Implementation: Listen for `Network.requestWillBeSent`, `Network.responseReceived`, `Network.loadingFinished`, `Network.loadingFailed` CDP events. Correlate by requestId. Buffer up to 500 entries.

#### `browser_evaluate`

Execute JavaScript in the browser page context and return the result.

```
Input: {
  expression: string   // JavaScript expression to evaluate
}

Output: {
  result: any,         // JSON-serializable result
  error?: string       // Present if evaluation threw
}
```

Implementation: `webContents.debugger.sendCommand('Runtime.evaluate', { expression, returnByValue: true })`. If the result is not serializable (DOM node, function, etc.), return a string description instead.

---

## CDP Integration Details

### Debugger Attachment

On BrowserView creation, the main process attaches the debugger:

```javascript
browserView.webContents.debugger.attach('1.3');

// Enable required CDP domains
browserView.webContents.debugger.sendCommand('Runtime.enable');
browserView.webContents.debugger.sendCommand('Network.enable');
browserView.webContents.debugger.sendCommand('Page.enable');
browserView.webContents.debugger.sendCommand('Accessibility.enable');
```

Listen for events:

```javascript
browserView.webContents.debugger.on('message', (event, method, params) => {
  // Route to appropriate buffer based on method prefix
  if (method.startsWith('Runtime.console'))  → consoleBuffer.push(...)
  if (method.startsWith('Network.'))         → networkBuffer.correlate(...)
  if (method === 'Runtime.exceptionThrown')  → consoleBuffer.push(level: 'error', ...)
});
```

### External CDP Port

The Electron app always launches with `--remote-debugging-port=9222`. This is independent of the internal debugger attachment. It allows advanced users to connect Chrome DevTools MCP or Playwright MCP to the same browser for tools beyond what the built-in MCP provides (e.g., performance traces, advanced DOM manipulation).

The built-in MCP is sufficient for ~90% of use cases. The external port is an escape hatch, not a requirement.

### Frame Targeting

When the BrowserView navigates to `localhost:3000`, the page may contain iframes. CDP commands target the main frame by default. If Claude needs to inspect an iframe (e.g., embedded preview), the `browser_evaluate` tool should accept an optional `frameId` parameter in a future version. For v1, main frame only.

---

## Renderer Architecture (Electron Renderer Process)

The renderer is a single HTML page with three main UI components.

### Component Tree

```
<App>
  <TitleBar />                    — Custom window chrome
  <SplitPane direction="horizontal" defaultSplit={0.33}>
    <LeftColumn>
      <SplitPane direction="vertical" defaultSplit={0.65} collapseSecond={true}>
        <PrimaryTerminal />       — xterm.js, always Claude Code
        <SubTerminalArea>
          <TabStrip />            — Tab buttons for each sub-terminal
          <TerminalView />        — Output of the selected tab
        </SubTerminalArea>
      </SplitPane>
    </LeftColumn>
    <RightColumn>
      <BrowserToolbar />          — Back, forward, reload, URL bar, status
      <BrowserPane />             — BrowserView attachment point
    </RightColumn>
  </SplitPane>
</App>
```

### Framework Choice

Plain HTML/CSS/JS, or lightweight framework (Preact, Solid, or vanilla web components). This is a developer tool UI — it doesn't need React. The entire renderer is ~4 components. Keep it simple.

If using a framework, Preact is the obvious choice: React API compatibility, 3KB, no build step required with HTM (tagged template literals).

### IPC Channels (Renderer ↔ Main)

```
// Terminal
main → renderer:  'terminal:data'        (name, data)       — PTY output
main → renderer:  'terminal:exit'        (name, code)       — Process exited
main → renderer:  'terminal:created'     (name)             — New tab added
main → renderer:  'terminal:killed'      (name)             — Tab process killed
renderer → main:  'terminal:input'       (name, data)       — Keystrokes
renderer → main:  'terminal:resize'      (name, cols, rows) — Terminal resized
renderer → main:  'terminal:select'      (name)             — User clicked a tab

// Browser
main → renderer:  'browser:navigated'    (url, title)       — URL changed
main → renderer:  'browser:loading'      (isLoading)        — Loading state
renderer → main:  'browser:navigate'     (url)              — User typed URL
renderer → main:  'browser:back'         ()
renderer → main:  'browser:forward'      ()
renderer → main:  'browser:reload'       ()

// Window
renderer → main:  'window:minimize'      ()
renderer → main:  'window:maximize'      ()
renderer → main:  'window:close'         ()
```

### Primary Terminal Setup

```javascript
const term = new Terminal({
  fontSize: 13,
  fontFamily: "'JetBrains Mono', 'SF Mono', 'Fira Code', monospace",
  cursorBlink: true,
  scrollback: 10000,
  theme: { /* dark theme matching the UI */ },
});

const fitAddon = new FitAddon();
term.loadAddon(fitAddon);
term.open(containerElement);
fitAddon.fit();

// Data flow
ipcRenderer.on('terminal:data', (_, name, data) => {
  if (name === '__primary__') term.write(data);
});
term.onData((data) => ipcRenderer.send('terminal:input', '__primary__', data));

// Resize
new ResizeObserver(() => {
  fitAddon.fit();
  ipcRenderer.send('terminal:resize', '__primary__', term.cols, term.rows);
}).observe(containerElement);
```

The primary terminal uses the reserved name `__primary__` internally. Sub-terminals use their user-visible names.

### Sub-Terminal Management

Each sub-terminal gets its own xterm.js Terminal instance, but only the active (selected) tab's terminal is attached to the DOM. Inactive terminals continue receiving data into their xterm.js buffer — they just don't render.

When the user clicks a tab:
1. Detach the current terminal from the DOM container.
2. Attach the newly selected terminal.
3. Call fitAddon.fit() on the newly visible terminal.

This avoids creating/destroying Terminal instances and preserves scrollback.

### BrowserView Positioning

BrowserView is not a DOM element — it's positioned by the main process using pixel coordinates. The renderer must communicate the browser pane's position and size to the main process whenever the layout changes.

```javascript
// After any resize/split change:
const rect = browserPaneElement.getBoundingClientRect();
ipcRenderer.send('browser:resize', {
  x: Math.round(rect.x),
  y: Math.round(rect.y),
  width: Math.round(rect.width),
  height: Math.round(rect.height),
});

// Main process:
ipcMain.on('browser:resize', (_, bounds) => {
  browserView.setBounds(bounds);
});
```

This must be called on:
- Window resize
- Split drag
- Sub-terminal area expand/collapse

Use `requestAnimationFrame` during drag to keep it smooth.

---

## Sub-Terminal Tab Strip Design

### Visual Design

```
┌─────────────────────────────────────────────────────┐
│ ● dev (3000)    ● tests    ○ build    ● db          │
└─────────────────────────────────────────────────────┘
```

- `●` green dot = process running
- `○` gray dot = process exited cleanly (code 0)
- `●` red dot = process exited with error (code ≠ 0)
- Active tab has a highlighted background / underline
- Tabs are horizontally scrollable if they overflow
- No close buttons on tabs (Claude manages lifecycle via `terminal_kill`). But: add an `×` button for manual user override — it sends SIGTERM to the process and removes the tab.

### Collapse Behavior

When `terminal_list` returns zero sub-terminals:
- The tab strip and sub-terminal output area collapse to zero height.
- The primary terminal fills the entire left column.
- No visual remnant — just the primary terminal.

When the first sub-terminal is created:
- The area animates open (or snaps — don't over-animate developer tools).
- Default height: 35% of left column.
- The first tab is auto-selected.

---

## Startup Sequence (Detailed)

```
1.  User runs: workbench [--port 3000] [--cdp-port 9222]
        │
2.  Electron main process starts
        │
3.  Parse CLI arguments:
    │   --port: hint for Claude (passed via env), not used by workbench directly
    │   --cdp-port: remote debugging port (default 9222)
    │   cwd: the directory workbench was launched from
        │
4.  Create BrowserWindow (frameless, custom titlebar)
    │   Load renderer HTML
        │
5. Create BrowserView
    │   Set initial URL to internal splash page (or about:blank)
    │   Attach to BrowserWindow
        │
6.  Attach CDP debugger to BrowserView
    │   Enable Runtime, Network, Page, Accessibility domains
    │   Begin buffering console messages and network requests
        │
7.  Start MCP server (child process or embedded)
    │   Establish IPC link to main process
        │
8.  Write temporary MCP config file:
    │   /tmp/workbench-mcp-{pid}.json
    │   Contains: server name "workbench", command to connect to MCP
        │
9.  Spawn primary PTY:
    │   Shell: user's default shell
    │   CWD: project directory (from step 3)
    │   Command: claude --dangerously-skip-permissions
    │            --mcp-config /tmp/workbench-mcp-{pid}.json
    │   Environment: inherit all, plus:
    │     TERM=xterm-256color
    │     COLORTERM=truecolor
    │     WORKBENCH=1 (so Claude Code knows it's inside workbench)
    │     WORKBENCH_CDP_PORT=9222
        │
10. Bridge PTY output → renderer (terminal:data events)
    Bridge renderer keystrokes → PTY (terminal:input events)
        │
11. Window is ready. User sees Claude Code starting in the terminal.
    Browser pane shows splash. Claude's MCP tools are available.
```

### MCP Config File Format

```json
{
  "mcpServers": {
    "workbench": {
      "command": "node",
      "args": ["/path/to/workbench/mcp-server.js"],
      "env": {
        "WORKBENCH_IPC_PATH": "/tmp/workbench-ipc-{pid}.sock"
      }
    }
  }
}
```

The MCP server connects back to the Electron main process via the Unix socket (or named pipe on Windows) specified in `WORKBENCH_IPC_PATH`.

---

## Error Handling

### PTY Crashes

If the primary PTY (Claude Code) exits:
- Show a message in the terminal: `[Claude Code exited with code X. Press Enter to restart.]`
- On Enter, respawn the PTY with the same command and MCP config.
- Sub-terminals are unaffected.

If a sub-terminal PTY exits:
- Update the tab status indicator (green → gray/red).
- Keep the tab and its output visible for inspection.
- Claude can read the exit code via `terminal_read` or `terminal_list`.

### BrowserView Crashes

If the BrowserView renderer crashes:
- Electron fires `render-process-gone` event.
- Log the crash reason.
- Destroy and recreate the BrowserView.
- Re-attach CDP debugger.
- Navigate to the last known URL.
- Notify the MCP server (so in-flight tool calls get an error response, not a hang).

### MCP Server Crashes

If the MCP child process exits:
- Restart it immediately.
- Re-establish IPC.
- Claude Code will see the MCP connection drop and reconnect on the next tool call.

---

## Performance Considerations

### Terminal Rendering

xterm.js with the WebGL renderer addon (`@xterm/addon-webgl`) for GPU-accelerated rendering. Falls back to canvas if WebGL isn't available. This matters because Claude Code can produce large output streams (file contents, search results) and the terminal must not lag.

### Buffer Management

- Primary terminal: 10,000 lines scrollback (xterm.js internal).
- Sub-terminal output buffers (for MCP `terminal_read`): 10,000 lines each, ring buffer. When full, oldest lines are dropped.
- Console message buffer: 1,000 entries. Ring buffer.
- Network request buffer: 500 entries. Ring buffer.

### BrowserView Rendering

BrowserView is an out-of-process Chromium renderer. It doesn't compete with xterm.js for the main renderer's resources. The only cost is the `setBounds` calls during resize, which should be throttled to ~60fps.

### Memory

Expect ~200-300MB baseline (Electron + one terminal + empty browser). Each sub-terminal adds ~5-10MB. A loaded web app in the browser adds whatever that app normally uses. This is comparable to running Chrome + a terminal emulator separately.

---

## Packaging & Distribution

### Build

Use `electron-builder` or `electron-forge`.

Output:
- **macOS**: `.dmg` containing `.app` bundle. Also: a CLI launcher.
- **Linux**: `.AppImage` (universal) and `.deb` (Debian/Ubuntu). Also: a CLI launcher.
- **Windows**: NSIS installer (`.exe`). Also: a CLI launcher.

### CLI Launcher

The package installs a `workbench` command to PATH. This command:

1. Finds the installed Electron app.
2. Launches it with `--cwd=$(pwd)` and passes through any CLI flags.
3. If the Electron app is already running (for a different project), sends an IPC message to open a new window rather than a second Electron process. Use `app.requestSingleInstanceLock()`.

On macOS, the CLI launcher is a shell script symlinked to `/usr/local/bin/workbench`:

```bash
#!/bin/bash
open -a "Claude Workbench" --args --cwd="$(pwd)" "$@"
```

On Linux:

```bash
#!/bin/bash
claude-workbench --cwd="$(pwd)" "$@"
```

### Auto-Update

Use `electron-updater` (part of electron-builder). Check for updates on launch, download in background, prompt to restart. Standard Electron auto-update pattern.

---

## File Structure

```
claude-workbench/
├── package.json
├── electron-builder.yml          — Build/packaging config
│
├── src/
│   ├── main/                     — Electron main process
│   │   ├── index.js              — App entry, window creation
│   │   ├── pty-manager.js        — PTY creation, lifecycle, buffer management
│   │   ├── browser-manager.js    — BrowserView lifecycle, CDP debugger attachment
│   │   ├── cdp-bridge.js         — CDP event listeners, console/network buffering
│   │   ├── mcp-server.js         — MCP stdio server, tool handlers, IPC to main
│   │   └── mcp-config.js         — Writes temp MCP config, registers with Claude
│   │
│   ├── renderer/                 — Electron renderer (the UI)
│   │   ├── index.html            — Shell HTML
│   │   ├── app.js                — Root component, layout management
│   │   ├── split-pane.js         — Draggable split pane component
│   │   ├── terminal-primary.js   — Primary xterm.js terminal
│   │   ├── terminal-tabs.js      — Sub-terminal tab strip + view
│   │   ├── browser-toolbar.js    — URL bar, nav buttons, status badge
│   │   ├── title-bar.js          — Custom window chrome
│   │   └── styles.css            — All styles
│   │
│   └── preload.js                — Context bridge (IPC exposure)
│
├── assets/
│   ├── icon.icns                 — macOS icon
│   ├── icon.ico                  — Windows icon
│   ├── icon.png                  — Linux icon
│   └── splash.html               — Shown in browser pane before navigation
│
└── bin/
    └── cli.js                    — CLI launcher entry point
```

---

## UI Design Direction

The aesthetic should be **utilitarian dark tool** — like a high-end terminal emulator or audio production DAW. Not flashy. Not cute. Precise and dense.

### Color Palette

```
Background (deepest):     #0a0a14
Background (panels):      #0f0f1a
Background (headers):     #16162a
Borders:                  #2a2a3e
Text (primary):           #e0e0e0
Text (secondary):         #8888aa
Accent (interactive):     #5c6bc0  (indigo)
Success:                  #66bb6a  (green)
Warning:                  #ffa726  (amber)
Error:                    #ef5350  (red)
```

### Typography

- Terminal: `'JetBrains Mono', 'SF Mono', 'Fira Code', 'Cascadia Code', monospace` at 13px.
- UI chrome (tab names, URL bar, status): Same monospace family at 11-12px.
- No serif fonts. No display fonts. Everything is mono or system sans-serif for labels.

### Spacing & Density

- Header bars: 36-38px height. Tight.
- Tab strip: 32px height.
- Padding: 8-12px. Never generous.
- Border radius: 4-6px on inputs. 0 on panels.
- Everything should feel like it was designed for a 13" screen but works fine on larger ones.

### No Animations

Zero decorative animation. Transitions only where they prevent visual jarring:
- Split pane resize: no animation (direct, follows mouse).
- Tab switch: instant swap.
- Browser loading state: status badge text change, no spinner.
- Sub-terminal area expand/collapse: instant or a single fast CSS transition (150ms max).

---

## Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Cmd/Ctrl + 1` | Focus primary terminal |
| `Cmd/Ctrl + 2` | Focus sub-terminal area |
| `Cmd/Ctrl + 3` | Focus browser URL bar |
| `Cmd/Ctrl + Shift + [` | Previous sub-terminal tab |
| `Cmd/Ctrl + Shift + ]` | Next sub-terminal tab |
| `Cmd/Ctrl + R` | Reload browser pane |
| `Cmd/Ctrl + Shift + I` | Open DevTools for browser pane (for manual inspection) |
| `Cmd/Ctrl + W` | Close active sub-terminal tab (kill process) |
| `Cmd/Ctrl + \` | Toggle browser pane visibility (give terminal full width) |

All keyboard input goes to the focused terminal by default. Shortcuts are intercepted at the Electron level (globalShortcut or accelerator on menu items) before they reach xterm.js.

---

## Future Considerations (Not v1)

These are explicitly out of scope for the initial build but should not be designed against:

- **Multiple browser tabs**: Tab strip in the browser pane. Each tab is a separate BrowserView.
- **File tree panel**: Collapsible left sidebar showing the project file tree.
- **Integrated diff viewer**: Show file changes Claude is making in real time.
- **Session recording/replay**: Record terminal + browser activity for sharing or review.
- **Cloud/remote mode**: Connect to a remote machine's workbench instance via SSH tunnel.
- **Plugin system**: Let users add custom MCP tools to the workbench.
- **Theme customization**: User-selectable color schemes.

The architecture supports all of these without fundamental changes. The MCP tool surface is the extension point — adding capabilities means adding tools.
