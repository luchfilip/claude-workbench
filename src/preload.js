const { contextBridge, ipcRenderer } = require('electron');

// ---------------------------------------------------------------------------
// Channel definitions
// ---------------------------------------------------------------------------

// Channels the main process sends TO the renderer (main → renderer)
const MAIN_TO_RENDERER = [
  'terminal:data',     // (name, data)        — PTY output
  'terminal:exit',     // (name, code)        — Process exited
  'terminal:created',  // (name)              — New sub-terminal tab added
  'terminal:killed',   // (name)              — Sub-terminal process killed
  'browser:navigated', // (url, title)        — URL changed in browser pane
  'browser:loading',   // (isLoading)         — Loading state changed
  'shortcut:focus',    // (target)            — Focus primary/subterminal/urlbar
  'shortcut:tab',      // (direction)         — prev/next sub-terminal tab
  'shortcut:close-tab',// ()                  — Close active sub-terminal tab
  'shortcut:toggle-browser', // ()            — Toggle browser pane visibility
];

// Channels the renderer sends TO main (renderer → main)
const RENDERER_TO_MAIN = [
  'terminal:input',    // (name, data)        — Keystrokes to PTY
  'terminal:resize',   // (name, cols, rows)  — Terminal container resized
  'terminal:select',   // (name)              — User clicked a sub-terminal tab
  'terminal:kill',     // (name)              — Kill a sub-terminal process
  'browser:navigate',  // (url)               — User typed a URL
  'browser:back',      // ()
  'browser:forward',   // ()
  'browser:reload',    // ()
  'browser:resize',    // ({ x, y, width, height })
  'window:minimize',   // ()
  'window:maximize',   // ()
  'window:close',      // ()
];

// ---------------------------------------------------------------------------
// Expose a safe "workbench" API to the renderer via context bridge
// ---------------------------------------------------------------------------
contextBridge.exposeInMainWorld('workbench', {
  // --- Platform info (for titlebar button placement, OS-specific UI) ---
  platform: process.platform,

  // --- Listen for events from main process ---
  on(channel, callback) {
    if (!MAIN_TO_RENDERER.includes(channel)) {
      console.warn(`[preload] Blocked listen on unknown channel: ${channel}`);
      return;
    }
    // Wrap callback so we never expose the raw ipcRenderer event object
    const handler = (_event, ...args) => callback(...args);
    ipcRenderer.on(channel, handler);

    // Return an unsubscribe function
    return () => {
      ipcRenderer.removeListener(channel, handler);
    };
  },

  // --- Send messages to main process ---
  send(channel, ...args) {
    if (!RENDERER_TO_MAIN.includes(channel)) {
      console.warn(`[preload] Blocked send on unknown channel: ${channel}`);
      return;
    }
    ipcRenderer.send(channel, ...args);
  },

  // --- Convenience methods for terminal ---
  terminal: {
    sendInput(name, data) {
      ipcRenderer.send('terminal:input', name, data);
    },
    resize(name, cols, rows) {
      ipcRenderer.send('terminal:resize', name, cols, rows);
    },
    selectTab(name) {
      ipcRenderer.send('terminal:select', name);
    },
    onData(callback) {
      const handler = (_event, name, data) => callback(name, data);
      ipcRenderer.on('terminal:data', handler);
      return () => ipcRenderer.removeListener('terminal:data', handler);
    },
    onExit(callback) {
      const handler = (_event, name, code) => callback(name, code);
      ipcRenderer.on('terminal:exit', handler);
      return () => ipcRenderer.removeListener('terminal:exit', handler);
    },
    onCreated(callback) {
      const handler = (_event, name) => callback(name);
      ipcRenderer.on('terminal:created', handler);
      return () => ipcRenderer.removeListener('terminal:created', handler);
    },
    onKilled(callback) {
      const handler = (_event, name) => callback(name);
      ipcRenderer.on('terminal:killed', handler);
      return () => ipcRenderer.removeListener('terminal:killed', handler);
    },
  },

  // --- Convenience methods for browser pane ---
  browser: {
    navigate(url) {
      ipcRenderer.send('browser:navigate', url);
    },
    back() {
      ipcRenderer.send('browser:back');
    },
    forward() {
      ipcRenderer.send('browser:forward');
    },
    reload() {
      ipcRenderer.send('browser:reload');
    },
    resize(bounds) {
      ipcRenderer.send('browser:resize', bounds);
    },
    onNavigated(callback) {
      const handler = (_event, url, title) => callback(url, title);
      ipcRenderer.on('browser:navigated', handler);
      return () => ipcRenderer.removeListener('browser:navigated', handler);
    },
    onLoading(callback) {
      const handler = (_event, isLoading) => callback(isLoading);
      ipcRenderer.on('browser:loading', handler);
      return () => ipcRenderer.removeListener('browser:loading', handler);
    },
  },

  // --- Convenience methods for window controls ---
  window: {
    minimize() {
      ipcRenderer.send('window:minimize');
    },
    maximize() {
      ipcRenderer.send('window:maximize');
    },
    close() {
      ipcRenderer.send('window:close');
    },
  },
});
