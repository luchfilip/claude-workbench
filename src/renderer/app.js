/**
 * App — Root component. Assembles the full layout on DOMContentLoaded.
 *
 * Component tree:
 *   TitleBar
 *   SplitPane (horizontal, 33%/67%)
 *     LeftColumn:
 *       SplitPane (vertical, 65%/35%, collapseSecond=true)
 *         PrimaryTerminal container
 *         SubTerminalArea:
 *           TabStrip container
 *           SubTerminalView container
 *     RightColumn:
 *       BrowserToolbar container
 *       BrowserPane container
 */

document.addEventListener('DOMContentLoaded', () => {
  // --- Title Bar ---
  const titlebarEl = document.getElementById('titlebar');
  initTitleBar(titlebarEl);

  // --- Main horizontal split: left (terminals) / right (browser) ---
  const mainContent = document.getElementById('main-content');

  const mainSplit = new SplitPane({
    container: mainContent,
    direction: 'horizontal',
    defaultSplit: 0.33,
    minFirst: 200,
    minSecond: 300,
  });

  // --- Left column: vertical split for primary terminal / sub-terminals ---
  const leftColumn = document.createElement('div');
  leftColumn.className = 'left-column';
  mainSplit.firstPane.appendChild(leftColumn);

  const leftSplit = new SplitPane({
    container: leftColumn,
    direction: 'vertical',
    defaultSplit: 0.65,
    minFirst: 100,
    minSecond: 60,
    collapseSecond: true,
  });

  // Primary terminal container
  const primaryTerminal = document.createElement('div');
  primaryTerminal.id = 'primary-terminal';
  leftSplit.firstPane.appendChild(primaryTerminal);

  // Sub-terminal area: tab strip + terminal view
  const subArea = document.createElement('div');
  subArea.className = 'sub-terminal-area';
  leftSplit.secondPane.appendChild(subArea);

  const tabStrip = document.createElement('div');
  tabStrip.id = 'tab-strip';
  subArea.appendChild(tabStrip);

  const subTerminalView = document.createElement('div');
  subTerminalView.id = 'sub-terminal-view';
  subArea.appendChild(subTerminalView);

  // --- Right column: browser toolbar + browser pane ---
  const rightColumn = document.createElement('div');
  rightColumn.className = 'right-column';
  mainSplit.secondPane.appendChild(rightColumn);

  const browserToolbarEl = document.createElement('div');
  browserToolbarEl.id = 'browser-toolbar';
  rightColumn.appendChild(browserToolbarEl);

  const toolbar = new BrowserToolbar(browserToolbarEl);

  const browserPane = document.createElement('div');
  browserPane.id = 'browser-pane';
  rightColumn.appendChild(browserPane);

  // Splash placeholder
  const splash = document.createElement('div');
  splash.className = 'browser-splash';
  splash.textContent = 'Waiting for Claude\u2026';
  browserPane.appendChild(splash);

  // --- Resize notifications to main process (rAF-throttled) ---
  let boundsRafPending = false;

  const notifyBrowserBounds = () => {
    if (boundsRafPending) return;
    boundsRafPending = true;
    requestAnimationFrame(() => {
      boundsRafPending = false;
      if (window.workbench?.browser?.resize) {
        const rect = browserPane.getBoundingClientRect();
        window.workbench.browser.resize({
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        });
      }
    });
  };

  // Listen for split pane resizes
  mainSplit.el.addEventListener('resize', notifyBrowserBounds);
  leftSplit.el.addEventListener('resize', notifyBrowserBounds);

  // Listen for window resizes
  const resizeObserver = new ResizeObserver(notifyBrowserBounds);
  resizeObserver.observe(browserPane);

  // Send initial bounds after layout is fully complete
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (window.workbench?.browser?.resize) {
        const rect = browserPane.getBoundingClientRect();
        window.workbench.browser.resize({
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        });
      }
    });
  });

  // --- Initialise terminal components ---
  const primaryTerm = initPrimaryTerminal(primaryTerminal);

  const subTermManager = new SubTerminalManager(tabStrip, subTerminalView, leftSplit);
  subTermManager.init();

  // Resize active sub-terminal when the vertical split changes
  leftSplit.el.addEventListener('resize', () => {
    if (subTermManager.activeTab) {
      const tab = subTermManager.tabs.get(subTermManager.activeTab);
      if (tab) tab.fitAddon.fit();
    }
  });

  // --- Keyboard shortcut handlers (CW-35, CW-37) ---
  let browserHidden = false;

  if (window.workbench) {
    // Focus shortcuts
    window.workbench.on('shortcut:focus', (target) => {
      switch (target) {
        case 'primary':
          primaryTerm.focus();
          break;
        case 'subterminal':
          if (subTermManager.activeTab) {
            const tab = subTermManager.tabs.get(subTermManager.activeTab);
            if (tab) tab.term.focus();
          }
          break;
        case 'urlbar':
          toolbar.focus();
          break;
      }
    });

    // Tab navigation
    window.workbench.on('shortcut:tab', (direction) => {
      if (direction === 'prev') {
        subTermManager.selectPrevTab();
      } else {
        subTermManager.selectNextTab();
      }
    });

    // Close active tab
    window.workbench.on('shortcut:close-tab', () => {
      subTermManager.closeActiveTab();
    });

    // Toggle browser pane (CW-37)
    window.workbench.on('shortcut:toggle-browser', () => {
      browserHidden = !browserHidden;
      if (browserHidden) {
        // Collapse browser pane — give terminal full width
        mainSplit.secondPane.style.display = 'none';
        mainSplit.handle.style.display = 'none';
        mainSplit.firstPane.style.flexBasis = '100%';
        mainSplit.firstPane.style.flexGrow = '1';
        // Hide BrowserView by sending zero bounds
        if (window.workbench.browser?.resize) {
          window.workbench.browser.resize({ x: 0, y: 0, width: 0, height: 0 });
        }
      } else {
        // Restore browser pane
        mainSplit.handle.style.display = '';
        mainSplit.secondPane.style.display = '';
        mainSplit._applyLayout();
        // Re-send browser bounds
        requestAnimationFrame(() => {
          const rect = browserPane.getBoundingClientRect();
          if (window.workbench.browser?.resize) {
            window.workbench.browser.resize({
              x: Math.round(rect.x),
              y: Math.round(rect.y),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            });
          }
        });
      }
    });
  }

  // Expose layout references for other modules
  window._workbenchLayout = {
    mainSplit,
    leftSplit,
    primaryTerminal,
    primaryTerm,
    tabStrip,
    subTerminalView,
    subTermManager,
    toolbar,
    browserPane,
  };
});
