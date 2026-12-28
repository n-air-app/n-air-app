// Test-only replacement for Electron's asynchronous message boxes.
function installFakeMessageBox(electron) {
  const pending = [];
  let nextId = 0;
  electron.dialog.showMessageBox = function (win, options) {
    const settings = options || win;
    const buttons = settings.buttons || ['OK'];
    return new Promise(resolve => {
      pending.push({ id: ++nextId, buttons: [...buttons], type: settings.type, resolve });
    });
  };

  electron.ipcMain.handle('__WEBDRIVER_MESSAGE_BOX_PENDING', () => {
    const dialog = pending[0];
    return dialog ? { id: dialog.id, buttons: dialog.buttons, type: dialog.type } : null;
  });
  electron.ipcMain.handle('__WEBDRIVER_FAKE_MESSAGE_BOX', (_event, id, buttonLabel) => {
    const dialog = pending[0];
    if (!dialog || dialog.id !== id) throw new Error('Test message box is no longer pending');
    const response = dialog.buttons.indexOf(buttonLabel);
    if (response === -1) throw new Error('Test message box does not contain the requested button');
    pending.shift();
    dialog.resolve({ response });
    return { id, response };
  });
}

module.exports = { installFakeMessageBox };
