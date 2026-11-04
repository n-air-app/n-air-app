exports.__esModule = true;
const { loadProductObs } = require('../app/obs/product-loader');
const { installMainBridgeRpc, createChildBridgeRpc } = require('../app/obs/product-rpc');
const obs = loadProductObs({
  environment: window['require']('process').env,
  get mainWindow() {
    return new URLSearchParams(window.location.search).get('windowId') === 'main';
  },
  loadAddon: filename => window['require'](filename),
  callbackError: error => console.error('[OBS bridge] Callback failed', error),
  installOwnerRpc: installMainBridgeRpc,
  createChildRpc: createChildBridgeRpc,
}, () => window['require']('obs-studio-node'));

/* Use for...in operator to perfectly mirror the osn module */
for (const entry in obs) {
  exports[entry] = obs[entry];
}
