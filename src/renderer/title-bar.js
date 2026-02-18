/**
 * TitleBar — Custom window chrome for frameless Electron window.
 *
 * Usage: initTitleBar(document.getElementById('titlebar'))
 */

function initTitleBar(container) {
  const platform = (window.workbench && window.workbench.platform) || 'darwin';
  const isMac = platform === 'darwin';

  // Title text
  const title = document.createElement('div');
  title.className = 'titlebar-title';
  title.textContent = _buildTitle();

  // Window control buttons
  const buttons = document.createElement('div');
  buttons.className = isMac ? 'titlebar-buttons left' : 'titlebar-buttons right';

  if (isMac) {
    // macOS: native traffic lights are shown by titleBarStyle:'hidden',
    // so we only need the drag region and title — no custom buttons.
  } else {
    buttons.appendChild(_winButton('minimize', '\u2013'));   // en-dash
    buttons.appendChild(_winButton('maximize', '\u25A1'));   // white square
    buttons.appendChild(_winButton('close', '\u00D7'));      // multiplication sign
  }

  container.appendChild(title);
  container.appendChild(buttons);

  // Listen for title changes from main process
  if (window.workbench && window.workbench.onTitleChange) {
    window.workbench.onTitleChange((newTitle) => {
      title.textContent = newTitle;
    });
  }
}

function _buildTitle() {
  // Try to get folder name from document.title or workbench API
  let folder = '';
  if (window.workbench && window.workbench.projectFolder) {
    folder = window.workbench.projectFolder;
  } else if (document.title && document.title !== 'Claude Workbench') {
    folder = document.title;
  }
  return folder ? 'Claude Workbench \u2014 ' + folder : 'Claude Workbench';
}

function _macButton(action) {
  const btn = document.createElement('button');
  btn.className = 'titlebar-btn ' + action;
  btn.title = action.charAt(0).toUpperCase() + action.slice(1);
  btn.addEventListener('click', () => _windowAction(action));
  return btn;
}

function _winButton(action, symbol) {
  const btn = document.createElement('button');
  btn.className = 'titlebar-btn ' + action;
  btn.textContent = symbol;
  btn.title = action.charAt(0).toUpperCase() + action.slice(1);
  btn.addEventListener('click', () => _windowAction(action));
  return btn;
}

function _windowAction(action) {
  if (window.workbench && window.workbench.window) {
    const win = window.workbench.window;
    if (action === 'minimize' && win.minimize) win.minimize();
    if (action === 'maximize' && win.maximize) win.maximize();
    if (action === 'close' && win.close) win.close();
  }
}
