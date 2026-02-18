#!/usr/bin/env node

'use strict';

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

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

    if (arg === '--help' || arg === '-h') {
      console.log(`
Claude Workbench — visual dev environment for Claude Code

Usage:
  workbench [options]

Options:
  --cwd <path>        Project directory (default: current directory)
  --port <number>     Hint port for Claude to use
  --cdp-port <number> Chrome DevTools Protocol port (default: 9222)
  -h, --help          Show this help message
  -v, --version       Show version

Examples:
  workbench                        Open workbench in current directory
  workbench --cwd ~/my-project     Open workbench in a specific project
  workbench --port 3000            Hint a port for Claude
`);
      process.exit(0);
    }

    if (arg === '--version' || arg === '-v') {
      const pkg = require(path.join(projectRoot, 'package.json'));
      console.log(`claude-workbench v${pkg.version}`);
      process.exit(0);
    }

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

  // Resolve cwd to absolute path
  parsed.cwd = path.resolve(parsed.cwd);

  return { parsed, passthrough };
}

const { parsed, passthrough } = parseArgs(process.argv);

// Validate cwd exists
if (!fs.existsSync(parsed.cwd)) {
  console.error(`Error: directory does not exist: ${parsed.cwd}`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Find the Electron binary
// ---------------------------------------------------------------------------
function findElectron() {
  // The 'electron' package exports the path to the actual binary
  try {
    const electronPath = require.resolve('electron', { paths: [projectRoot] });
    return require(electronPath);
  } catch (_err) {
    // Fallback: look for the binary in node_modules/.bin
    const binElectron = path.join(projectRoot, 'node_modules', '.bin', 'electron');
    if (fs.existsSync(binElectron)) {
      return binElectron;
    }
    return null;
  }
}

const electronBin = findElectron();

if (!electronBin) {
  console.error(`Error: Electron not found. Try reinstalling:

  npm install -g claude-workbench
`);
  process.exit(1);
}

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
  if (err.code === 'ENOENT') {
    console.error(`Error: Electron binary not found at ${electronBin}

Try reinstalling: npm install -g claude-workbench`);
  } else {
    console.error(`Failed to start Electron: ${err.message}`);
  }
  process.exit(1);
});

child.on('close', (code) => {
  process.exit(code ?? 0);
});
