/**
 * terminal-tabs.js — Sub-terminal tab management + xterm instance pooling
 *                    (CW-16, CW-17, CW-19).
 *
 * Globals expected (loaded via script tags before this file):
 *   window.Terminal             — from @xterm/xterm UMD
 *   window.FitAddon.FitAddon   — from @xterm/addon-fit UMD
 */

class SubTerminalManager {
  /**
   * @param {HTMLElement} tabStripEl   - The #tab-strip container.
   * @param {HTMLElement} viewEl       - The #sub-terminal-view container.
   * @param {SplitPane}   leftSplit    - Vertical SplitPane (to collapse/expand).
   */
  constructor(tabStripEl, viewEl, leftSplit) {
    this.tabStripEl = tabStripEl;
    this.viewEl = viewEl;
    this.leftSplit = leftSplit;

    /** @type {Map<string, { tabEl: HTMLElement, wrapperEl: HTMLElement, term: Terminal, fitAddon: FitAddon, status: string, exitCode: number|null }>} */
    this.tabs = new Map();
    /** @type {string|null} */
    this.activeTab = null;
  }

  /** Wire up IPC listeners. Call once after construction. */
  init() {
    if (!window.workbench || !window.workbench.terminal) return;

    window.workbench.terminal.onCreated((name) => {
      this.addTab(name);
    });

    window.workbench.terminal.onData((name, data) => {
      if (name === '__primary__') return;
      const tab = this.tabs.get(name);
      if (tab) {
        tab.term.write(data);
      }
    });

    window.workbench.terminal.onExit((name, code) => {
      this.updateTabStatus(name, code);
    });

    window.workbench.terminal.onKilled((name) => {
      this.removeTab(name);
    });
  }

  /**
   * Add a new sub-terminal tab.
   * @param {string} name - Unique tab name.
   */
  addTab(name) {
    if (this.tabs.has(name)) return;

    // --- xterm instance ---
    const term = new Terminal({
      fontSize: 13,
      fontFamily: "'JetBrains Mono', 'SF Mono', 'Fira Code', 'Cascadia Code', monospace",
      cursorBlink: true,
      scrollback: 5000,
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

    const fitAddon = new FitAddon.FitAddon();
    term.loadAddon(fitAddon);

    // Wrapper div: each terminal opens into its own wrapper. Show/hide to switch.
    const wrapperEl = document.createElement('div');
    wrapperEl.className = 'sub-terminal-wrapper';
    wrapperEl.style.width = '100%';
    wrapperEl.style.height = '100%';
    wrapperEl.style.display = 'none';
    this.viewEl.appendChild(wrapperEl);

    term.open(wrapperEl);

    // Send keystrokes to the sub-terminal PTY
    term.onData((data) => {
      if (window.workbench && window.workbench.terminal) {
        window.workbench.terminal.sendInput(name, data);
      }
    });

    // --- Tab button ---
    const tabEl = document.createElement('button');
    tabEl.className = 'tab';

    const statusDot = document.createElement('span');
    statusDot.className = 'tab-status running';
    tabEl.appendChild(statusDot);

    const label = document.createElement('span');
    label.className = 'tab-label';
    label.textContent = name;
    tabEl.appendChild(label);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'tab-close';
    closeBtn.textContent = '\u00d7';
    closeBtn.title = 'Kill & close';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.closeTab(name);
    });
    tabEl.appendChild(closeBtn);

    tabEl.addEventListener('click', () => {
      this.selectTab(name);
    });

    this.tabStripEl.appendChild(tabEl);

    // Store tab data
    this.tabs.set(name, {
      tabEl,
      wrapperEl,
      term,
      fitAddon,
      status: 'running',
      exitCode: null,
    });

    // Expand the left split if this is the first tab
    if (this.tabs.size === 1 && this.leftSplit.collapsed) {
      this.leftSplit.setCollapsed(false);
    }

    // Auto-select the new tab
    this.selectTab(name);
  }

  /**
   * Switch to a tab by name.
   * @param {string} name
   */
  selectTab(name) {
    const tab = this.tabs.get(name);
    if (!tab) return;

    // Hide all wrappers, deactivate all tab buttons
    for (const [n, t] of this.tabs) {
      t.wrapperEl.style.display = 'none';
      t.tabEl.classList.remove('active');
    }

    // Show selected
    tab.wrapperEl.style.display = '';
    tab.tabEl.classList.add('active');
    tab.fitAddon.fit();
    this.activeTab = name;

    // Notify main process
    if (window.workbench && window.workbench.terminal) {
      window.workbench.terminal.selectTab(name);
    }

    // Send resize so PTY knows the correct dimensions
    if (window.workbench && window.workbench.terminal) {
      window.workbench.terminal.resize(name, tab.term.cols, tab.term.rows);
    }
  }

  /**
   * Update tab status indicator after process exit.
   * @param {string} name
   * @param {number} exitCode
   */
  updateTabStatus(name, exitCode) {
    const tab = this.tabs.get(name);
    if (!tab) return;

    tab.status = 'exited';
    tab.exitCode = exitCode;

    const dot = tab.tabEl.querySelector('.tab-status');
    if (dot) {
      dot.className = 'tab-status ' + (exitCode === 0 ? 'exited-ok' : 'exited-error');
    }
  }

  /**
   * Close (and kill if still running) a tab.
   * @param {string} name
   */
  closeTab(name) {
    const tab = this.tabs.get(name);
    if (!tab) return;

    // Kill the process if still running
    if (tab.status === 'running' && window.workbench) {
      window.workbench.send('terminal:kill', name);
    }

    // Clean up xterm
    tab.term.dispose();
    tab.wrapperEl.remove();
    tab.tabEl.remove();
    this.tabs.delete(name);

    // If we closed the active tab, select another (or none)
    if (this.activeTab === name) {
      this.activeTab = null;
      const remaining = Array.from(this.tabs.keys());
      if (remaining.length > 0) {
        this.selectTab(remaining[remaining.length - 1]);
      }
    }

    // Collapse when no tabs remain
    if (this.tabs.size === 0) {
      this.leftSplit.setCollapsed(true);
    }
  }

  /** Select the previous tab relative to the active one. */
  selectPrevTab() {
    const names = Array.from(this.tabs.keys());
    if (names.length === 0) return;
    const idx = names.indexOf(this.activeTab);
    const prev = idx <= 0 ? names[names.length - 1] : names[idx - 1];
    this.selectTab(prev);
  }

  /** Select the next tab relative to the active one. */
  selectNextTab() {
    const names = Array.from(this.tabs.keys());
    if (names.length === 0) return;
    const idx = names.indexOf(this.activeTab);
    const next = idx >= names.length - 1 ? names[0] : names[idx + 1];
    this.selectTab(next);
  }

  /** Close the currently active tab. */
  closeActiveTab() {
    if (this.activeTab) {
      this.closeTab(this.activeTab);
    }
  }

  /**
   * Remove a tab that was killed externally (via MCP terminal_kill).
   * @param {string} name
   */
  removeTab(name) {
    const tab = this.tabs.get(name);
    if (!tab) return;

    tab.term.dispose();
    tab.wrapperEl.remove();
    tab.tabEl.remove();
    this.tabs.delete(name);

    if (this.activeTab === name) {
      this.activeTab = null;
      const remaining = Array.from(this.tabs.keys());
      if (remaining.length > 0) {
        this.selectTab(remaining[remaining.length - 1]);
      }
    }

    if (this.tabs.size === 0) {
      this.leftSplit.setCollapsed(true);
    }
  }
}
