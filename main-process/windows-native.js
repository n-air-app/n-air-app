const path = require('node:path');

let keyHook;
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

module.exports = { getKeyHook, isEnabled };
