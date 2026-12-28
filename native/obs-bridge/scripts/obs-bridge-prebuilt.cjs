'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const common = require('./obs-bridge-setup-common.cjs');
const { assertCurrentPrebuilt } = require('./native-build-fingerprint.cjs');
const { verifyPackagedBridge } = require('../runtime/bridge-runtime.cjs');
const { copyBridgePackage, withUploadPackage, assertPublicationReady, withDevelopmentStage,
  developmentResources, readStageReceipt, stageReceiptPath } = require('./obs-bridge-package');

const pinned = require('./obs-bridge-prebuilt.json');
const idPattern = /^\d{8}-\d{2}$/;
const shaPattern = /^[a-f0-9]{64}$/;
const maxArchiveBytes = 2 ** 31 - 1;
const name = id => `obs-bridge-win-x64-${id}.zip`;
const progress = message => console.error(`[OBS Bridge] ${message}`);

function validatePin(pin) {
  const source = typeof pin?.url === 'string' ? URL.parse(pin.url) : null;
  if (source?.protocol !== 'https:' || source.username || source.password ||
      typeof pin.sha256 !== 'string' || !shaPattern.test(pin.sha256)) {
    throw new Error('OBS bridge prebuilt: expected an HTTPS url and ZIP sha256');
  }
  return pin;
}

const cachedArchive = resources => path.join(path.dirname(resources), 'prebuilt.zip');
const windowsTar = () => {
  const windowsRoot = process.env.SystemRoot;
  if (!windowsRoot || !path.isAbsolute(windowsRoot)) throw new Error('Missing absolute SystemRoot for Windows tar');
  return path.join(windowsRoot, 'System32', 'tar.exe');
};

function verifyReleaseManifest(manifest) {
  if (manifest.licenseReview?.releaseReady !== true) {
    throw new Error('OBS bridge prebuilt: publication is blocked; run pnpm native:compile, then pnpm native:upload to update the pin');
  }
  assertPublicationReady({ manifest });
  const notice = 'licenses/PACKAGING-NOTICES.md';
  if (!manifest.sdk?.provenance || manifest.licenseReview.notice !== notice
      || !manifest.files.some(file => file.path === path.normalize(notice))) {
    throw new Error('OBS bridge prebuilt: missing strict package provenance or notices');
  }
}

function preparePrebuiltPackage({ root = common.root, pin = pinned } = {}) {
  validatePin(pin);
  assertCurrentPrebuilt(pin);
  const resources = developmentResources(root);
  const directory = path.join(resources, 'obs-bridge');
  const archive = cachedArchive(resources);
  common.assertNoLinks(archive);
  common.assertNoLinks(directory);
  common.assertNoLinks(stageReceiptPath(resources));
  const receipt = readStageReceipt(resources);
  if (receipt?.archiveSha256 !== pin.sha256 || !fs.existsSync(archive)) {
    throw new Error('OBS bridge prebuilt: strict ZIP is not staged; run the pnpm packaging script');
  }
  if (common.digest(archive) !== pin.sha256) throw new Error('OBS bridge prebuilt: ZIP SHA-256 mismatch');
  // Anchor the staged manifest to the pinned ZIP, not just the local receipt.
  const manifestBytes = Buffer.from(common.run(windowsTar(), ['-xOf', archive, 'obs-bridge/package-manifest.json']));
  const manifestSha256 = common.hash(manifestBytes);
  const manifest = verifyPackagedBridge(directory, manifestSha256);
  verifyReleaseManifest(manifest);
  const assets = manifest.files.map(file => ({ ...file, from: path.join(directory, file.path) }));
  return { assets, manifest, manifestBytes, manifestSha256 };
}

async function ensurePrebuilt({ root = common.root, pin = pinned, fetchArchive = fetch, forPackage = false } = {}) {
  const resources = developmentResources(root);
  const directory = path.join(resources, 'obs-bridge');
  const receiptFile = stageReceiptPath(resources);
  common.assertNoLinks(directory);
  common.assertNoLinks(receiptFile);
  const previous = readStageReceipt(resources);
  if (!forPackage && previous?.build !== undefined && fs.existsSync(directory)) {
    progress('ローカルビルドのステージを使用します。');
    withDevelopmentStage({ resources, reuseExisting: true, requireSelection: true }, () => {});
    return;
  }
  if (pin?.url === null && pin.sha256 === null) throw new Error('OBS bridge prebuilt: 配布版は未登録です。pnpm run native:setup → pnpm run native:compile を実行してください。');
  validatePin(pin);
  assertCurrentPrebuilt(pin);
  const cache = cachedArchive(resources);
  common.assertNoLinks(cache);
  if (previous?.archiveSha256 === pin.sha256 && fs.existsSync(directory)) {
    if (!forPackage || fs.existsSync(cache)) {
      progress('展開済みのステージを検証して再利用します。');
      if (forPackage) preparePrebuiltPackage({ root, pin });
      else verifyPackagedBridge(directory, previous.manifestSha256);
      return;
    }
  }
  if (fs.existsSync(directory) && !previous) {
    throw new Error('OBS bridge prebuilt: refusing to replace an incomplete local stage; run pnpm run native:compile');
  }
  const parent = path.dirname(resources);
  fs.mkdirSync(parent, { recursive: true });
  const temporary = fs.mkdtempSync(path.join(parent, 'download-'));
  try {
    const archive = path.join(temporary, 'prebuilt.zip');
    progress('ビルド済み ZIP をダウンロードしています。');
    const response = await fetchArchive(pin.url, { signal: AbortSignal.timeout(300_000) });
    if (!response.ok || !response.body) throw new Error(`OBS bridge prebuilt: download failed (HTTP ${response.status})`);
    let bytes = 0;
    const reportInterval = 64 * 1024 ** 2;
    let nextReport = reportInterval;
    await pipeline(Readable.fromWeb(response.body), new Transform({
      transform(chunk, _encoding, done) {
        bytes += chunk.length;
        if (bytes > maxArchiveBytes) return done(new Error('OBS bridge prebuilt: ZIP exceeds download size limit'));
        if (bytes >= nextReport) {
          progress(`ダウンロード済み: ${Math.floor(bytes / 1024 ** 2)} MiB`);
          nextReport = bytes + reportInterval;
        }
        done(null, chunk);
      },
    }), fs.createWriteStream(archive, { flags: 'wx' }));
    progress('ダウンロード完了。ZIP の SHA-256 を照合しています。');
    if (common.digest(archive) !== pin.sha256) throw new Error('OBS bridge prebuilt: ZIP SHA-256 mismatch');
    const contents = path.join(temporary, 'contents');
    fs.mkdirSync(contents);
    progress('ZIP を展開し、ファイルを検証しています。');
    common.extract(archive, contents);
    if (fs.readdirSync(contents).join('\n') !== 'obs-bridge') throw new Error('OBS bridge prebuilt: unexpected archive layout');
    const extracted = path.join(contents, 'obs-bridge');
    const manifestSha256 = common.digest(path.join(extracted, 'package-manifest.json'));
    const manifest = verifyPackagedBridge(extracted, manifestSha256);
    if (forPackage) verifyReleaseManifest(manifest);
    common.assertNoLinks(directory);
    common.assertNoLinks(receiptFile);
    if (JSON.stringify(readStageReceipt(resources)) !== JSON.stringify(previous)
      || (fs.existsSync(directory) && !previous)) {
      throw new Error('OBS bridge prebuilt: stage changed during download; rerun pnpm compile');
    }
    fs.mkdirSync(resources, { recursive: true });
    const nextReceipt = path.join(temporary, 'receipt.json');
    common.writeJson(nextReceipt, { version: 1, archiveSha256: pin.sha256, manifestSha256 });
    // Invalidate the old receipt before replacing its generated files.
    if (previous) fs.unlinkSync(receiptFile);
    if (fs.existsSync(directory)) fs.rmSync(directory, { recursive: true });
    common.move(extracted, directory);
    if (manifest.licenseReview?.releaseReady === true) fs.renameSync(archive, cache);
    else if (fs.existsSync(cache)) fs.unlinkSync(cache);
    fs.renameSync(nextReceipt, receiptFile);
    progress('起動用ステージの準備が完了しました。');
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

function upload(args, { withPackage = withUploadPackage, run = common.run, now = Date.now,
  configFile = require.resolve('./obs-bridge-prebuilt.json') } = {}) {
  const dryRun = args.at(-1) === '--dry-run';
  const ids = dryRun ? args.slice(0, -1) : args;
  if (ids.length > 1 || (ids.length === 1 && !idPattern.test(ids[0]))) {
    throw new Error('Usage: pnpm run native:upload [YYYYMMDD-NN] [--dry-run]');
  }
  const id = ids[0] ?? new Date(now() + 9 * 60 * 60 * 1000).toISOString()
    .replace(/[-:.Z]/g, '').replace('T', '-');
  const { repository, tag } = require('./obs-bridge-upload.json');
  progress('ネイティブビルドの成果物を確認しています。');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-bridge-upload-'));
  try {
    const { manifestSha256, nativeSha256 } = withPackage(plan => {
      verifyReleaseManifest(plan.manifest);
      assertCurrentPrebuilt(plan);
      copyBridgePackage(plan, temporary);
      return { manifestSha256: plan.manifestSha256, nativeSha256: plan.nativeSha256 };
    });
    const archive = path.join(temporary, name(id));
    progress(`ZIP を作成しています: ${name(id)}`);
    common.run(windowsTar(), ['-a', '-cf', archive, '-C', temporary, 'obs-bridge']);
    const contents = path.join(temporary, 'check');
    fs.mkdirSync(contents);
    progress('作成した ZIP を再展開し、ファイルを検証しています。');
    common.extract(archive, contents);
    verifyPackagedBridge(path.join(contents, 'obs-bridge'), manifestSha256);
    if (fs.statSync(archive).size > maxArchiveBytes) throw new Error('OBS bridge prebuilt: ZIP exceeds upload size limit');
    const url = `https://github.com/${repository}/releases/download/${encodeURIComponent(tag)}/${name(id)}`;
    const pin = validatePin({ url, sha256: common.digest(archive), nativeSha256 });
    assertCurrentPrebuilt(pin);
    if (!dryRun) {
      common.assertNoLinks(configFile);
      const pending = fs.mkdtempSync(path.join(path.dirname(configFile), '.prebuilt-settings-'));
      try {
        const nextConfig = path.join(pending, 'settings.json');
        common.writeJson(nextConfig, pin);
        progress(`${repository} の ${tag} にアップロードしています。`);
        run('gh', ['release', 'upload', tag, archive, '--repo', repository], { stdio: 'inherit' });
        try {
          common.assertNoLinks(configFile);
          fs.renameSync(nextConfig, configFile);
        } catch (error) {
          throw new Error(`OBS bridge prebuilt: uploaded ${url}, but could not update ${configFile}: ${error.message}\n${JSON.stringify(pin)}`, { cause: error });
        }
      } finally {
        fs.rmSync(pending, { recursive: true, force: true });
      }
      progress('アップロードが完了し、取得設定を更新しました。');
    } else {
      progress('ZIP の検証が完了しました。dry-run のため送信しません。');
    }
    console.log(JSON.stringify({ dryRun, repository, tag, pin }, null, 2));
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

if (require.main === module) {
  (async () => {
    const [operation, ...args] = process.argv.slice(2);
    if (operation === 'ensure' && args.length === 0) await ensurePrebuilt();
    else if (operation === 'ensure-package' && args.length === 0) {
      if (!process.env.NAIR_OBS_BRIDGE_BUILD) await ensurePrebuilt({ forPackage: true });
    } else if (operation === 'upload') upload(args);
    else throw new Error('Expected ensure, ensure-package or upload');
  })().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { ensurePrebuilt, preparePrebuiltPackage, upload };
