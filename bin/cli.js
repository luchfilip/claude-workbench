#!/usr/bin/env node

'use strict';

const { spawn } = require('child_process');
const path = require('path');

// ---------------------------------------------------------------------------
// Resolve paths
// ---------------------------------------------------------------------------
const projectRoot = path.resolve(__dirname, '..');
const appEntry = path.join(projectRoot, 'src', 'main', 'index.js');

// ---------------------------------------------------------------------------
// Parse CLI arguments
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const args = argv.slice(2); // skip node and script path
  const parsed = { cwd: process.cwd(), port: null, cdpPort: null };
  const passthrough = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    if (arg.startsWith('--cwd=')) {
      parsed.cwd = arg.slice('--cwd='.length);
    } else if (arg === '--cwd' && args[i + 1]) {
      parsed.cwd = args[++i];
    } else if (arg.startsWith('--port=')) {
      parsed.port = arg.slice('--port='.length);
    } else if (arg === '--port' && args[i + 1]) {
      parsed.port = args[++i];
    } else if (arg.startsWith('--cdp-port=')) {
      parsed.cdpPort = arg.slice('--cdp-port='.length);
    } else if (arg === '--cdp-port' && args[i + 1]) {
      parsed.cdpPort = args[++i];
    } else {
      passthrough.push(arg);
    }
  }

  return { parsed, passthrough };
}

const { parsed, passthrough } = parseArgs(process.argv);

// ---------------------------------------------------------------------------
// Find the Electron binary
// ---------------------------------------------------------------------------
function findElectron() {
  // Try the project-local electron first
  try {
    const electronPath = require.resolve('electron', { paths: [projectRoot] });
    // The 'electron' package exports the path to the actual binary
    return require(electronPath);
  } catch (_err) {
    // Fallback: look for the binary in node_modules/.bin
    const binElectron = path.join(projectRoot, 'node_modules', '.bin', 'electron');
    return binElectron;
  }
}

const electronBin = findElectron();

// ---------------------------------------------------------------------------
// Build the argument list for Electron
// ---------------------------------------------------------------------------
const electronArgs = [appEntry];

electronArgs.push(`--cwd=${parsed.cwd}`);

if (parsed.port) {
  electronArgs.push(`--port=${parsed.port}`);
}

if (parsed.cdpPort) {
  electronArgs.push(`--cdp-port=${parsed.cdpPort}`);
}

// Append any extra arguments the user provided
electronArgs.push(...passthrough);

// ---------------------------------------------------------------------------
// Spawn Electron
// ---------------------------------------------------------------------------
const child = spawn(electronBin, electronArgs, {
  stdio: 'inherit',
  env: { ...process.env },
});

child.on('error', (err) => {
  console.error(`Failed to start Electron: ${err.message}`);
  process.exit(1);
});

child.on('close', (code) => {
  process.exit(code ?? 0);
});
