// @ts-check

const fs = require('fs');
const path = require('path');
const { prepareBridgePackage, copyBridgePackage, assertPublicationReady } = require('../native/obs-bridge/scripts/obs-bridge-package');
const { preparePrebuiltPackage } = require('../native/obs-bridge/scripts/obs-bridge-prebuilt.cjs');

const backend = process.env.NAIR_OBS_BACKEND;
if (backend && backend !== 'bridge') throw new Error('Only the official OBS bridge is supported');
const bridgePackage = process.env.NAIR_OBS_BRIDGE_BUILD ? prepareBridgePackage() : preparePrebuiltPackage();

/** @type {import('electron-builder').Configuration} */
const config = {
  appId: 'jp.nicovideo.nair',
  productName: 'N Air',
  icon: 'media/images/icon.ico',
  files: [
    'bundles',
    'node_modules',
    '!node_modules/obs-studio-node/**',
    '!node_modules/crash-handler/**',
    '!node_modules/color-picker/**',
    '!node_modules/node-libuiohook/**',
    'vendor',
    'app/i18n',
    'updater/index.html',
    'updater/Updater.js',
    'splash/index.html',
    'splash/splash-window.js',
    'index.html',
    'main.js',
    'main-process/*.js',
    'obs-api',
    // Product runtime only; package verification and development tooling stay in scripts/.
    'native/obs-bridge/runtime/bridge-runtime.cjs',
    'native/obs-bridge/official/obs-official-config.cjs',
    'native/obs-bridge/official/obs-official-inputs.json',
  ],
  extraFiles: [
    'scene-presets',
    { from: 'nvoice', to: 'nvoice', filter: ['**/*', '!near/src'] },
    'LICENSE',
    'AGREEMENT.sjis',
    'assets',
  ],
  detectUpdateChannel: false,
  compression: 'store', // NSIS圧縮を無効化（ASARは既に圧縮済みのためサイズ影響なし、ビルド高速化）
  beforePack: async () => { assertPublicationReady(bridgePackage); },
  afterPack: async (context) => {
    if (bridgePackage) {
      if (context.electronPlatformName !== 'win32' || context.arch !== 1) {
        throw new Error('Bridge packaging requires Windows x64');
      }
      copyBridgePackage(bridgePackage, path.join(context.appOutDir, 'resources'));
    }
    const localesDir = path.join(context.appOutDir, 'locales');
    if (fs.existsSync(localesDir)) {
      const files = fs.readdirSync(localesDir);
      files.forEach((file) => {
        if (file !== 'en-US.pak' && file !== 'ja.pak') {
          fs.unlinkSync(path.join(localesDir, file));
        }
      });
      console.log('remove unnecessary locales files');
    }

    // Remove source map from nvoice/near (only in development builds)
    const bundleMapPath = path.join(context.appOutDir, 'nvoice', 'near', 'bundle.js.map');
    if (fs.existsSync(bundleMapPath)) {
      fs.unlinkSync(bundleMapPath);
      console.log('remove bundle.js.map from nvoice/near');
    }
  },
  publish: {
    provider: 'generic',
    useMultipleRangeRequest: false,
    channel: 'latest',
    url: 'https://n-air-app.nicovideo.jp/download/windows',
  },
  nsis: {
    license: 'AGREEMENT.sjis',
    oneClick: false,
    perMachine: true,
    allowToChangeInstallationDirectory: true,
    // eslint-disable-next-line no-template-curly-in-string
    artifactName: 'n-air-app-setup.${version}.${ext}',
    include: 'installer.nsh',
    warningsAsErrors: false,
  },
  win: {
    signtoolOptions: {
      publisherName: ['DWANGO Co.,Ltd.'],
      // SHA1 署名は Windows 7 / Vista 向けで、Electron 23 以降（Windows 10 以上が前提）では不要。
      // 指定しないと electron-builder は ['sha1', 'sha256'] で2重署名する。
      signingHashAlgorithms: ['sha256'],
      rfc3161TimeStampServer: 'http://timestamp.digicert.com',
      timeStampServer: 'http://timestamp.digicert.com',
    },
  },
  extraMetadata: {
    env: 'production',
  },
};

if (bridgePackage) {
  config.extraMetadata.nairObsBackend = 'bridge';
  config.extraMetadata.nairObsBridge = {
    directory: 'obs-bridge',
    manifestSha256: bridgePackage.manifestSha256,
  };
}

if (process.env.CERTIFICATE_SUBJECT_NAME) {
  // @ts-expect-error - signtoolOptions は型定義上 readonly だが、動的に設定する必要がある
  config.win.signtoolOptions.certificateSubjectName = process.env.CERTIFICATE_SUBJECT_NAME;
  // 中身が変わらない同梱 exe の署名結果をキャッシュして、署名し直す時間を省く
  // @ts-expect-error - 同上
  config.win.signtoolOptions.sign = require('./sign-with-cache.js').sign;
  // Electron 同梱の ffmpeg.dll などを署名するため、DLL も署名関数に渡してもらう。
  // 実際に署名するのはアプリ直下の未署名 DLL だけ（絞り込みは sign-with-cache.js 側で行う）
  // @ts-expect-error - win は型定義上 readonly だが、動的に設定する必要がある
  config.win.signExts = ['.dll'];
}

module.exports = config;
