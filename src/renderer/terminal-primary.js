/**
 * terminal-primary.js — Primary xterm.js terminal component (CW-11).
 *
 * Globals expected (loaded via script tags before this file):
 *   window.Terminal             — from @xterm/xterm UMD
 *   window.FitAddon.FitAddon   — from @xterm/addon-fit UMD
 *   window.WebglAddon.WebglAddon — from @xterm/addon-webgl UMD
 *   window.WebLinksAddon.WebLinksAddon — from @xterm/addon-web-links UMD
 */

/**
 * Initialise the primary terminal inside the given container element.
 *
 * @param {HTMLElement} container - The #primary-terminal div.
 * @returns {{ term: Terminal, fitAddon: FitAddon }}
 */
function initPrimaryTerminal(container) {
  const term = new Terminal({
    fontSize: 13,
    fontFamily: "'JetBrains Mono', 'SF Mono', 'Fira Code', 'Cascadia Code', monospace",
    cursorBlink: true,
    scrollback: 10000,
    theme: {
      background: '#0a0a14',
      foreground: '#e0e0e0',
      cursor: '#5c6bc0',
      selectionBackground: 'rgba(92, 107, 192, 0.35)',
      black: '#0a0a14',
      red: '#ef5350',
      green: '#66bb6a',
      yellow: '#ffa726',
      blue: '#5c6bc0',
      magenta: '#ab47bc',
      cyan: '#26c6da',
      white: '#e0e0e0',
      brightBlack: '#8888aa',
      brightRed: '#ef5350',
      brightGreen: '#66bb6a',
      brightYellow: '#ffa726',
      brightBlue: '#5c6bc0',
      brightMagenta: '#ab47bc',
      brightCyan: '#26c6da',
      brightWhite: '#ffffff',
    },
  });

  // --- Addons ---
  const fitAddon = new FitAddon.FitAddon();
  term.loadAddon(fitAddon);

  // WebGL renderer (GPU-accelerated) — fall back gracefully
  try {
    const webglAddon = new WebglAddon.WebglAddon();
    webglAddon.onContextLoss(() => {
      webglAddon.dispose();
    });
    term.loadAddon(webglAddon);
  } catch (_) {
    // canvas renderer is fine
  }

  // Clickable URLs
  try {
    term.loadAddon(new WebLinksAddon.WebLinksAddon());
  } catch (_) {
    // non-critical
  }

  // --- Render ---
  term.open(container);
  fitAddon.fit();

  // --- IPC wiring ---
  if (window.workbench && window.workbench.terminal) {
    // Receive PTY output for the primary terminal
    window.workbench.terminal.onData((name, data) => {
      if (name === '__primary__') {
        term.write(data);
      }
    });

    // Send keystrokes to the primary PTY
    term.onData((data) => {
      window.workbench.terminal.sendInput('__primary__', data);
    });
  }

  // --- Resize handling ---
  const ro = new ResizeObserver(() => {
    fitAddon.fit();
    if (window.workbench && window.workbench.terminal) {
      window.workbench.terminal.resize('__primary__', term.cols, term.rows);
    }
  });
  ro.observe(container);

  return { term, fitAddon };
}
