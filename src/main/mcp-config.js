'use strict';

const net = require('net');
const fs = require('fs');
const path = require('path');

/**
 * Manages the MCP server configuration and the IPC Unix domain socket
 * that bridges the standalone mcp-server.js process to the Electron
 * main process managers (PtyManager, BrowserManager, CdpBridge).
 *
 * Lifecycle:
 *   const mcpConfig = new McpConfig(ptyManager, browserManager, cdpBridge);
 *   const configPath = await mcpConfig.start();
 *   // ... use configPath when spawning Claude Code ...
 *   await mcpConfig.stop();
 */
class McpConfig {
  /**
   * @param {import('./pty-manager')} ptyManager
   * @param {import('./browser-manager')} browserManager
   * @param {import('./cdp-bridge')} cdpBridge
   */
  constructor(ptyManager, browserManager, cdpBridge) {
    this._ptyManager = ptyManager;
    this._browserManager = browserManager;
    this._cdpBridge = cdpBridge;

    /** @type {string} Unix domain socket path */
    this.ipcPath = `/tmp/workbench-ipc-${process.pid}.sock`;

    /** @type {string} MCP config JSON file path */
    this.configPath = `/tmp/workbench-mcp-${process.pid}.json`;

    /** @type {net.Server | null} */
    this._server = null;

    /** @type {Set<net.Socket>} Connected MCP server clients */
    this._clients = new Set();
  }

  // ===========================================================================
  // Start / Stop
  // ===========================================================================

  /**
   * Start the IPC socket server and write the MCP config file.
   * @returns {Promise<string>} The path to the MCP config JSON file.
   */
  async start() {
    // Clean up any stale socket from a previous crash
    this._cleanSocket();

    await this._startSocketServer();
    this._writeConfigFile();

    return this.configPath;
  }

  /**
   * Return the MCP config file path.
   * @returns {string}
   */
  getConfigPath() {
    return this.configPath;
  }

  /**
   * Stop the IPC socket server and clean up temp files.
   */
  async stop() {
    // Close all client connections
    for (const client of this._clients) {
      client.destroy();
    }
    this._clients.clear();

    // Close the server
    if (this._server) {
      await new Promise((resolve) => {
        this._server.close(() => resolve());
      });
      this._server = null;
    }

    // Delete config file
    try {
      fs.unlinkSync(this.configPath);
    } catch (_e) { /* already gone */ }

    // Delete socket file
    this._cleanSocket();
  }

  // ===========================================================================
  // IPC Socket Server
  // ===========================================================================

  /**
   * Create and start the Unix domain socket server.
   * @returns {Promise<void>}
   * @private
   */
  _startSocketServer() {
    return new Promise((resolve, reject) => {
      this._server = net.createServer((socket) => {
        this._handleClient(socket);
      });

      this._server.on('error', (err) => {
        console.error('[McpConfig] Socket server error:', err.message);
        reject(err);
      });

      this._server.listen(this.ipcPath, () => {
        console.log(`[McpConfig] IPC socket listening at ${this.ipcPath}`);
        resolve();
      });
    });
  }

  /**
   * Handle an incoming client connection from mcp-server.js.
   * @param {net.Socket} socket
   * @private
   */
  _handleClient(socket) {
    this._clients.add(socket);
    let buffer = '';

    console.log('[McpConfig] MCP server process connected.');

    socket.on('data', (chunk) => {
      buffer += chunk.toString();

      // Process newline-delimited JSON messages
      let newlineIdx;
      while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);

        if (!line) continue;

        let msg;
        try {
          msg = JSON.parse(line);
        } catch (err) {
          console.error('[McpConfig] Invalid IPC JSON from client:', line);
          continue;
        }

        this._handleToolCall(socket, msg);
      }
    });

    socket.on('error', (err) => {
      console.error('[McpConfig] Client socket error:', err.message);
    });

    socket.on('close', () => {
      this._clients.delete(socket);
      console.log('[McpConfig] MCP server process disconnected.');
    });
  }

  /**
   * Route a tool call to the appropriate manager and send the result back.
   * @param {net.Socket} socket  The client socket to reply on.
   * @param {{ id: number, method: string, params: object }} msg
   * @private
   */
  async _handleToolCall(socket, msg) {
    const { id, method, params } = msg;

    try {
      const result = await this._dispatch(method, params || {});
      this._sendToClient(socket, { id, result });
    } catch (err) {
      this._sendToClient(socket, { id, error: err.message });
    }
  }

  /**
   * Dispatch a tool call to the correct manager method.
   * @param {string} method  Tool name.
   * @param {object} params  Tool input.
   * @returns {Promise<any>}
   * @private
   */
  async _dispatch(method, params) {
    switch (method) {
      // ------ Terminal tools → PtyManager ------

      case 'terminal_create':
        return this._ptyManager.create(params.name, params.command, params.cwd);

      case 'terminal_read':
        return this._ptyManager.read(params.name, params.lines);

      case 'terminal_write': {
        this._ptyManager.write(params.name, params.input);
        return { success: true };
      }

      case 'terminal_kill': {
        this._ptyManager.kill(params.name, params.signal);
        return { success: true };
      }

      case 'terminal_list':
        return { terminals: this._ptyManager.list() };

      // ------ Browser tools → BrowserManager / CdpBridge ------

      case 'browser_navigate':
        return this._browserManager.navigate(params.url);

      case 'browser_snapshot':
        return this._cdpBridge.getSnapshot();

      case 'browser_screenshot':
        return this._cdpBridge.screenshot({
          width: params.width,
          height: params.height,
          fullPage: params.fullPage,
        });

      case 'browser_console':
        return this._cdpBridge.getConsoleMessages(params.clear);

      case 'browser_network':
        return this._cdpBridge.getNetworkRequests(params.clear);

      case 'browser_evaluate':
        return this._cdpBridge.evaluate(params.expression);

      default:
        throw new Error(`Unknown tool: ${method}`);
    }
  }

  /**
   * Send a newline-delimited JSON response to a client socket.
   * @param {net.Socket} socket
   * @param {object} msg
   * @private
   */
  _sendToClient(socket, msg) {
    if (socket.writable) {
      socket.write(JSON.stringify(msg) + '\n');
    }
  }

  // ===========================================================================
  // Config file
  // ===========================================================================

  /**
   * Write the MCP config JSON file that tells Claude Code how to spawn the
   * MCP server process.
   * @private
   */
  _writeConfigFile() {
    const mcpServerPath = path.join(__dirname, 'mcp-server.js');

    const config = {
      mcpServers: {
        workbench: {
          command: 'node',
          args: [mcpServerPath],
          env: {
            WORKBENCH_IPC_PATH: this.ipcPath,
          },
        },
      },
    };

    fs.writeFileSync(this.configPath, JSON.stringify(config, null, 2), 'utf8');
    console.log(`[McpConfig] Wrote MCP config to ${this.configPath}`);
  }

  // ===========================================================================
  // Helpers
  // ===========================================================================

  /**
   * Remove a stale socket file if it exists.
   * @private
   */
  _cleanSocket() {
    try {
      fs.unlinkSync(this.ipcPath);
    } catch (_e) { /* doesn't exist */ }
  }
}

module.exports = McpConfig;
