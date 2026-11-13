// Electron main process for TESTS ONLY
// This should never be used outside of tests.

if (process.env.NODE_ENV !== 'test') {
  throw new Error('Cannot run test-main.js outside of tests!');
}

const path = require('path');
const electron = require('electron');

// Internal scene copy/paste tests need a stable system clipboard, independent
// of the runner's desktop. Keep the asynchronous API without touching the OS
// clipboard, and leave other E2E tests using the real implementation.
if (process.argv.includes('--fake-system-clipboard')) {
  electron.clipboard.readText = async () => 'n-air-e2e-system-clipboard';
}

// Inject fake context menu
(() => {
  let currentMenu;

  electron.Menu.prototype.popup = function popup() {
    currentMenu = this;
  };

  function getItem(menu, label) {
    const found = menu.items.find((item) => {
      if (item.id) {
        return item.id.indexOf(label) !== -1;
      }
      return item.label.indexOf(label) !== -1;
    });

    return found.submenu || found;
  }

  electron.ipcMain.on('__WEBDRIVER_FAKE_CONTEXT_MENU', (e, label) => {
    if (typeof label === 'string') {
      getItem(currentMenu, label).click();
    } else if (Array.isArray(label)) {
      let current = currentMenu;
      const path = [...label];

      while (path.length > 0) {
        current = getItem(current, path.shift());
      }

      current.click();
    }
  });
})();

// Inject fake dialog
(() => {
  const showMessageBoxSync = electron.dialog.showMessageBoxSync.bind(electron.dialog);
  electron.dialog.showMessageBoxSync = function (...args) {
    const opts = args.length > 1 ? args[1] : args[0];
    require('fs').appendFileSync(
      path.join(process.env.NAIR_CACHE_DIR, 'message-boxes.jsonl'),
      `${JSON.stringify({ type: opts.type, title: opts.title, message: opts.message })}\n`,
    );
    return showMessageBoxSync(...args);
  };

  require('./test/helpers/fake-message-box').installFakeMessageBox(electron);
})();

(() => {
  let currentCb;

  electron.dialog.showSaveDialog = function showSaveDialog() {
    return new Promise((resolve) => {
      currentCb = resolve;
    });
  };

  electron.ipcMain.on('__WEBDRIVER_FAKE_SAVE_DIALOG', (e, filePath) => {
    currentCb({ filePath });
  });
})();

// Run the real application main process
require(path.join(__dirname, 'main.js'));
