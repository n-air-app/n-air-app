const fs = require('fs');
const path = require('path');

const config = require('./stable.config.js');

// Local packaging never enables publication, but can exercise the release signing path.
if (!process.env.CERTIFICATE_SUBJECT_NAME) delete config.beforePack;
config.productName += '(Local)';
delete config.publish;
delete config.upload;
config.extraMetadata.buildProductName = config.productName;

// ローカルビルドではコード署名をデフォルトで無効化
// CERTIFICATE_SUBJECT_NAME が設定されている場合のみ有効化（署名確認用）
if (!process.env.CERTIFICATE_SUBJECT_NAME && config.win) {
  config.win.signAndEditExecutable = false;
  delete config.win.signtoolOptions;
}

// dev-hosts.json が存在する場合は自動的にdev-hosts対応ビルドにする
if (fs.existsSync(path.join(__dirname, '..', 'dev-hosts.json'))) {
  config.extraMetadata.devHosts = 1;
  config.files = [...config.files, 'dev-hosts.json'];
}

// CI の build check を速くするため、アプリ本体の 7z アーカイブを圧縮しない。
// 差分更新(blockmap)を有効にしたままだと electron-builder が圧縮を normal に固定するので、
// differentialPackage を止めて compression: 'store' を効かせる。
// インストーラは約1.7GB(通常は約480MB)になり、blockmap も作られない。
// リリースと違う経路になるので、ローカルでの確認用ビルドでは使わない(CI が環境変数で指定する)。
if (process.env.NAIR_SKIP_INSTALLER_COMPRESSION === 'true') {
  config.nsis = { ...config.nsis, differentialPackage: false };
}

module.exports = config;
