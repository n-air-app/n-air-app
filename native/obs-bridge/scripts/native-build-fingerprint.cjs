'use strict';

const fs = require('node:fs');
const path = require('node:path');
const common = require('./obs-bridge-setup-common.cjs');

const bridge = 'native/obs-bridge';
const trees = ['native/common', 'native/windows-addon/src', `${bridge}/src`, `${bridge}/vendor`,
  `${bridge}/official`, `${bridge}/plugins`];
const fixedFiles = ['native/windows-addon/CMakeLists.txt', `${bridge}/CMakeLists.txt`, `${bridge}/CMakePresets.json`,
  ...['compile-obs-bridge.cjs', 'native-build-fingerprint.cjs', 'obs-bridge-setup-common.cjs',
    'obs-bridge-setup-inputs.json', 'setup-obs-bridge.cjs', 'node-runtime-policy.cjs'].map(file => `${bridge}/scripts/${file}`)];
const text = /(?:\.(?:c|cc|cpp|h|hpp|inl|json|ini|cmake|txt|md|js|cjs|glsl|hlsl|effect|def|rc|patch|gitattributes)|\/(?:license|copying))$/i;
const digestPattern = /^[0-9a-f]{64}$/;
const receiptName = '.nair-native-build.json';

function nativeInputSha256(root = common.root) {
  function collect(relative) {
    const directory = path.join(root, relative);
    common.assertNoLinks(directory);
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
      if (/^(?:tests?|__tests__|\.git)$/i.test(entry.name) || /\.test\.[^.]+$/.test(entry.name)) return [];
      const file = `${relative}/${entry.name}`;
      return entry.isDirectory() ? collect(file) : [file];
    });
  }
  const files = [...fixedFiles, ...trees.flatMap(collect)].sort();
  const inventory = files.map(file => {
    const absolute = path.join(root, file);
    common.assertNoLinks(absolute);
    const data = fs.readFileSync(absolute);
    const bytes = text.test(file) ? Buffer.from(data.toString('utf8').replace(/\r\n/g, '\n')) : data;
    return [file, common.hash(bytes)];
  });
  return common.hash(Buffer.from(JSON.stringify(inventory)));
}

function buildProducts(build) {
  const registry = require('../plugins/obs-bridge-plugins');
  return ['obs_bridge.node', 'obs_backend.exe', 'nair_windows.node', 'official-spout/win-spout.dll',
    ...registry.compiledPlugins().map(plugin => `official-plugins/${plugin.module}.dll`)].sort().map(file => {
    const absolute = path.join(build, file);
    common.assertNoLinks(absolute);
    return [file, common.digest(absolute)];
  });
}

function recordNativeBuild(build, nativeSha256) {
  const file = path.join(build, receiptName);
  common.assertNoLinks(file);
  fs.writeFileSync(file, JSON.stringify({ version: 1, nativeSha256, products: buildProducts(build) }) + '\n');
}

function requireCurrentNativeBuild(build, root = common.root) {
  const file = path.join(build, receiptName);
  common.assertNoLinks(file);
  const rebuild = 'OBS bridge prebuilt: run pnpm run native:compile before upload';
  if (!fs.existsSync(file)) throw new Error(`${rebuild} (missing native build fingerprint)`);
  const receipt = common.json(file);
  if (receipt.version !== 1 || receipt.nativeSha256 !== nativeInputSha256(root)
    || JSON.stringify(receipt.products) !== JSON.stringify(buildProducts(build))) {
    throw new Error(`${rebuild} (native sources or build products changed)`);
  }
  return receipt.nativeSha256;
}

function assertCurrentPrebuilt(pin) {
  if (typeof pin?.nativeSha256 !== 'string' || !digestPattern.test(pin.nativeSha256)
    || pin.nativeSha256 !== nativeInputSha256()) {
    throw new Error('OBS bridge prebuilt: ZIP の native 入力が現在のソースと一致しません。ローカルでは pnpm run native:setup → pnpm run native:compile を実行してください。配布用 ZIP は native:upload で更新してください。');
  }
}

module.exports = { nativeInputSha256, recordNativeBuild, requireCurrentNativeBuild, assertCurrentPrebuilt };
