// @ts-check

const fs = require('fs');
const os = require('os');
const path = require('path');
const { extractFile } = require('@electron/asar');
const { prepareBridgePackage, copyBridgePackage, assertPublicationReady } = require('../native/obs-bridge/scripts/obs-bridge-package');
const { preparePrebuiltPackage } = require('../native/obs-bridge/scripts/obs-bridge-prebuilt.cjs');
const { copySpeechRuntime } = require('../scripts/setup-speech.cjs');
const { signBridgePackage } = require('./sign-bridge-package');
const { sign, SIGN_EXTS } = require('./sign-with-cache');

const backend = process.env.NAIR_OBS_BACKEND;
if (backend && backend !== 'bridge') throw new Error('Only the official OBS bridge is supported');
const bridgePackage = process.env.NAIR_OBS_BRIDGE_BUILD ? prepareBridgePackage() : preparePrebuiltPackage();
const signedBridgePackages = new WeakMap();
const signBridge = Boolean(process.env.CERTIFICATE_SUBJECT_NAME);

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
    { from: 'assets', to: 'assets', filter: ['**/*', '!speech', '!speech/**'] },
  ],
  extraResources: [
    { from: 'assets/speech/near.voice.gguf', to: 'speech-voices/near.voice.gguf' },
  ],
  detectUpdateChannel: false,
  // makensis 自身の圧縮を止める(SetCompress off)。中に入れるアプリ本体の 7z アーカイブは、
  // 差分更新(differentialPackage、既定で有効)のために electron-builder が normal 圧縮に固定するので、
  // この設定では圧縮が止まらない。7z アーカイブに効くのは differentialPackage: false のとき(local.config.js 参照)
  compression: 'store',
  beforePack: async (context) => {
    assertPublicationReady(bridgePackage);
    if (!signBridge) return;
    const { packager, electronPlatformName, arch } = context;
    if (process.platform !== 'win32' || electronPlatformName !== 'win32' || arch !== 1) {
      throw new Error('Bridge signing requires Windows x64 packaging on Windows');
    }
    const win = /** @type {import('app-builder-lib').WinPackager} */ (packager);
    const options = win.platformSpecificBuildOptions;
    if (options.signAndEditExecutable === false || options.signExecutable === false
      || options.azureSignOptions || options.signtoolOptions?.sign !== sign) {
      throw new Error('Bridge signing requires the configured Windows release signer');
    }
    const manager = /** @type {import('app-builder-lib').WindowsSignToolManager} */ (
      /** @type {unknown} */ (await win.signingManager.value)
    );
    const certificate = await manager.cscInfo.value;
    if (!certificate || !('thumbprint' in certificate)) throw new Error('Bridge signing requires a certificate from the Windows store');
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-bridge-sign-'));
    const cleanup = () => fs.rmSync(temporary, { recursive: true, force: true });
    win.info.disposeOnBuildFinish(async () => cleanup());
    try {
      const plan = await signBridgePackage(bridgePackage, temporary, {
        signFile: file => win.signIf(file), thumbprint: certificate.thumbprint,
      });
      const metadata = { directory: 'obs-bridge', manifestSha256: plan.manifestSha256 };
      // The effective config is read again when electron-builder writes app.asar.
      win.config.extraMetadata.nairObsBridge = metadata;
      signedBridgePackages.set(packager, { plan, cleanup });
    } catch (error) {
      cleanup();
      throw error;
    }
  },
  afterPack: async (context) => {
    if (context.electronPlatformName !== 'win32' || context.arch !== 1) {
      throw new Error('N Air packaging requires Windows x64');
    }
    const resources = path.join(context.appOutDir, 'resources');
    if (bridgePackage) {
      const signed = signedBridgePackages.get(context.packager);
      if (signBridge && !signed) throw new Error('Bridge signing did not prepare a distribution package');
      try {
        if (signed) {
          const metadata = JSON.parse(extractFile(path.join(resources, 'app.asar'), 'package.json').toString());
          if (metadata.nairObsBackend !== 'bridge' || metadata.nairObsBridge?.directory !== 'obs-bridge'
            || metadata.nairObsBridge.manifestSha256 !== signed.plan.manifestSha256) {
            throw new Error('Bridge signing: app.asar references a different package manifest');
          }
        }
        copyBridgePackage(signed?.plan ?? bridgePackage, resources);
      } finally {
        signed?.cleanup();
        signedBridgePackages.delete(context.packager);
      }
    }
    await copySpeechRuntime(resources);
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

if (signBridge) {
  // @ts-expect-error - signtoolOptions は型定義上 readonly だが、動的に設定する必要がある
  config.win.signtoolOptions.certificateSubjectName = process.env.CERTIFICATE_SUBJECT_NAME;
  // 中身が変わらない同梱ファイルの署名結果をキャッシュして、署名し直す時間を省く
  // @ts-expect-error - 同上
  config.win.signtoolOptions.sign = sign;
  // Electron 同梱の ffmpeg.dll や ASAR 外のネイティブファイルも署名関数に渡してもらう。
  // resources/obs-bridge は走査対象外。beforePack で配布用コピーを署名済みにする。
  // 実際に署名するのは未署名のものだけ（絞り込みは sign-with-cache.js 側で行う）
  // @ts-expect-error - win は型定義上 readonly だが、動的に設定する必要がある
  config.win.signExts = SIGN_EXTS;
}

module.exports = config;
