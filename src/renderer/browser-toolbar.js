/**
 * BrowserToolbar — Extracted browser navigation toolbar component.
 *
 * Provides back/forward/reload buttons, a URL input bar with auto-protocol,
 * and a status badge (idle → loading → loaded). Wires IPC listeners for
 * browser:navigated and browser:loading events from the main process.
 */
class BrowserToolbar {
  /**
   * @param {HTMLElement} container — The element to build toolbar contents into.
   */
  constructor(container) {
    this._container = container;
    this._previousUrl = '';

    // --- Navigation buttons ---
    this._btnBack = this._createNavButton('\u25C0', 'Back', () => {
      if (window.workbench?.browser) window.workbench.browser.back();
    });

    this._btnForward = this._createNavButton('\u25B6', 'Forward', () => {
      if (window.workbench?.browser) window.workbench.browser.forward();
    });

    this._btnReload = this._createNavButton('\u21BB', 'Reload', () => {
      if (window.workbench?.browser) window.workbench.browser.reload();
    });

    // --- URL bar ---
    this._urlBar = document.createElement('input');
    this._urlBar.type = 'text';
    this._urlBar.className = 'browser-url-bar';
    this._urlBar.placeholder = 'about:blank';
    this._urlBar.spellcheck = false;

    this._urlBar.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        let url = this._urlBar.value.trim();
        if (!url) return;
        // Auto-add http:// if no protocol present
        if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(url)) {
          url = 'http://' + url;
          this._urlBar.value = url;
        }
        if (window.workbench?.browser) {
          window.workbench.browser.navigate(url);
        }
        this._urlBar.blur();
      } else if (e.key === 'Escape') {
        // Restore previous URL and blur
        this._urlBar.value = this._previousUrl;
        this._urlBar.blur();
      }
    });

    // Select all text on focus for easy replacement
    this._urlBar.addEventListener('focus', () => {
      this._urlBar.select();
    });

    // --- Status badge ---
    this._statusBadge = document.createElement('span');
    this._statusBadge.className = 'browser-status-badge';
    this._statusBadge.textContent = 'idle';

    // --- Assemble ---
    container.appendChild(this._btnBack);
    container.appendChild(this._btnForward);
    container.appendChild(this._btnReload);
    container.appendChild(this._urlBar);
    container.appendChild(this._statusBadge);

    // --- Wire IPC listeners ---
    this._wireIPC();
  }

  /** Update the URL bar value programmatically. */
  setUrl(url) {
    this._urlBar.value = url || '';
    this._previousUrl = url || '';
  }

  /** Focus the URL bar (e.g. for Cmd+3 shortcut). */
  focus() {
    this._urlBar.focus();
  }

  // ---------------------------------------------------------------------------
  // Private
  // ---------------------------------------------------------------------------

  _createNavButton(symbol, title, onClick) {
    const btn = document.createElement('button');
    btn.className = 'browser-nav-btn';
    btn.textContent = symbol;
    btn.title = title;
    btn.addEventListener('click', onClick);
    return btn;
  }

  _wireIPC() {
    const browser = window.workbench?.browser;
    if (!browser) return;

    if (browser.onNavigated) {
      browser.onNavigated((url, _title) => {
        this.setUrl(url);
        this._setStatus('loaded');
      });
    }

    if (browser.onLoading) {
      browser.onLoading((isLoading) => {
        this._setStatus(isLoading ? 'loading' : 'loaded');
      });
    }
  }

  _setStatus(state) {
    // state: 'idle' | 'loading' | 'loaded'
    this._statusBadge.textContent = state;
    if (state === 'loading') {
      this._statusBadge.className = 'browser-status-badge loading';
    } else if (state === 'loaded') {
      this._statusBadge.className = 'browser-status-badge connected';
    } else {
      this._statusBadge.className = 'browser-status-badge';
    }
  }
}
