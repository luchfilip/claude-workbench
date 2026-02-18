'use strict';

/**
 * CDP debugger bridge: attaches to the BrowserView's webContents,
 * enables Runtime/Network/Page/Accessibility domains, and buffers
 * console messages and network requests for MCP tool reads.
 */
class CdpBridge {
  /**
   * @param {import('./browser-manager')} browserManager
   */
  constructor(browserManager) {
    this._browserManager = browserManager;

    /** @type {Array<{ level: string, text: string, timestamp: number }>} */
    this._consoleBuffer = [];

    /** @type {Map<string, object>} Pending network requests keyed by requestId */
    this._pendingRequests = new Map();

    /** @type {Array<object>} Completed/failed network entries */
    this._networkBuffer = [];

    this._attached = false;

    /** @type {Electron.WebContents | null} */
    this._webContents = null;

    /** @type {((event: any, method: string, params: any) => void) | null} */
    this._messageHandler = null;

    // Wire up crash recovery: when BrowserView is recreated, re-attach
    this._browserManager.onRecreated = () => {
      this.reattach();
    };
  }

  // ===========================================================================
  // Console buffer limits
  // ===========================================================================

  static get MAX_CONSOLE_ENTRIES() { return 1000; }
  static get MAX_NETWORK_ENTRIES() { return 500; }

  // ===========================================================================
  // Attach / Detach
  // ===========================================================================

  /**
   * Attach the CDP debugger to the BrowserView's webContents and enable domains.
   */
  async attach() {
    const wc = this._browserManager.getWebContents();
    if (!wc) {
      throw new Error('BrowserView webContents not available');
    }

    this._webContents = wc;

    try {
      wc.debugger.attach('1.3');
    } catch (err) {
      // Already attached
      if (!err.message.includes('Already attached')) {
        throw err;
      }
    }

    // Enable required CDP domains
    await Promise.all([
      wc.debugger.sendCommand('Runtime.enable'),
      wc.debugger.sendCommand('Network.enable'),
      wc.debugger.sendCommand('Page.enable'),
    ]);

    // Accessibility.enable can fail on some pages; don't block on it
    try {
      await wc.debugger.sendCommand('Accessibility.enable');
    } catch (_e) {
      // Non-fatal — snapshot tool will attempt on demand
    }

    // Bind message handler
    this._messageHandler = (_event, method, params) => {
      this._handleCdpMessage(method, params);
    };
    wc.debugger.on('message', this._messageHandler);

    this._attached = true;
  }

  /**
   * Detach the debugger and reset buffers.
   */
  detach() {
    if (this._webContents && this._messageHandler) {
      this._webContents.debugger.removeListener('message', this._messageHandler);
      this._messageHandler = null;
    }

    if (this._webContents) {
      try {
        this._webContents.debugger.detach();
      } catch (_e) { /* already detached or destroyed */ }
    }

    this._attached = false;
    this._webContents = null;
    this._consoleBuffer = [];
    this._pendingRequests.clear();
    this._networkBuffer = [];
  }

  /**
   * Re-attach after BrowserView crash recovery.
   */
  async reattach() {
    this.detach();

    // Small delay to allow the new BrowserView to initialise
    await new Promise((r) => setTimeout(r, 200));

    try {
      await this.attach();
    } catch (err) {
      console.error('[CdpBridge] Failed to re-attach after recovery:', err.message);
    }
  }

  /**
   * Whether the debugger is currently attached.
   * @returns {boolean}
   */
  get attached() {
    return this._attached;
  }

  // ===========================================================================
  // CDP event routing
  // ===========================================================================

  /**
   * @private
   * @param {string} method CDP domain.method
   * @param {object} params Event parameters
   */
  _handleCdpMessage(method, params) {
    switch (method) {
      // ------ Console (CW-22) ------
      case 'Runtime.consoleAPICalled':
        this._onConsoleAPI(params);
        break;

      case 'Runtime.exceptionThrown':
        this._onException(params);
        break;

      // ------ Network (CW-23) ------
      case 'Network.requestWillBeSent':
        this._onRequestWillBeSent(params);
        break;

      case 'Network.responseReceived':
        this._onResponseReceived(params);
        break;

      case 'Network.loadingFinished':
        this._onLoadingFinished(params);
        break;

      case 'Network.loadingFailed':
        this._onLoadingFailed(params);
        break;

      default:
        // Ignore other CDP messages
        break;
    }
  }

  // ===========================================================================
  // Console message handling (CW-22)
  // ===========================================================================

  /** @private */
  _onConsoleAPI(params) {
    const level = params.type || 'log'; // log, warn, error, info, debug, etc.
    const text = (params.args || [])
      .map((arg) => {
        if (arg.type === 'string') return arg.value;
        if (arg.type === 'undefined') return 'undefined';
        if (arg.subtype === 'null') return 'null';
        if (arg.value !== undefined) return JSON.stringify(arg.value);
        if (arg.description) return arg.description;
        return String(arg.type);
      })
      .join(' ');

    this._pushConsole({ level, text, timestamp: Date.now() });
  }

  /** @private */
  _onException(params) {
    const detail = params.exceptionDetails || {};
    const exception = detail.exception || {};
    const text = exception.description
      || detail.text
      || 'Unknown exception';

    this._pushConsole({ level: 'error', text, timestamp: Date.now() });
  }

  /** @private */
  _pushConsole(entry) {
    this._consoleBuffer.push(entry);
    if (this._consoleBuffer.length > CdpBridge.MAX_CONSOLE_ENTRIES) {
      this._consoleBuffer.shift();
    }
  }

  // ===========================================================================
  // Network request handling (CW-23)
  // ===========================================================================

  /** @private */
  _onRequestWillBeSent(params) {
    const req = params.request || {};
    this._pendingRequests.set(params.requestId, {
      method: req.method || 'GET',
      url: req.url || '',
      type: params.type || 'Other',
      startTime: Date.now(),
      status: 0,
      statusText: '',
      size: 0,
      error: null,
    });
  }

  /** @private */
  _onResponseReceived(params) {
    const entry = this._pendingRequests.get(params.requestId);
    if (!entry) return;

    const resp = params.response || {};
    entry.status = resp.status || 0;
    entry.statusText = resp.statusText || '';
    if (params.type) {
      entry.type = params.type;
    }
  }

  /** @private */
  _onLoadingFinished(params) {
    const entry = this._pendingRequests.get(params.requestId);
    if (!entry) return;

    this._pendingRequests.delete(params.requestId);

    entry.duration = Date.now() - entry.startTime;
    entry.size = params.encodedDataLength || 0;
    delete entry.startTime;
    delete entry.error;

    this._pushNetwork(entry);
  }

  /** @private */
  _onLoadingFailed(params) {
    const entry = this._pendingRequests.get(params.requestId);
    if (!entry) return;

    this._pendingRequests.delete(params.requestId);

    entry.duration = Date.now() - entry.startTime;
    entry.status = 0;
    entry.error = params.errorText || 'Request failed';
    delete entry.startTime;

    this._pushNetwork(entry);
  }

  /** @private */
  _pushNetwork(entry) {
    this._networkBuffer.push(entry);
    if (this._networkBuffer.length > CdpBridge.MAX_NETWORK_ENTRIES) {
      this._networkBuffer.shift();
    }
  }

  // ===========================================================================
  // Public query methods (called by MCP tool handlers)
  // ===========================================================================

  /**
   * Return buffered console messages.
   * @param {boolean} [clear=false] Clear the buffer after reading.
   * @returns {{ messages: Array<{ level: string, text: string, timestamp: number }> }}
   */
  getConsoleMessages(clear = false) {
    const messages = this._consoleBuffer.slice();
    if (clear) {
      this._consoleBuffer = [];
    }
    return { messages };
  }

  /**
   * Return completed network requests.
   * @param {boolean} [clear=false] Clear the buffer after reading.
   * @returns {{ requests: Array<object> }}
   */
  getNetworkRequests(clear = false) {
    const requests = this._networkBuffer.slice();
    if (clear) {
      this._networkBuffer = [];
    }
    return { requests };
  }

  // ===========================================================================
  // Accessibility snapshot (browser_snapshot tool)
  // ===========================================================================

  /**
   * Fetch the full accessibility tree and format it as indented text.
   * @returns {Promise<{ tree: string }>}
   */
  async getSnapshot() {
    const wc = this._webContents;
    if (!wc || !this._attached) {
      throw new Error('CDP debugger is not attached');
    }

    const result = await wc.debugger.sendCommand('Accessibility.getFullAXTree');
    const nodes = result.nodes || [];

    if (nodes.length === 0) {
      return { tree: '(empty accessibility tree)' };
    }

    // Build a lookup map: nodeId → node
    const nodeMap = new Map();
    for (const node of nodes) {
      nodeMap.set(node.nodeId, node);
    }

    // Format the tree recursively from the root
    const lines = [];
    const root = nodes[0];
    this._formatAXNode(root, nodeMap, 0, lines);

    return { tree: lines.join('\n') };
  }

  /**
   * @private
   * Recursively format an accessibility tree node.
   */
  _formatAXNode(node, nodeMap, depth, lines) {
    const role = this._axPropValue(node.role) || 'unknown';
    const name = this._axPropValue(node.name) || '';
    const states = (node.properties || [])
      .filter((p) => p.value && p.value.value === true)
      .map((p) => p.name);

    // Skip ignored nodes
    if (role === 'none' || role === 'GenericContainer') {
      // Still process children
      if (node.childIds) {
        for (const childId of node.childIds) {
          const child = nodeMap.get(childId);
          if (child) this._formatAXNode(child, nodeMap, depth, lines);
        }
      }
      return;
    }

    const indent = '  '.repeat(depth);
    let line = `${indent}${role}`;
    if (name) {
      line += ` "${name}"`;
    }

    // Append level for headings
    const level = (node.properties || []).find((p) => p.name === 'level');
    if (level && level.value) {
      line += ` level=${level.value.value}`;
    }

    if (states.length > 0) {
      line += ` [${states.join(', ')}]`;
    }

    lines.push(line);

    // Recurse into children
    if (node.childIds) {
      for (const childId of node.childIds) {
        const child = nodeMap.get(childId);
        if (child) this._formatAXNode(child, nodeMap, depth + 1, lines);
      }
    }
  }

  /**
   * @private
   * Extract value from an AXValue object.
   */
  _axPropValue(axValue) {
    if (!axValue) return '';
    return axValue.value || '';
  }

  // ===========================================================================
  // Screenshot (browser_screenshot tool)
  // ===========================================================================

  /**
   * Capture a screenshot of the browser pane.
   * @param {{ width?: number, height?: number, fullPage?: boolean }} [options={}]
   * @returns {Promise<{ image: string, width: number, height: number }>}
   */
  async screenshot(options = {}) {
    const wc = this._webContents;
    if (!wc || !this._attached) {
      throw new Error('CDP debugger is not attached');
    }

    const bv = this._browserManager.getBrowserView();
    const originalBounds = bv ? bv.getBounds() : null;

    // Resize if custom dimensions requested
    if (bv && (options.width || options.height)) {
      const newBounds = {
        x: originalBounds.x,
        y: originalBounds.y,
        width: options.width || originalBounds.width,
        height: options.height || originalBounds.height,
      };
      bv.setBounds(newBounds);
      // Allow a frame for the resize to take effect
      await new Promise((r) => setTimeout(r, 100));
    }

    let image, width, height;

    try {
      if (options.fullPage) {
        // Use CDP for full-page capture (beyond viewport)
        const result = await wc.debugger.sendCommand('Page.captureScreenshot', {
          format: 'png',
          captureBeyondViewport: true,
        });
        image = result.data; // already base64
        // Get page dimensions from layout metrics
        const metrics = await wc.debugger.sendCommand('Page.getLayoutMetrics');
        width = Math.ceil(metrics.cssContentSize?.width || metrics.contentSize?.width || 0);
        height = Math.ceil(metrics.cssContentSize?.height || metrics.contentSize?.height || 0);
      } else {
        // Use Electron's capturePage for viewport screenshot
        const nativeImage = await wc.capturePage();
        const size = nativeImage.getSize();
        image = nativeImage.toPNG().toString('base64');
        width = size.width;
        height = size.height;
      }
    } finally {
      // Restore original bounds if we changed them
      if (bv && originalBounds && (options.width || options.height)) {
        bv.setBounds(originalBounds);
      }
    }

    return { image, width, height };
  }

  // ===========================================================================
  // JavaScript evaluation (browser_evaluate tool)
  // ===========================================================================

  /**
   * Evaluate a JavaScript expression in the browser page context.
   * @param {string} expression
   * @returns {Promise<{ result?: any, error?: string }>}
   */
  async evaluate(expression) {
    const wc = this._webContents;
    if (!wc || !this._attached) {
      throw new Error('CDP debugger is not attached');
    }

    try {
      const response = await wc.debugger.sendCommand('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });

      if (response.exceptionDetails) {
        const ex = response.exceptionDetails;
        const desc = ex.exception?.description || ex.text || 'Evaluation error';
        return { error: desc };
      }

      const remote = response.result;
      if (remote.type === 'undefined') {
        return { result: undefined };
      }
      if (remote.value !== undefined) {
        return { result: remote.value };
      }
      // Non-serialisable value — return description
      return { result: remote.description || String(remote.type) };
    } catch (err) {
      return { error: err.message };
    }
  }
}

module.exports = CdpBridge;
