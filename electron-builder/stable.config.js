// @ts-check

const fs = require('fs');
const path = require('path');

/** @type {import('electron-builder').Configuration} */
const config = {
  appId: 'jp.nicovideo.nair',
  productName: 'N Air',
  icon: 'media/images/icon.ico',
  files: [
    'bundles',
    'node_modules',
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
  ],
  extraFiles: [
    'scene-presets',
    { from: 'nvoice', to: 'nvoice', filter: ['**/*', '!near/src'] },
    'LICENSE',
    'AGREEMENT.sjis',
    'assets',
  ],
  detectUpdateChannel: false,
  // makensis 自身の圧縮を止める(SetCompress off)。中に入れるアプリ本体の 7z アーカイブは、
  // 差分更新(differentialPackage、既定で有効)のために electron-builder が normal 圧縮に固定するので、
  // この設定では圧縮が止まらない。7z アーカイブに効くのは differentialPackage: false のとき(local.config.js 参照)
  compression: 'store',
  afterPack: async (context) => {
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

if (process.env.CERTIFICATE_SUBJECT_NAME) {
  // @ts-expect-error - signtoolOptions は型定義上 readonly だが、動的に設定する必要がある
  config.win.signtoolOptions.certificateSubjectName = process.env.CERTIFICATE_SUBJECT_NAME;
  const { sign, SIGN_EXTS } = require('./sign-with-cache.js');
  // 中身が変わらない同梱ファイルの署名結果をキャッシュして、署名し直す時間を省く
  // @ts-expect-error - 同上
  config.win.signtoolOptions.sign = sign;
  // Electron 同梱の ffmpeg.dll や obs-studio-node のプラグイン DLL などを署名するため、exe 以外も署名関数に渡してもらう。
  // 実際に署名するのは未署名のものだけ（絞り込みは sign-with-cache.js 側で行う）
  // @ts-expect-error - win は型定義上 readonly だが、動的に設定する必要がある
  config.win.signExts = SIGN_EXTS;
}

module.exports = config;
