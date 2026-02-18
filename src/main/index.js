const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const path = require('path');
const PtyManager = require('./pty-manager');
const BrowserManager = require('./browser-manager');
const CdpBridge = require('./cdp-bridge');
const McpConfig = require('./mcp-config');

// ---------------------------------------------------------------------------
// CLI argument parsing
// ---------------------------------------------------------------------------
function parseArgs() {
  const args = process.argv.slice(1); // skip electron binary
  const parsed = { cwd: null, port: null, cdpPort: 9222 };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--cwd=')) {
      parsed.cwd = arg.slice('--cwd='.length);
    } else if (arg === '--cwd' && args[i + 1]) {
      parsed.cwd = args[++i];
    } else if (arg.startsWith('--port=')) {
      parsed.port = parseInt(arg.slice('--port='.length), 10);
    } else if (arg === '--port' && args[i + 1]) {
      parsed.port = parseInt(args[++i], 10);
    } else if (arg.startsWith('--cdp-port=')) {
      parsed.cdpPort = parseInt(arg.slice('--cdp-port='.length), 10);
    } else if (arg === '--cdp-port' && args[i + 1]) {
      parsed.cdpPort = parseInt(args[++i], 10);
    }
  }

  // Default cwd to the directory the process was launched from
  if (!parsed.cwd) {
    parsed.cwd = process.cwd();
  }

  return parsed;
}

const cliArgs = parseArgs();

// Derive project folder name for the title bar
const projectFolderName = path.basename(cliArgs.cwd);

// Set environment variables visible to renderer & child processes
process.env.WORKBENCH = '1';
if (cliArgs.port) {
  process.env.WORKBENCH_PORT = String(cliArgs.port);
}
process.env.WORKBENCH_CDP_PORT = String(cliArgs.cdpPort);
process.env.WORKBENCH_CWD = cliArgs.cwd;

// ---------------------------------------------------------------------------
// Append remote-debugging-port to Chromium flags (must happen before app ready)
// ---------------------------------------------------------------------------
app.commandLine.appendSwitch('remote-debugging-port', String(cliArgs.cdpPort));

// ---------------------------------------------------------------------------
// Single-instance lock – second launch opens a new window instead
// ---------------------------------------------------------------------------
const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
}

// ---------------------------------------------------------------------------
// Managers
// ---------------------------------------------------------------------------
const ptyManager = new PtyManager();
let browserManager = null;
let cdpBridge = null;
let mcpConfig = null;

// ---------------------------------------------------------------------------
// Window management
// ---------------------------------------------------------------------------
let mainWindow = null;

function createWindow() {
  const isMac = process.platform === 'darwin';

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: `Claude Workbench \u2014 ${projectFolderName}`,

    // Frameless with platform-appropriate style
    ...(isMac
      ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 12, y: 12 } }
      : { frame: false }),

    backgroundColor: '#0a0a14',

    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false, // needed for node-pty IPC in preload
      preload: path.join(__dirname, '..', 'preload.js'),
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------
app.whenReady().then(async () => {
  createWindow();

  // Wire PTY manager to the renderer's webContents
  ptyManager.setWebContents(mainWindow.webContents);
  ptyManager.registerIpcHandlers(ipcMain);

  // Create BrowserView + CDP bridge
  browserManager = new BrowserManager(mainWindow);
  browserManager.setRendererWebContents(mainWindow.webContents);
  browserManager.create();
  browserManager.registerIpcHandlers(ipcMain);

  cdpBridge = new CdpBridge(browserManager);
  cdpBridge.attach().catch((err) => {
    console.error('[main] CDP attach failed:', err.message);
  });

  // --- Application menu with keyboard shortcuts (CW-35) ---
  const menuTemplate = [
    ...(process.platform === 'darwin' ? [{
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }] : []),
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Focus Primary Terminal',
          accelerator: 'CmdOrCtrl+1',
          click: () => mainWindow?.webContents.send('shortcut:focus', 'primary'),
        },
        {
          label: 'Focus Sub-Terminal',
          accelerator: 'CmdOrCtrl+2',
          click: () => mainWindow?.webContents.send('shortcut:focus', 'subterminal'),
        },
        {
          label: 'Focus URL Bar',
          accelerator: 'CmdOrCtrl+3',
          click: () => mainWindow?.webContents.send('shortcut:focus', 'urlbar'),
        },
        { type: 'separator' },
        {
          label: 'Previous Sub-Terminal Tab',
          accelerator: 'CmdOrCtrl+Shift+[',
          click: () => mainWindow?.webContents.send('shortcut:tab', 'prev'),
        },
        {
          label: 'Next Sub-Terminal Tab',
          accelerator: 'CmdOrCtrl+Shift+]',
          click: () => mainWindow?.webContents.send('shortcut:tab', 'next'),
        },
        { type: 'separator' },
        {
          label: 'Reload Browser Pane',
          accelerator: 'CmdOrCtrl+R',
          click: () => {
            if (browserManager) browserManager.reload();
          },
        },
        {
          label: 'Toggle Browser Pane',
          accelerator: 'CmdOrCtrl+\\',
          click: () => mainWindow?.webContents.send('shortcut:toggle-browser'),
        },
        {
          label: 'Browser DevTools',
          accelerator: 'CmdOrCtrl+Shift+I',
          click: () => {
            if (browserManager) {
              const wc = browserManager.getWebContents();
              if (wc) wc.openDevTools({ mode: 'detach' });
            }
          },
        },
      ],
    },
    {
      label: 'Terminal',
      submenu: [
        {
          label: 'Close Active Tab',
          accelerator: 'CmdOrCtrl+W',
          click: () => mainWindow?.webContents.send('shortcut:close-tab'),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate));

  // Start MCP config/IPC server
  mcpConfig = new McpConfig(ptyManager, browserManager, cdpBridge);
  const configPath = await mcpConfig.start();

  // System prompt telling Claude about the workbench tools
  const workbenchPrompt = [
    'You are running inside Claude Workbench — a desktop app with a terminal on the left and a real browser on the right.',
    'You have MCP tools from the "workbench" server to control both sides:',
    '',
    'TERMINAL TOOLS (spawn sub-terminal tabs visible to the user):',
    '- terminal_create: Spawn a named sub-terminal tab (e.g. "dev", "tests"). Use this instead of background Bash for long-running processes.',
    '- terminal_read: Read recent output from a sub-terminal tab.',
    '- terminal_write: Send input/keystrokes to a sub-terminal. Use "\\n" for Enter.',
    '- terminal_kill: Kill a sub-terminal process.',
    '- terminal_list: List all sub-terminals and their status.',
    '',
    'BROWSER TOOLS (control the browser pane on the right):',
    '- browser_navigate: Navigate the browser to a URL. Use this to show the user their app (e.g. "http://localhost:3000").',
    '- browser_snapshot: Get the accessibility tree of the current page. Use this to "see" page structure.',
    '- browser_screenshot: Capture a PNG screenshot of the browser pane.',
    '- browser_console: Read console messages (errors, warnings, logs) from the browser.',
    '- browser_network: Read captured network requests from the browser.',
    '- browser_evaluate: Execute JavaScript in the browser page context.',
    '',
    'WORKFLOW: When the user asks you to run a project:',
    '1. Use terminal_create to start dev servers (the tab appears in the UI for the user to see)',
    '2. Use terminal_read to check when the server is ready',
    '3. Use browser_navigate to open the app URL in the browser pane',
    '4. Use browser_screenshot or browser_snapshot to verify it loaded',
    '5. Report what you see to the user',
    '',
    'IMPORTANT: Always prefer terminal_create over Bash for processes that produce ongoing output (dev servers, watchers, test runners). The user can see these as tabs.',
  ].join('\n');

  // Determine Claude Code command and arguments
  const claudeCmd = 'claude';
  const claudeArgs = [
    '--dangerously-skip-permissions',
    '--mcp-config', configPath,
    '--append-system-prompt', workbenchPrompt,
  ];

  // Environment for Claude Code
  const claudeEnv = {
    WORKBENCH: '1',
    WORKBENCH_CDP_PORT: String(cliArgs.cdpPort),
  };
  if (cliArgs.port) {
    claudeEnv.WORKBENCH_PORT = String(cliArgs.port);
  }

  try {
    ptyManager.createPrimary(claudeCmd, claudeArgs, {
      cwd: cliArgs.cwd,
      env: claudeEnv,
      cols: 80,
      rows: 24,
    });
  } catch (err) {
    // Fallback to plain shell if claude isn't installed
    console.error('[main] Claude Code not found, falling back to shell:', err.message);
    const shell = process.env.SHELL || '/bin/bash';
    ptyManager.createPrimary(shell, [], {
      cwd: cliArgs.cwd,
      cols: 80,
      rows: 24,
    });
  }

  app.on('activate', () => {
    // macOS: re-create window when dock icon is clicked and no windows exist
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('second-instance', (_event, argv) => {
  // Another workbench invocation – bring existing window to front
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.on('window-all-closed', () => {
  // On macOS apps typically stay open until Cmd+Q
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (mcpConfig) mcpConfig.stop();
  ptyManager.destroy();
  if (cdpBridge) cdpBridge.detach();
  if (browserManager) browserManager.destroy();
});

// ---------------------------------------------------------------------------
// IPC handlers — Window controls
// ---------------------------------------------------------------------------
ipcMain.on('window:minimize', () => {
  if (mainWindow) mainWindow.minimize();
});

ipcMain.on('window:maximize', () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
  } else {
    mainWindow.maximize();
  }
});

ipcMain.on('window:close', () => {
  if (mainWindow) mainWindow.close();
});

// ---------------------------------------------------------------------------
// IPC handlers — Terminal (additional)
// ---------------------------------------------------------------------------
ipcMain.on('terminal:select', (_event, name) => {
  // Renderer-only concern (which tab is visible). No main-process action needed.
});

ipcMain.on('terminal:kill', (_event, name) => {
  try {
    ptyManager.kill(name);
  } catch (_err) {
    // Silently ignore kills on unknown terminals
  }
});

// ---------------------------------------------------------------------------
// IPC handlers — Browser pane
// ---------------------------------------------------------------------------
// 'browser:navigate', 'browser:back', 'browser:forward', 'browser:reload',
// and 'browser:resize' are registered by
// browserManager.registerIpcHandlers(ipcMain) during app.whenReady().
