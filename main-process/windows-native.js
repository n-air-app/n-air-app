const path = require('node:path');

let keyHook;
let picker;
let nextPickerId = 0;
const methods = [
  'startHook', 'stopHook', 'registerCallback', 'unregisterCallback',
  'unregisterAllCallbacks', 'getScreenPixel', 'getCursorScreenPoint',
];

function isEnabled() {
  return process.env.NAIR_WINDOWS_ADDON !== undefined;
}

function getKeyHook() {
  if (keyHook) return keyHook;
  if (!isEnabled()) {
    keyHook = require('node-libuiohook');
    return keyHook;
  }

  const addonPath = process.env.NAIR_WINDOWS_ADDON;
  if (process.platform !== 'win32' || !addonPath || !path.isAbsolute(addonPath)
      || path.extname(addonPath).toLowerCase() !== '.node') {
    throw new Error('NAIR_WINDOWS_ADDON must be an absolute .node path on Windows');
  }
  try {
    const addon = require(addonPath);
    for (const method of methods) {
      if (typeof addon[method] !== 'function') {
        throw new Error(`Missing Windows addon API: ${method}`);
      }
    }
    keyHook = addon;
    return keyHook;
  } catch (cause) {
    throw new Error(`Failed to load NAIR_WINDOWS_ADDON (${addonPath}): ${cause.message}`, { cause });
  }
}

function startColorPicker(callback, webContentsId) {
  if (typeof callback !== 'function') throw new TypeError('Expected color picker callback');
  if (!isEnabled()) throw new Error('Native color picker requires NAIR_WINDOWS_ADDON');
  if (picker) throw new Error('Screen color picker is already active');
  const addon = getKeyHook();
  if (typeof addon.startColorPicker !== 'function' || typeof addon.stopColorPicker !== 'function') {
    throw new Error('Windows addon does not support the screen color picker');
  }
  const owner = webContentsId === undefined ? undefined : require('electron').webContents.fromId(webContentsId);
  if (webContentsId !== undefined && (!owner || owner.isDestroyed())) {
    throw new Error('Screen color picker owner is unavailable');
  }
  const id = ++nextPickerId;
  const cancel = () => stopColorPicker(id);
  const detach = () => {
    owner?.removeListener('destroyed', cancel);
    owner?.removeListener('render-process-gone', cancel);
    owner?.removeListener('did-start-navigation', cancel);
  };
  picker = { id, detach };
  owner?.once('destroyed', cancel);
  owner?.once('render-process-gone', cancel);
  owner?.once('did-start-navigation', cancel);
  try {
    addon.startColorPicker(data => {
      if (picker?.id !== id) return;
      detach();
      picker = undefined;
      callback(data);
    });
  } catch (error) {
    if (picker?.id === id) {
      detach();
      picker = undefined;
    }
    throw error;
  }
  return id;
}

function stopColorPicker(id) {
  if (picker?.id !== id) return;
  picker.detach();
  picker = undefined;
  getKeyHook().stopColorPicker();
}

module.exports = { getKeyHook, isEnabled, startColorPicker, stopColorPicker };
