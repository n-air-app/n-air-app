// @ts-check

// electron-builder の `win.signtoolOptions.sign` に渡す署名関数。
//
// 同梱している exe（obs-studio-node、crash-handler、vosk-cli、n-voice、elevate.exe など）は
// 依存を更新しない限りリリースごとに中身が変わらないのに、毎回 signtool で署名し直していて
// 1ファイルあたり数秒（大半はタイムスタンプサーバとの通信）かかっていた。
// 署名前の中身と signtool の引数が同じなら署名結果も同じものを使ってよい（タイムスタンプ付きの
// 署名は後から使い回しても有効）ので、署名済みファイルをキャッシュしてコピーで済ませる。
//
// - キーは「署名前ファイルの sha256」と「入力パスと説明文（/d、/du）を除いた signtool の引数」。引数には
//   証明書の thumbprint、ハッシュアルゴリズム、タイムスタンプサーバなどが含まれるので、証明書の更新では
//   別のキーになる。説明文（チャンネルごとの製品名）はキーに含めず、キャッシュ対象のファイルは説明文を
//   付けずに署名する。そのため stable / unstable / 社内版 / local のどれかで署名した同じファイルは、
//   他のチャンネルのビルドでも使い回され、署名に社内版などの名前が混ざることもない。
// - バージョンが埋め込まれるメイン exe、インストーラ、アンインストーラは毎回中身が変わるのでキャッシュしない。
// - キャッシュの場所は既定で %LOCALAPPDATA%\n-air-app\sign-cache。`NAIR_SIGN_CACHE_DIR` で変更できる。
//   キャッシュを捨てて署名し直したいときは、このディレクトリを消せばよい。
// - 使うたびにエントリの更新日時を更新し、PRUNE_MAX_AGE_DAYS 日以上使われていないエントリ（依存を更新して
//   不要になった古いファイルなど）と、壊れたエントリは、ビルドごとに1回自動で掃除する。
//
// DLL / .node / .vvfx の署名:
// - Electron 同梱の ffmpeg.dll などは署名なしで配布されていて、Smart App Control / WDAC が有効な環境では
//   renderer が ffmpeg.dll の読み込みを拒否されて落ちることがある（Sentry N-AIR-APP-GT1、LastError 4551）。
//   obs-studio-node のプラグイン DLL（obs-ffmpeg.dll、nair-loudness.dll など）も同様にブロックされる
//   （Sentry N-AIR-APP-FWJ / GVK / CSP、issue #1632）。
//   そこで `win.signExts` に SIGN_EXTS を指定して electron-builder から渡してもらい、場所を問わず署名する。
// - .vvfx はボイスチェンジャーの本体（rtvc.vvfx）。拡張子は違うが中身は DLL で、nair-rtvc-source.dll が読み込む。
// - Intel や Microsoft などが署名済みのファイルは、自社の証明書で上書きしないよう署名しない。
//   electron-builder はスキップするファイルにも先に「signing」とログを出すので、続けてスキップしたことを出す。
// - 署名は1ファイル数秒かかるが、中身が変わらなければ署名キャッシュが効く。

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

// キーの作り方を変えたら上げる。古い形式のエントリは使われなくなり、期限切れで掃除される
const CACHE_FORMAT_VERSION = 2;

/** この日数使われていないキャッシュエントリは掃除で消す */
const PRUNE_MAX_AGE_DAYS = 90;

/** exe に加えて署名の対象にする拡張子（`win.signExts` に渡す）。どれも中身は DLL */
const SIGN_EXTS = ['.dll', '.node', '.vvfx'];

/** @param {string} filePath */
function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

/**
 * @param {string} filePath
 * @param {{ productFilename: string, version: string }} appInfo
 */
function shouldCache(filePath, { productFilename, version }) {
  const basename = path.basename(filePath);
  if (basename.toLowerCase() === `${productFilename}.exe`.toLowerCase()) return false;
  if (basename.includes(version)) return false;
  return true;
}

/**
 * PE ファイルに Authenticode 署名が埋め込まれているか（Certificate Table が空でないか）。
 * PE として読めないファイルは「署名なし」として扱い、signtool に任せる。
 * @param {string} filePath
 */
function hasEmbeddedSignature(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    /** @param {number} position @param {number} length */
    const read = (position, length) => {
      const buf = Buffer.alloc(length);
      return fs.readSync(fd, buf, 0, length, position) === length ? buf : null;
    };
    const dos = read(0, 0x40);
    if (!dos || dos.toString('latin1', 0, 2) !== 'MZ') return false;
    const peOffset = dos.readUInt32LE(0x3c);
    const pe = read(peOffset, 24 + 2);
    if (!pe || pe.toString('latin1', 0, 4) !== 'PE\0\0') return false;
    const optionalHeaderOffset = peOffset + 24;
    const isPe32Plus = pe.readUInt16LE(24) === 0x20b;
    const dataDirectoryOffset = optionalHeaderOffset + (isPe32Plus ? 112 : 96);
    // データディレクトリの index 4 が Certificate Table（各エントリは RVA/オフセット 4バイト + サイズ 4バイト）
    const certificateTable = read(dataDirectoryOffset + 4 * 8, 8);
    return certificateTable != null && certificateTable.readUInt32LE(4) > 0;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * electron-builder から渡されたファイルを実際に署名するか。
 * exe は従来どおりすべて署名する。SIGN_EXTS のファイルは、まだ署名されていないものだけ署名する。
 * @param {string} filePath
 */
function shouldSign(filePath) {
  if (!SIGN_EXTS.includes(path.extname(filePath).toLowerCase())) return true;
  return !hasEmbeddedSignature(filePath);
}

/**
 * 署名の説明文（`/d <説明>`、`/du <URL>`）とその値を取り除く。チャンネルごとに違う製品名が入るので、
 * キーに含めるとチャンネル間でキャッシュが共有できない。
 * @param {string[]} args
 */
function stripDescriptionArgs(args) {
  /** @type {string[]} */
  const result = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i].toLowerCase();
    if (arg === '/d' || arg === '/du') {
      i++; // 値も飛ばす
      continue;
    }
    result.push(args[i]);
  }
  return result;
}

/**
 * signtool の引数から入力ファイル（最後の引数）と説明文を除き、キャッシュのキーを作る。
 * @param {string} fileSha256
 * @param {string[]} signToolArgs
 */
function computeCacheKey(fileSha256, signToolArgs) {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        v: CACHE_FORMAT_VERSION,
        fileSha256,
        args: stripDescriptionArgs(signToolArgs.slice(0, -1)),
      }),
    )
    .digest('hex');
}

/**
 * 一時ファイルに書いてから rename して、途中で止まっても壊れたファイルが残らないようにする。
 * @param {string} dest
 * @param {(tmp: string) => void} write
 */
function writeAtomically(dest, write) {
  const tmp = `${dest}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    write(tmp);
    fs.renameSync(tmp, dest);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * @typedef {{
 *   path: string,
 *   name?: string,
 *   site?: string,
 *   computeSignToolArgs: (isWin: boolean) => string[],
 * }} SignTask
 *
 * @typedef {{
 *   info: (fields: Record<string, unknown> | null, message: string) => void,
 *   warn: (fields: Record<string, unknown> | null, message: string) => void,
 * }} Logger
 */

/**
 * @template {SignTask} T
 * @param {{
 *   cacheDir: string,
 *   signFile: (task: T) => Promise<void>,
 *   isCacheable: (filePath: string) => boolean,
 *   log: Logger,
 * }} deps
 * @returns {(task: T) => Promise<void>}
 */
function createCachedSigner({ cacheDir, signFile, isCacheable, log }) {
  return async (originalTask) => {
    const filePath = originalTask.path;
    const file = path.basename(filePath);
    if (!isCacheable(filePath)) {
      await signFile(originalTask);
      return;
    }

    // キャッシュ対象はチャンネル間で共有されるので、署名にチャンネルの製品名（社内版など）が入らないよう、
    // 説明文（/d、/du）を付けずに署名する
    //
    // 証明書をサブジェクト名で指定している場合、electron-builder の doSign は computeSignToolArgs を使わず、
    // name / site から引数を組み立て直す。両方を外さないと説明文が残る。
    const task = /** @type {T} */ ({
      ...originalTask,
      name: undefined,
      site: undefined,
      computeSignToolArgs: (/** @type {boolean} */ isWin) =>
        stripDescriptionArgs(originalTask.computeSignToolArgs(isWin)),
    });

    const key = computeCacheKey(sha256File(filePath), task.computeSignToolArgs(true));
    const cachedFile = path.join(cacheDir, `${key}${path.extname(filePath)}`);
    const metaFile = path.join(cacheDir, `${key}.json`);

    if (fs.existsSync(cachedFile) && fs.existsSync(metaFile)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
        if (meta.signedSha256 === sha256File(cachedFile)) {
          writeAtomically(filePath, (tmp) => fs.copyFileSync(cachedFile, tmp));
          touch(metaFile); // 掃除で「使われている」と分かるようにする
          log.info({ file, key: key.slice(0, 12) }, 'sign cache hit');
          return;
        }
        log.warn({ file, key: key.slice(0, 12) }, 'sign cache is corrupted, signing again');
      } catch (e) {
        log.warn({ file, error: e.message }, 'failed to read sign cache, signing again');
      }
    }

    await signFile(task);

    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      const signedSha256 = sha256File(filePath);
      writeAtomically(cachedFile, (tmp) => fs.copyFileSync(filePath, tmp));
      writeAtomically(metaFile, (tmp) =>
        fs.writeFileSync(
          tmp,
          JSON.stringify(
            {
              formatVersion: CACHE_FORMAT_VERSION,
              file,
              signedSha256,
              createdAt: new Date().toISOString(),
            },
            null,
            2,
          ),
        ),
      );
      log.info({ file, key: key.slice(0, 12) }, 'sign cache stored');
    } catch (e) {
      // キャッシュへの保存に失敗しても、署名自体は済んでいるのでビルドは続ける
      log.warn({ file, error: e.message }, 'failed to store sign cache');
    }
  };
}

/** @param {string} filePath */
function touch(filePath) {
  try {
    const now = new Date();
    fs.utimesSync(filePath, now, now);
  } catch {
    // 更新日時を更新できなくても、キャッシュは使える
  }
}

/**
 * キャッシュの掃除。次のエントリ（と古い一時ファイル）を消す。
 * - メタ情報が読めない、署名済みファイルがない、のいずれかのエントリ
 * - maxAgeMs 以上使われていない（メタ情報の更新日時が古い）エントリ
 * 失敗してもビルドは止めない。
 * @param {string} cacheDir
 * @param {{ maxAgeMs: number, now?: number, log: Logger }} options
 */
function pruneCache(cacheDir, { maxAgeMs, now = Date.now(), log }) {
  let names;
  try {
    names = fs.readdirSync(cacheDir);
  } catch {
    return; // キャッシュがまだない
  }
  const removed = { entries: 0, bytes: 0 };
  /** @param {string} name */
  const remove = (name) => {
    const full = path.join(cacheDir, name);
    try {
      removed.bytes += fs.statSync(full).size;
      fs.rmSync(full, { force: true });
    } catch (e) {
      log.warn({ file: name, error: e.message }, 'failed to prune sign cache');
    }
  };

  /** @type {Map<string, string[]>} キー → そのエントリのファイル名（メタ情報と署名済みファイル） */
  const entries = new Map();
  for (const name of names) {
    if (name.endsWith('.tmp')) {
      // 署名中のものを消さないよう、1日以上前の残骸だけ
      try {
        if (now - fs.statSync(path.join(cacheDir, name)).mtimeMs > 24 * 60 * 60 * 1000) remove(name);
      } catch {
        // 消えていれば何もしない
      }
      continue;
    }
    const key = path.basename(name, path.extname(name));
    entries.set(key, [...(entries.get(key) ?? []), name]);
  }

  for (const [key, files] of entries) {
    const metaName = `${key}.json`;
    let stale;
    try {
      const metaPath = path.join(cacheDir, metaName);
      JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      // 古い形式のエントリは、即削除せず期限切れを待つ（古いコードでリリースするビルドがまだ使うため）
      stale =
        !files.some((n) => n !== metaName) || now - fs.statSync(metaPath).mtimeMs > maxAgeMs;
    } catch {
      stale = true; // メタ情報がない・壊れている
    }
    if (stale) {
      files.forEach(remove);
      removed.entries++;
    }
  }

  if (removed.entries > 0) {
    log.info(
      { entries: removed.entries, mb: Math.round(removed.bytes / 1024 / 1024) },
      'pruned sign cache',
    );
  }
}

let pruned = false;

function defaultCacheDir() {
  if (process.env.NAIR_SIGN_CACHE_DIR) return process.env.NAIR_SIGN_CACHE_DIR;
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), '.cache');
  return path.join(base, 'n-air-app', 'sign-cache');
}

/**
 * electron-builder から呼ばれる署名関数。
 * @param {import('app-builder-lib').CustomWindowsSignTaskConfiguration} configuration
 * @param {import('app-builder-lib').WinPackager} [packager]
 */
async function sign(configuration, packager) {
  if (!packager) {
    throw new Error('sign-with-cache: packager is not given');
  }
  if (configuration.cscInfo == null) {
    // signtoolOptions.sign を指定すると、証明書が見つからないエラーを electron-builder が握りつぶして
    // cscInfo が null のまま呼んでくるので、未署名のままビルドが進まないようここで止める
    throw new Error(
      `sign-with-cache: code signing certificate not found (CERTIFICATE_SUBJECT_NAME=${process.env.CERTIFICATE_SUBJECT_NAME})`,
    );
  }
  const { log } = require('electron-builder');
  if (!shouldSign(configuration.path)) {
    log.info({ file: path.basename(configuration.path) }, 'skip signing: already signed');
    return;
  }
  const manager = /** @type {import('app-builder-lib').WindowsSignToolManager} */ (
    /** @type {unknown} */ (await packager.signingManager.value)
  );
  const cacheDir = defaultCacheDir();
  if (!pruned) {
    pruned = true; // ビルドごとに1回だけ
    pruneCache(cacheDir, { maxAgeMs: PRUNE_MAX_AGE_DAYS * 24 * 60 * 60 * 1000, log });
  }
  const signer = createCachedSigner({
    cacheDir,
    signFile: (
      /** @type {import('app-builder-lib').CustomWindowsSignTaskConfiguration} */ task,
    ) => manager.doSign(task, packager),
    isCacheable: (filePath) =>
      shouldCache(filePath, {
        productFilename: packager.appInfo.productFilename,
        version: packager.appInfo.version,
      }),
    log,
  });
  await signer(configuration);
}

module.exports = {
  SIGN_EXTS,
  sign,
  createCachedSigner,
  pruneCache,
  shouldCache,
  computeCacheKey,
  stripDescriptionArgs,
  shouldSign,
  hasEmbeddedSignature,
};
