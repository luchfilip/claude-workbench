'use strict';

const { BrowserView } = require('electron');
const path = require('path');

const SPLASH_PATH = path.join(__dirname, '..', '..', 'assets', 'splash.html');

/**
 * Manages the BrowserView lifecycle: creation, navigation, bounds,
 * crash recovery, and IPC events to the renderer.
 *
 * IPC flow:
 *   browser:navigated  (url, title)   → renderer on navigation
 *   browser:loading    (isLoading)    → renderer on load state change
 */
class BrowserManager {
  /**
   * @param {Electron.BrowserWindow} mainWindow
   */
  constructor(mainWindow) {
    this._mainWindow = mainWindow;

    /** @type {Electron.BrowserView | null} */
    this._browserView = null;

    /** @type {Electron.WebContents | null} */
    this._webContents = null;

    /** @type {Electron.WebContents | null} Renderer webContents for IPC */
    this._rendererWc = null;

    /** @type {string | null} Last successfully loaded URL (for crash recovery) */
    this.lastUrl = null;

    /** @type {{ x: number, y: number, width: number, height: number } | null} */
    this._lastBounds = null;

    /** @type {(() => void) | null} Called when browser view crashes and is recreated */
    this.onRecreated = null;
  }

  // ===========================================================================
  // Renderer WebContents (for sending IPC to the UI)
  // ===========================================================================

  /**
   * Store the main window's renderer webContents for IPC.
   * @param {Electron.WebContents} wc
   */
  setRendererWebContents(wc) {
    this._rendererWc = wc;
  }

  /** @private */
  _send(channel, ...args) {
    if (this._rendererWc && !this._rendererWc.isDestroyed()) {
      this._rendererWc.send(channel, ...args);
    }
  }

  // ===========================================================================
  // Creation
  // ===========================================================================

  /**
   * Create a BrowserView, attach it to the main window, and load the splash page.
   * @returns {Electron.BrowserView}
   */
  create() {
    this._browserView = new BrowserView({
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
      },
    });

    this._mainWindow.addBrowserView(this._browserView);
    this._webContents = this._browserView.webContents;

    this._setupNavigationEvents();
    this._setupCrashRecovery();

    // Load splash page
    this._browserView.webContents.loadFile(SPLASH_PATH);

    return this._browserView;
  }

  // ===========================================================================
  // Navigation events → renderer IPC
  // ===========================================================================

  /** @private */
  _setupNavigationEvents() {
    const wc = this._webContents;
    if (!wc) return;

    wc.on('did-navigate', (_event, url) => {
      this._send('browser:navigated', url, wc.getTitle());
    });

    wc.on('did-navigate-in-page', (_event, url) => {
      this._send('browser:navigated', url, wc.getTitle());
    });

    wc.on('page-title-updated', (_event, title) => {
      this._send('browser:navigated', wc.getURL(), title);
    });

    wc.on('did-start-loading', () => {
      this._send('browser:loading', true);
    });

    wc.on('did-stop-loading', () => {
      this._send('browser:loading', false);
    });
  }

  // ===========================================================================
  // Crash recovery (CW-27)
  // ===========================================================================

  /** @private */
  _setupCrashRecovery() {
    const wc = this._webContents;
    if (!wc) return;

    wc.on('render-process-gone', (_event, details) => {
      console.error('[BrowserManager] Render process gone:', details.reason);
      this._recover();
    });
  }

  /** @private */
  _recover() {
    const urlToRestore = this.lastUrl;
    const bounds = this._lastBounds;

    // Destroy the dead BrowserView
    this.destroy();

    // Recreate
    this.create();

    // Restore bounds
    if (bounds) {
      this.setBounds(bounds);
    }

    // Reload last URL (or splash if none)
    if (urlToRestore) {
      this.navigate(urlToRestore).catch((err) => {
        console.error('[BrowserManager] Failed to restore URL after crash:', err.message);
      });
    }

    // Notify listeners (e.g. CdpBridge) so they can re-attach
    if (typeof this.onRecreated === 'function') {
      this.onRecreated();
    }
  }

  // ===========================================================================
  // Bounds
  // ===========================================================================

  /**
   * Set the BrowserView bounds (pixel coordinates relative to the window).
   * @param {{ x: number, y: number, width: number, height: number }} bounds
   */
  setBounds(bounds) {
    this._lastBounds = bounds;
    if (this._browserView) {
      this._browserView.setBounds(bounds);
      this._browserView.setAutoResize({ width: true, height: true });
    }
  }

  // ===========================================================================
  // Navigation
  // ===========================================================================

  /**
   * Navigate to a URL. Normalises bare hostnames by prepending http://.
   * Waits for did-finish-load with a 30 s timeout.
   *
   * @param {string} url
   * @returns {Promise<{ success: boolean, url: string, title: string }>}
   */
  async navigate(url) {
    const wc = this._webContents;
    if (!wc) {
      return { success: false, url, title: '' };
    }

    // Normalise URL
    let normalised = url;
    if (!/^[a-zA-Z][a-zA-Z0-9+\-.]*:\/\//.test(normalised) && !normalised.startsWith('file://')) {
      normalised = 'http://' + normalised;
    }

    try {
      const loadPromise = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error('Navigation timed out after 30 s'));
        }, 30000);

        const onFinish = () => {
          clearTimeout(timeout);
          wc.removeListener('did-fail-load', onFail);
          resolve();
        };

        const onFail = (_event, errorCode, errorDescription) => {
          clearTimeout(timeout);
          wc.removeListener('did-finish-load', onFinish);
          reject(new Error(`Navigation failed: ${errorDescription} (code ${errorCode})`));
        };

        wc.once('did-finish-load', onFinish);
        wc.once('did-fail-load', onFail);
      });

      wc.loadURL(normalised);
      await loadPromise;

      this.lastUrl = wc.getURL();

      return {
        success: true,
        url: wc.getURL(),
        title: wc.getTitle(),
      };
    } catch (err) {
      return {
        success: false,
        url: normalised,
        title: wc.getTitle() || '',
      };
    }
  }

  /**
   * Navigate back in history.
   */
  back() {
    if (this._webContents && this._webContents.canGoBack()) {
      this._webContents.goBack();
    }
  }

  /**
   * Navigate forward in history.
   */
  forward() {
    if (this._webContents && this._webContents.canGoForward()) {
      this._webContents.goForward();
    }
  }

  /**
   * Reload the current page.
   */
  reload() {
    if (this._webContents) {
      this._webContents.reload();
    }
  }

  // ===========================================================================
  // Accessors
  // ===========================================================================

  /**
   * Return the BrowserView's webContents (used by CdpBridge for debugger attachment).
   * @returns {Electron.WebContents | null}
   */
  getWebContents() {
    return this._webContents;
  }

  /**
   * Return the BrowserView instance.
   * @returns {Electron.BrowserView | null}
   */
  getBrowserView() {
    return this._browserView;
  }

  // ===========================================================================
  // IPC handler wiring (called from index.js)
  // ===========================================================================

  /**
   * Register ipcMain handlers that delegate to this manager.
   * @param {Electron.IpcMain} ipcMain
   */
  registerIpcHandlers(ipcMain) {
    ipcMain.on('browser:navigate', (_event, url) => {
      this.navigate(url).catch((err) => {
        console.error('[BrowserManager] navigate error:', err.message);
      });
    });

    ipcMain.on('browser:back', () => {
      this.back();
    });

    ipcMain.on('browser:forward', () => {
      this.forward();
    });

    ipcMain.on('browser:reload', () => {
      this.reload();
    });

    ipcMain.on('browser:resize', (_event, bounds) => {
      this.setBounds(bounds);
    });
  }

  // ===========================================================================
  // Cleanup
  // ===========================================================================

  /**
   * Destroy the BrowserView and remove it from the window.
   */
  destroy() {
    if (this._browserView) {
      try {
        this._mainWindow.removeBrowserView(this._browserView);
      } catch (_e) { /* already removed */ }

      try {
        this._browserView.webContents.close();
      } catch (_e) { /* already destroyed */ }

      this._browserView = null;
      this._webContents = null;
    }
  }
}

module.exports = BrowserManager;
