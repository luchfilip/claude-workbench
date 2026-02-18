'use strict';

const pty = require('node-pty');
const RingBuffer = require('./ring-buffer');

const PRIMARY_NAME = '__primary__';

/**
 * Manages all PTY processes: one primary (Claude Code) and N sub-terminals.
 *
 * The primary PTY is always identified by the reserved name '__primary__'.
 * Sub-terminals are identified by user-chosen names (e.g., "dev", "tests").
 *
 * IPC flow:
 *   PTY data  →  webContents.send('terminal:data', name, data)
 *   PTY exit  →  webContents.send('terminal:exit', name, code)
 *   renderer  →  ipcMain handlers delegate to write() / resize()
 */
class PtyManager {
  constructor() {
    /** @type {Electron.WebContents | null} */
    this._webContents = null;

    // Primary PTY state
    this._primary = null;           // node-pty instance
    this._primaryCommand = null;
    this._primaryArgs = null;
    this._primaryOptions = null;
    this._primaryExited = false;

    // Sub-terminal PTYs: Map<name, { pty, buffer, status, exitCode, command, cwd }>
    this._tabs = new Map();
  }

  // =========================================================================
  // WebContents reference (set after BrowserWindow is created)
  // =========================================================================

  /**
   * Store the BrowserWindow's webContents so we can push IPC events.
   * @param {Electron.WebContents} wc
   */
  setWebContents(wc) {
    this._webContents = wc;
  }

  /** @private */
  _send(channel, ...args) {
    if (this._webContents && !this._webContents.isDestroyed()) {
      this._webContents.send(channel, ...args);
    }
  }

  // =========================================================================
  // Primary PTY (Claude Code / shell)
  // =========================================================================

  /**
   * Spawn the primary PTY.
   * @param {string} command  Shell or binary to run.
   * @param {string[]} args   Arguments.
   * @param {{ cwd?: string, env?: object, cols?: number, rows?: number }} options
   * @returns {import('node-pty').IPty}
   */
  createPrimary(command, args = [], options = {}) {
    this._primaryCommand = command;
    this._primaryArgs = args;
    this._primaryOptions = options;
    this._spawnPrimary();
    return this._primary;
  }

  /** @private */
  _spawnPrimary() {
    const { cwd, env, cols, rows } = this._primaryOptions;

    const ptyEnv = Object.assign({}, process.env, env || {}, {
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
    });

    this._primaryExited = false;

    this._primary = pty.spawn(this._primaryCommand, this._primaryArgs, {
      name: 'xterm-256color',
      cols: cols || 80,
      rows: rows || 24,
      cwd: cwd || process.cwd(),
      env: ptyEnv,
    });

    this._primary.onData((data) => {
      this._send('terminal:data', PRIMARY_NAME, data);
    });

    this._primary.onExit(({ exitCode }) => {
      this._primaryExited = true;
      const msg = `\r\n[Process exited with code ${exitCode}. Press Enter to restart.]\r\n`;
      this._send('terminal:data', PRIMARY_NAME, msg);
      this._send('terminal:exit', PRIMARY_NAME, exitCode);
    });
  }

  // =========================================================================
  // Sub-terminal PTYs
  // =========================================================================

  /**
   * Spawn a named sub-terminal running a shell command.
   * @param {string} name    Unique display name for the tab.
   * @param {string} command Shell command to execute.
   * @param {string} [cwd]   Working directory (defaults to project cwd).
   * @returns {{ name: string, pid: number, status: string }}
   */
  create(name, command, cwd) {
    const existing = this._tabs.get(name);
    if (existing && existing.status === 'running') {
      throw new Error(`Sub-terminal "${name}" is already running`);
    }

    // If a previous exited tab exists with this name, clean it up
    if (existing) {
      this._tabs.delete(name);
    }

    const shell = process.env.SHELL || 'bash';
    const ptyEnv = Object.assign({}, process.env, {
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
    });

    const ptyProcess = pty.spawn(shell, ['-c', command], {
      name: 'xterm-256color',
      cols: 80,
      rows: 24,
      cwd: cwd || process.env.WORKBENCH_CWD || process.cwd(),
      env: ptyEnv,
    });

    const buffer = new RingBuffer(10000);

    const tab = {
      pty: ptyProcess,
      buffer,
      status: 'running',
      exitCode: null,
      command,
      cwd: cwd || process.env.WORKBENCH_CWD || process.cwd(),
    };

    this._tabs.set(name, tab);

    // Pipe data to ring buffer AND renderer
    ptyProcess.onData((data) => {
      buffer.push(data);
      this._send('terminal:data', name, data);
    });

    ptyProcess.onExit(({ exitCode }) => {
      tab.status = 'exited';
      tab.exitCode = exitCode;
      this._send('terminal:exit', name, exitCode);
    });

    // Notify renderer about the new tab
    this._send('terminal:created', name);

    return { name, pid: ptyProcess.pid, status: 'running' };
  }

  /**
   * Read recent output from a sub-terminal's ring buffer.
   * @param {string} name   Tab name.
   * @param {number} [lines=50] Number of lines to return.
   * @returns {{ name: string, output: string, status: string, exitCode: number|null }}
   */
  read(name, lines = 50) {
    const tab = this._tabs.get(name);
    if (!tab) {
      throw new Error(`Sub-terminal "${name}" not found`);
    }

    const clamped = Math.min(Math.max(lines, 1), 500);

    return {
      name,
      output: tab.buffer.getCleanText(clamped),
      status: tab.status,
      exitCode: tab.exitCode,
    };
  }

  /**
   * Write data to a sub-terminal's stdin.
   * @param {string} name  Tab name.
   * @param {string} input Data to write (e.g., "ls\n" or "\x03" for Ctrl-C).
   */
  write(name, input) {
    if (name === PRIMARY_NAME) {
      if (!this._primary) {
        throw new Error('Primary PTY is not running');
      }
      // Handle restart on Enter after exit
      if (this._primaryExited) {
        if (input === '\r' || input === '\n') {
          this._spawnPrimary();
          return;
        }
      }
      this._primary.write(input);
      return;
    }

    const tab = this._tabs.get(name);
    if (!tab) {
      throw new Error(`Sub-terminal "${name}" not found`);
    }
    if (tab.status === 'exited') {
      throw new Error(`Sub-terminal "${name}" has already exited`);
    }
    tab.pty.write(input);
  }

  /**
   * Resize a PTY.
   * @param {string} name  Tab name or '__primary__'.
   * @param {number} cols  Columns.
   * @param {number} rows  Rows.
   */
  resize(name, cols, rows) {
    if (name === PRIMARY_NAME) {
      if (this._primary && !this._primaryExited) {
        this._primary.resize(cols, rows);
      }
      return;
    }

    const tab = this._tabs.get(name);
    if (tab && tab.status === 'running') {
      tab.pty.resize(cols, rows);
    }
  }

  /**
   * Kill a sub-terminal process.
   * @param {string} name   Tab name.
   * @param {string} [signal='SIGTERM'] Signal to send.
   */
  kill(name, signal = 'SIGTERM') {
    const tab = this._tabs.get(name);
    if (!tab) {
      throw new Error(`Sub-terminal "${name}" not found`);
    }
    if (tab.status === 'running') {
      tab.pty.kill(signal);
    }
    this._send('terminal:killed', name);
  }

  /**
   * List all sub-terminals and their status.
   * @returns {Array<{ name: string, pid: number, status: string, exitCode: number|null }>}
   */
  list() {
    const result = [];
    for (const [name, tab] of this._tabs) {
      result.push({
        name,
        pid: tab.pty.pid,
        status: tab.status,
        exitCode: tab.exitCode,
      });
    }
    return result;
  }

  // =========================================================================
  // IPC handler wiring (called from index.js)
  // =========================================================================

  /**
   * Register ipcMain handlers that delegate to this manager.
   * @param {Electron.IpcMain} ipcMain
   */
  registerIpcHandlers(ipcMain) {
    ipcMain.on('terminal:input', (_event, name, data) => {
      try {
        this.write(name, data);
      } catch (_err) {
        // Silently ignore writes to dead/unknown terminals
      }
    });

    ipcMain.on('terminal:resize', (_event, name, cols, rows) => {
      this.resize(name, cols, rows);
    });
  }

  // =========================================================================
  // Cleanup
  // =========================================================================

  /**
   * Kill all PTYs. Call this on app quit.
   */
  destroy() {
    // Kill primary
    if (this._primary) {
      try {
        this._primary.kill();
      } catch (_e) { /* already dead */ }
      this._primary = null;
    }

    // Kill all sub-terminals
    for (const [name, tab] of this._tabs) {
      if (tab.status === 'running') {
        try {
          tab.pty.kill();
        } catch (_e) { /* already dead */ }
      }
    }
    this._tabs.clear();
  }
}

module.exports = PtyManager;
