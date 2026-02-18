#!/usr/bin/env node
'use strict';

/**
 * MCP Server for Claude Workbench.
 *
 * This is a standalone Node.js script that:
 *   1. Reads MCP JSON-RPC 2.0 messages from stdin (newline-delimited)
 *   2. Connects to the Electron main process via a Unix domain socket
 *      (path provided in WORKBENCH_IPC_PATH env var)
 *   3. Forwards tool calls to the main process via the socket
 *   4. Returns tool results to Claude Code via stdout
 *
 * Crash recovery (CW-33):
 *   - Reconnects to the IPC socket with exponential backoff on disconnect
 *   - Exits gracefully when stdin closes
 */

const net = require('net');
const path = require('path');

// ---------------------------------------------------------------------------
// Tool definitions — all 11 tools with JSON Schema input descriptions
// ---------------------------------------------------------------------------

const TOOLS = [
  {
    name: 'terminal_create',
    description: 'Spawn a new named sub-terminal running a command.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Display name for the tab. Must be unique.' },
        command: { type: 'string', description: 'Shell command to execute (e.g., "npm run dev").' },
        cwd: { type: 'string', description: 'Working directory. Default: project root.' },
      },
      required: ['name', 'command'],
    },
  },
  {
    name: 'terminal_read',
    description: 'Read recent output from a named sub-terminal.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Tab name.' },
        lines: { type: 'number', description: 'Number of lines to return. Default: 50. Max: 500.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'terminal_write',
    description: 'Send input to a running sub-terminal. Use "\\n" for Enter, "\\x03" for Ctrl+C.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Tab name.' },
        input: { type: 'string', description: 'Data to write.' },
      },
      required: ['name', 'input'],
    },
  },
  {
    name: 'terminal_kill',
    description: 'Kill the process in a sub-terminal.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Tab name.' },
        signal: { type: 'string', description: 'Signal to send. Default: "SIGTERM". Options: "SIGTERM", "SIGKILL", "SIGINT".' },
      },
      required: ['name'],
    },
  },
  {
    name: 'terminal_list',
    description: 'List all sub-terminals and their status.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'browser_navigate',
    description: 'Navigate the browser pane to a URL.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Full URL, e.g., "http://localhost:3000/dashboard".' },
      },
      required: ['url'],
    },
  },
  {
    name: 'browser_snapshot',
    description: 'Get the accessibility tree of the current page. This is how you "see" the page structure without screenshots.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'browser_screenshot',
    description: 'Capture the browser pane as a PNG image.',
    inputSchema: {
      type: 'object',
      properties: {
        width: { type: 'number', description: 'Viewport width to set before capture.' },
        height: { type: 'number', description: 'Viewport height to set before capture.' },
        fullPage: { type: 'boolean', description: 'Capture full scrollable page. Default: false.' },
      },
    },
  },
  {
    name: 'browser_console',
    description: 'Read console messages captured from the browser pane.',
    inputSchema: {
      type: 'object',
      properties: {
        clear: { type: 'boolean', description: 'Clear the message buffer after reading. Default: false.' },
      },
    },
  },
  {
    name: 'browser_network',
    description: 'Read captured network requests from the browser pane.',
    inputSchema: {
      type: 'object',
      properties: {
        clear: { type: 'boolean', description: 'Clear after reading. Default: false.' },
      },
    },
  },
  {
    name: 'browser_evaluate',
    description: 'Execute JavaScript in the browser page context and return the result.',
    inputSchema: {
      type: 'object',
      properties: {
        expression: { type: 'string', description: 'JavaScript expression to evaluate.' },
      },
      required: ['expression'],
    },
  },
];

// ---------------------------------------------------------------------------
// Server info returned on initialize
// ---------------------------------------------------------------------------

const SERVER_INFO = {
  name: 'workbench',
  version: '1.0.0',
};

const SERVER_CAPABILITIES = {
  tools: {},
};

// ---------------------------------------------------------------------------
// IPC socket connection to Electron main process
// ---------------------------------------------------------------------------

const IPC_PATH = process.env.WORKBENCH_IPC_PATH;

if (!IPC_PATH) {
  process.stderr.write('[mcp-server] WORKBENCH_IPC_PATH not set. Cannot connect to Electron.\n');
  process.exit(1);
}

/** @type {net.Socket | null} */
let ipcSocket = null;

/** @type {boolean} */
let ipcConnected = false;

/** @type {boolean} */
let shuttingDown = false;

/** Pending IPC requests awaiting response: id → { resolve, reject, timer } */
const pendingIpc = new Map();

/** Monotonically increasing IPC request id */
let nextIpcId = 1;

/** Reconnection state */
let reconnectAttempt = 0;
const MAX_RECONNECT_DELAY = 10000; // 10 s

/** Buffer for partial IPC messages (newline-delimited JSON) */
let ipcInputBuffer = '';

/**
 * Connect (or reconnect) to the Electron main process IPC socket.
 * @returns {Promise<void>}
 */
function connectIpc() {
  return new Promise((resolve, reject) => {
    if (ipcSocket) {
      ipcSocket.removeAllListeners();
      ipcSocket.destroy();
      ipcSocket = null;
    }

    ipcSocket = net.createConnection({ path: IPC_PATH }, () => {
      ipcConnected = true;
      reconnectAttempt = 0;
      ipcInputBuffer = '';
      process.stderr.write('[mcp-server] Connected to Electron IPC socket.\n');
      resolve();
    });

    ipcSocket.on('data', (chunk) => {
      ipcInputBuffer += chunk.toString();
      processIpcBuffer();
    });

    ipcSocket.on('error', (err) => {
      process.stderr.write(`[mcp-server] IPC socket error: ${err.message}\n`);
      if (!ipcConnected) {
        reject(err);
      }
    });

    ipcSocket.on('close', () => {
      const wasConnected = ipcConnected;
      ipcConnected = false;
      ipcSocket = null;

      // Reject all pending IPC requests
      for (const [id, pending] of pendingIpc) {
        clearTimeout(pending.timer);
        pending.reject(new Error('IPC socket disconnected'));
      }
      pendingIpc.clear();

      if (wasConnected && !shuttingDown) {
        scheduleReconnect();
      }
    });
  });
}

/**
 * Schedule a reconnection with exponential backoff.
 */
function scheduleReconnect() {
  reconnectAttempt++;
  const delay = Math.min(100 * Math.pow(2, reconnectAttempt), MAX_RECONNECT_DELAY);
  process.stderr.write(`[mcp-server] Reconnecting in ${delay} ms (attempt ${reconnectAttempt})...\n`);

  setTimeout(() => {
    if (shuttingDown) return;
    connectIpc().catch(() => {
      // connectIpc rejection triggers 'close', which schedules another reconnect
    });
  }, delay);
}

/**
 * Process the IPC input buffer, extracting complete newline-delimited JSON messages.
 */
function processIpcBuffer() {
  let newlineIdx;
  while ((newlineIdx = ipcInputBuffer.indexOf('\n')) !== -1) {
    const line = ipcInputBuffer.slice(0, newlineIdx).trim();
    ipcInputBuffer = ipcInputBuffer.slice(newlineIdx + 1);

    if (!line) continue;

    let msg;
    try {
      msg = JSON.parse(line);
    } catch (err) {
      process.stderr.write(`[mcp-server] Invalid IPC JSON: ${line}\n`);
      continue;
    }

    // Route response to the pending request
    const pending = pendingIpc.get(msg.id);
    if (pending) {
      pendingIpc.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(new Error(msg.error));
      } else {
        pending.resolve(msg.result);
      }
    }
  }
}

/**
 * Send a tool call to the Electron main process via IPC and wait for the response.
 * @param {string} method  Tool name (e.g., 'terminal_create').
 * @param {object} params  Tool input parameters.
 * @returns {Promise<any>}
 */
function ipcCall(method, params) {
  return new Promise((resolve, reject) => {
    if (!ipcConnected || !ipcSocket) {
      return reject(new Error('Not connected to Electron main process'));
    }

    const id = nextIpcId++;
    const timeout = 60000; // 60 s per tool call

    const timer = setTimeout(() => {
      pendingIpc.delete(id);
      reject(new Error(`IPC call ${method} timed out after ${timeout} ms`));
    }, timeout);

    pendingIpc.set(id, { resolve, reject, timer });

    const payload = JSON.stringify({ id, method, params }) + '\n';
    ipcSocket.write(payload);
  });
}

// ---------------------------------------------------------------------------
// MCP stdio protocol — read from stdin, write to stdout
// ---------------------------------------------------------------------------

let stdinBuffer = '';

/**
 * Write a JSON-RPC response to stdout.
 * @param {object} msg
 */
function sendResponse(msg) {
  const data = JSON.stringify(msg) + '\n';
  process.stdout.write(data);
}

/**
 * Handle a parsed MCP JSON-RPC request.
 * @param {object} msg
 */
async function handleMcpMessage(msg) {
  const { id, method, params } = msg;

  // Notifications (no id) — acknowledge silently
  if (id === undefined || id === null) {
    // notifications/initialized, etc.
    return;
  }

  switch (method) {
    case 'initialize':
      sendResponse({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: SERVER_CAPABILITIES,
          serverInfo: SERVER_INFO,
        },
      });
      break;

    case 'ping':
      sendResponse({ jsonrpc: '2.0', id, result: {} });
      break;

    case 'tools/list':
      sendResponse({
        jsonrpc: '2.0',
        id,
        result: { tools: TOOLS },
      });
      break;

    case 'tools/call':
      await handleToolCall(id, params);
      break;

    default:
      sendResponse({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
      break;
  }
}

/**
 * Handle a tools/call request by forwarding to Electron via IPC.
 * @param {number|string} id  JSON-RPC request id.
 * @param {object} params     { name: string, arguments: object }
 */
async function handleToolCall(id, params) {
  const toolName = params && params.name;
  const toolArgs = params && params.arguments || {};

  if (!toolName) {
    sendResponse({
      jsonrpc: '2.0',
      id,
      error: { code: -32602, message: 'Missing tool name in tools/call' },
    });
    return;
  }

  // Verify tool exists
  const toolDef = TOOLS.find((t) => t.name === toolName);
  if (!toolDef) {
    sendResponse({
      jsonrpc: '2.0',
      id,
      error: { code: -32602, message: `Unknown tool: ${toolName}` },
    });
    return;
  }

  try {
    const result = await ipcCall(toolName, toolArgs);

    // MCP tools/call returns content as an array of content blocks
    sendResponse({
      jsonrpc: '2.0',
      id,
      result: {
        content: [
          {
            type: 'text',
            text: typeof result === 'string' ? result : JSON.stringify(result, null, 2),
          },
        ],
      },
    });
  } catch (err) {
    sendResponse({
      jsonrpc: '2.0',
      id,
      result: {
        content: [
          { type: 'text', text: `Error: ${err.message}` },
        ],
        isError: true,
      },
    });
  }
}

/**
 * Process the stdin buffer, extracting complete newline-delimited JSON messages.
 */
function processStdinBuffer() {
  let newlineIdx;
  while ((newlineIdx = stdinBuffer.indexOf('\n')) !== -1) {
    const line = stdinBuffer.slice(0, newlineIdx).trim();
    stdinBuffer = stdinBuffer.slice(newlineIdx + 1);

    if (!line) continue;

    let msg;
    try {
      msg = JSON.parse(line);
    } catch (err) {
      process.stderr.write(`[mcp-server] Invalid JSON-RPC from stdin: ${line}\n`);
      sendResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      });
      continue;
    }

    handleMcpMessage(msg).catch((err) => {
      process.stderr.write(`[mcp-server] Unhandled error: ${err.message}\n`);
      if (msg.id !== undefined && msg.id !== null) {
        sendResponse({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32603, message: `Internal error: ${err.message}` },
        });
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  // Connect to the Electron main process
  try {
    await connectIpc();
  } catch (err) {
    process.stderr.write(`[mcp-server] Initial IPC connection failed: ${err.message}\n`);
    // Will keep trying via scheduleReconnect (triggered by 'close' event)
  }

  // Read newline-delimited JSON from stdin
  process.stdin.setEncoding('utf8');

  process.stdin.on('data', (chunk) => {
    stdinBuffer += chunk;
    processStdinBuffer();
  });

  process.stdin.on('end', () => {
    process.stderr.write('[mcp-server] stdin closed. Shutting down.\n');
    shutdown();
  });

  process.stdin.on('error', (err) => {
    process.stderr.write(`[mcp-server] stdin error: ${err.message}\n`);
    shutdown();
  });
}

function shutdown() {
  shuttingDown = true;

  // Reject all pending requests
  for (const [id, pending] of pendingIpc) {
    clearTimeout(pending.timer);
    pending.reject(new Error('Server shutting down'));
  }
  pendingIpc.clear();

  if (ipcSocket) {
    ipcSocket.destroy();
    ipcSocket = null;
  }

  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

main();
