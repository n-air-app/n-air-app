const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  createCachedSigner,
  pruneCache,
  shouldCache,
  computeCacheKey,
  shouldSign,
  hasEmbeddedSignature,
} = require('./sign-with-cache');

const ARGS = ['sign', '/tr', 'http://timestamp.example', '/sha1', 'THUMBPRINT', '/fd', 'sha256'];

let workDir;
let cacheDir;
let signCount;
let log;

/** signtool の代わりに、ファイル末尾に署名の印を付ける */
async function fakeSignFile(task) {
  signCount++;
  fs.appendFileSync(task.path, `|signed#${signCount}`);
}

const sha = (content) => require('crypto').createHash('sha256').update(content).digest('hex');

function makeTask(name, content, args = ARGS) {
  const filePath = path.join(workDir, name);
  fs.writeFileSync(filePath, content);
  return { path: filePath, computeSignToolArgs: () => [...args, filePath] };
}

function makeSigner(overrides = {}) {
  return createCachedSigner({
    cacheDir,
    signFile: fakeSignFile,
    isCacheable: () => true,
    log,
    ...overrides,
  });
}

beforeEach(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sign-cache-work-'));
  cacheDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sign-cache-')), 'cache');
  signCount = 0;
  log = { info: jest.fn(), warn: jest.fn() };
});

afterEach(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.rmSync(path.dirname(cacheDir), { recursive: true, force: true });
});

test('2回目は signtool を呼ばずにキャッシュの署名済みファイルをコピーする', async () => {
  const signer = makeSigner();

  const first = makeTask('a.exe', 'original');
  await signer(first);
  expect(signCount).toBe(1);
  expect(fs.readFileSync(first.path, 'utf8')).toBe('original|signed#1');

  const second = makeTask('a.exe', 'original');
  await signer(second);
  expect(signCount).toBe(1);
  expect(fs.readFileSync(second.path, 'utf8')).toBe('original|signed#1');
});

test('中身が違えば署名し直す', async () => {
  const signer = makeSigner();
  await signer(makeTask('a.exe', 'v1'));
  const task = makeTask('a.exe', 'v2');
  await signer(task);
  expect(signCount).toBe(2);
  expect(fs.readFileSync(task.path, 'utf8')).toBe('v2|signed#2');
});

test('signtool の引数（証明書など）が違えば署名し直す', async () => {
  const signer = makeSigner();
  await signer(makeTask('a.exe', 'same'));
  await signer(makeTask('a.exe', 'same', [...ARGS.slice(0, 4), 'OTHER_THUMBPRINT', ...ARGS.slice(5)]));
  expect(signCount).toBe(2);
});

test('説明文（/d、/du）だけが違うなら、チャンネルをまたいでキャッシュを共有する', async () => {
  const signer = makeSigner();
  await signer(makeTask('a.exe', 'same', [...ARGS, '/d', 'N Air', '/du', 'https://a.example']));
  const task = makeTask('a.exe', 'same', [...ARGS, '/d', 'N Air 実験版']);
  await signer(task);
  expect(signCount).toBe(1);
  expect(fs.readFileSync(task.path, 'utf8')).toBe('same|signed#1');
});

test('キャッシュ対象は説明文（/d、/du）を付けずに署名し、対象外は付けたまま署名する', async () => {
  const signed = [];
  const recordArgs = async (task) => signed.push({ args: task.computeSignToolArgs(true), task });
  const withDescription = [...ARGS, '/d', 'N Air(社内版)', '/du', 'https://a.example'];
  const withName = (task) => ({ ...task, name: 'N Air(社内版)', site: 'https://a.example' });

  await makeSigner({ signFile: recordArgs })(withName(makeTask('a.dll', 'x', withDescription)));
  await makeSigner({ signFile: recordArgs, isCacheable: () => false })(
    withName(makeTask('main.exe', 'y', withDescription)),
  );

  expect(signed[0].args.join(' ')).not.toMatch(/社内版|\/du|\/d /);
  // サブジェクト名指定の証明書では electron-builder が name / site から引数を作り直す
  expect(signed[0].task.name).toBeUndefined();
  expect(signed[0].task.site).toBeUndefined();
  expect(signed[1].args).toContain('N Air(社内版)');
  expect(signed[1].task.name).toBe('N Air(社内版)');
});

describe('pruneCache', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const prune = (now = Date.now()) => pruneCache(cacheDir, { maxAgeMs: 90 * DAY, now, log });
  const listFiles = () => fs.readdirSync(cacheDir).sort();

  test('使われているエントリは残し、長期間使われていないエントリは消す', async () => {
    const signer = makeSigner();
    await signer(makeTask('old.exe', 'old'));
    await signer(makeTask('new.exe', 'new'));
    const oldKey = computeCacheKey(sha('old'), makeTask('old.exe', 'old').computeSignToolArgs(true));
    const past = new Date(Date.now() - 100 * DAY);
    fs.utimesSync(path.join(cacheDir, `${oldKey}.json`), past, past);

    prune();
    expect(listFiles()).toHaveLength(2);
    expect(listFiles().some((f) => f.startsWith(oldKey))).toBe(false);
  });

  test('キャッシュを使うと更新日時が更新され、掃除で消えない', async () => {
    const signer = makeSigner();
    await signer(makeTask('a.exe', 'x'));
    const key = computeCacheKey(sha('x'), makeTask('a.exe', 'x').computeSignToolArgs(true));
    const past = new Date(Date.now() - 100 * DAY);
    fs.utimesSync(path.join(cacheDir, `${key}.json`), past, past);

    await signer(makeTask('a.exe', 'x')); // hit
    prune();
    expect(listFiles()).toHaveLength(2);
  });

  test('古い形式のエントリは、期限が切れるまで消さない', () => {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'old.json'), JSON.stringify({ file: 'x.exe' })); // 旧形式
    fs.writeFileSync(path.join(cacheDir, 'old.exe'), 'signed');
    prune();
    expect(listFiles()).toEqual(['old.exe', 'old.json']);
  });

  test('メタ情報がない・壊れている・署名済みファイルがないエントリは消す', async () => {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'aaa.json'), '{broken');
    fs.writeFileSync(path.join(cacheDir, 'aaa.exe'), 'signed');
    fs.writeFileSync(path.join(cacheDir, 'bbb.exe'), 'orphan'); // メタ情報なし
    fs.writeFileSync(path.join(cacheDir, 'ccc.json'), JSON.stringify({ formatVersion: 2 })); // 本体なし
    prune();
    expect(listFiles()).toEqual([]);
  });

  test('古い一時ファイルだけ消す', () => {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'a.exe.1.tmp'), 'x');
    fs.writeFileSync(path.join(cacheDir, 'b.exe.2.tmp'), 'x');
    const past = new Date(Date.now() - 2 * DAY);
    fs.utimesSync(path.join(cacheDir, 'a.exe.1.tmp'), past, past);
    prune();
    expect(listFiles()).toEqual(['b.exe.2.tmp']);
  });

  test('キャッシュのディレクトリがなくてもエラーにしない', () => {
    expect(() => prune()).not.toThrow();
  });
});

test('入力ファイルのパスが違っても、中身と引数が同じならキャッシュを使う', async () => {
  const signer = makeSigner();
  await signer(makeTask('a.exe', 'same'));
  const task = makeTask('b.exe', 'same');
  await signer(task);
  expect(signCount).toBe(1);
  expect(fs.readFileSync(task.path, 'utf8')).toBe('same|signed#1');
});

test('キャッシュ対象外のファイルは毎回署名し、キャッシュに保存しない', async () => {
  const signer = makeSigner({ isCacheable: () => false });
  await signer(makeTask('N Air.exe', 'main'));
  await signer(makeTask('N Air.exe', 'main'));
  expect(signCount).toBe(2);
  expect(fs.existsSync(cacheDir)).toBe(false);
});

test('キャッシュのファイルが壊れていたら署名し直す', async () => {
  const signer = makeSigner();
  const first = makeTask('a.exe', 'original');
  await signer(first);

  const key = computeCacheKey(
    require('crypto').createHash('sha256').update('original').digest('hex'),
    first.computeSignToolArgs(true),
  );
  fs.writeFileSync(path.join(cacheDir, `${key}.exe`), 'broken');

  const second = makeTask('a.exe', 'original');
  await signer(second);
  expect(signCount).toBe(2);
  expect(fs.readFileSync(second.path, 'utf8')).toBe('original|signed#2');
  expect(log.warn).toHaveBeenCalled();
});

test('署名に失敗したらエラーをそのまま投げ、キャッシュに保存しない', async () => {
  const signer = makeSigner({
    signFile: async () => {
      throw new Error('signtool failed');
    },
  });
  await expect(signer(makeTask('a.exe', 'x'))).rejects.toThrow('signtool failed');
  expect(fs.existsSync(cacheDir)).toBe(false);
});

describe('shouldCache', () => {
  const appInfo = { productFilename: 'N Air', version: '1.1.20261118-1' };

  test.each([
    ['N Air.exe', false],
    ['n air.exe', false],
    ['n-air-app-setup.1.1.20261118-1.exe', false],
    ['n-air-app-setup.1.1.20261118-1.__uninstaller.exe', false],
    ['obs64.exe', true],
    ['elevate.exe', true],
    ['crash-handler-process.exe', true],
  ])('%s → %s', (name, expected) => {
    expect(shouldCache(path.join('dist', 'win-unpacked', name), appInfo)).toBe(expected);
  });
});

/**
 * 最小限の PE ヘッダを持つファイルを作る（Certificate Table のサイズだけ指定できる）。
 * @param {{ pe32Plus?: boolean, certificateSize?: number }} [options]
 */
function makePe({ pe32Plus = true, certificateSize = 0 } = {}) {
  const peOffset = 0x80;
  const optionalHeaderOffset = peOffset + 24;
  const dataDirectoryOffset = optionalHeaderOffset + (pe32Plus ? 112 : 96);
  const buf = Buffer.alloc(dataDirectoryOffset + 16 * 8);
  buf.write('MZ', 0, 'latin1');
  buf.writeUInt32LE(peOffset, 0x3c);
  buf.write('PE\0\0', peOffset, 'latin1');
  buf.writeUInt16LE(pe32Plus ? 0x20b : 0x10b, optionalHeaderOffset);
  if (certificateSize > 0) {
    buf.writeUInt32LE(0x1000, dataDirectoryOffset + 4 * 8);
    buf.writeUInt32LE(certificateSize, dataDirectoryOffset + 4 * 8 + 4);
  }
  return buf;
}

describe('hasEmbeddedSignature', () => {
  test.each([
    ['PE32+ 署名なし', { pe32Plus: true }, false],
    ['PE32+ 署名あり', { pe32Plus: true, certificateSize: 0x2000 }, true],
    ['PE32 署名なし', { pe32Plus: false }, false],
    ['PE32 署名あり', { pe32Plus: false, certificateSize: 0x2000 }, true],
  ])('%s', (_, options, expected) => {
    const filePath = path.join(workDir, 'a.dll');
    fs.writeFileSync(filePath, makePe(options));
    expect(hasEmbeddedSignature(filePath)).toBe(expected);
  });

  test.each([
    ['PE でないファイル', Buffer.from('not a pe file')],
    ['途中で切れた PE', makePe().subarray(0, 0x90)],
  ])('%s は署名なしとして扱う', (_, content) => {
    const filePath = path.join(workDir, 'a.dll');
    fs.writeFileSync(filePath, content);
    expect(hasEmbeddedSignature(filePath)).toBe(false);
  });
});

describe('shouldSign', () => {
  const signed = { certificateSize: 0x2000 };

  /** @param {string} relativePath @param {Buffer} content */
  function put(relativePath, content) {
    const filePath = path.join(workDir, relativePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
    return filePath;
  }

  test('アプリ直下の未署名 DLL は署名する', () => {
    expect(shouldSign(put('ffmpeg.dll', makePe()))).toBe(true);
  });

  test('アプリ直下でも署名済みの DLL は署名しない', () => {
    const filePath = put('d3dcompiler_47.dll', makePe(signed));
    expect(shouldSign(filePath)).toBe(false);
  });

  test('app.asar.unpacked 配下の未署名 DLL も署名する', () => {
    const filePath = put(
      path.join('resources', 'app.asar.unpacked', 'node_modules', 'obs-studio-node', 'obs.dll'),
      makePe(),
    );
    expect(shouldSign(filePath)).toBe(true);
  });

  test('app.asar.unpacked 配下でも署名済みの DLL は署名しない', () => {
    const filePath = put(path.join('resources', 'app.asar.unpacked', 'tbb.dll'), makePe(signed));
    expect(shouldSign(filePath)).toBe(false);
  });

  test.each(['.node', '.vvfx'])('%s も未署名なら署名し、署名済みなら署名しない', (ext) => {
    expect(shouldSign(put(path.join('x', `a${ext}`), makePe()))).toBe(true);
    expect(shouldSign(put(path.join('x', `b${ext}`), makePe(signed)))).toBe(false);
  });

  test('拡張子の大文字小文字は区別しない', () => {
    const filePath = put(path.join('nvoice', 'UV.DLL'), makePe(signed));
    expect(shouldSign(filePath)).toBe(false);
  });

  test('exe は場所や署名の有無に関係なく署名する', () => {
    const filePath = put(
      path.join('resources', 'app.asar.unpacked', 'node_modules', 'obs-studio-node', 'obs64.exe'),
      makePe({ certificateSize: 0x2000 }),
    );
    expect(shouldSign(filePath)).toBe(true);
  });
});

describe('sign（electron-builder から呼ばれる入口）', () => {
  const OLD_ENV = process.env.NAIR_SIGN_CACHE_DIR;

  afterEach(() => {
    if (OLD_ENV === undefined) delete process.env.NAIR_SIGN_CACHE_DIR;
    else process.env.NAIR_SIGN_CACHE_DIR = OLD_ENV;
    jest.resetModules();
    jest.dontMock('electron-builder');
  });

  test('doSign には、説明文（name / site / /d）を外した task を渡す', async () => {
    process.env.NAIR_SIGN_CACHE_DIR = cacheDir;
    jest.resetModules();
    jest.doMock('electron-builder', () => ({ log: { info: jest.fn(), warn: jest.fn() } }), {
      virtual: true,
    });
    const { sign } = require('./sign-with-cache');

    const doSign = jest.fn(async () => {});
    const packager = {
      appInfo: { productFilename: 'N Air', version: '1.0.0' },
      signingManager: { value: Promise.resolve({ doSign }) },
    };
    const filePath = path.join(workDir, 'obs64.exe');
    fs.writeFileSync(filePath, 'unsigned');
    const configuration = {
      path: filePath,
      cscInfo: {},
      name: 'N Air(社内版)',
      site: 'https://a.example',
      computeSignToolArgs: () => [...ARGS, '/d', 'N Air(社内版)', filePath],
    };

    await sign(configuration, packager);

    expect(doSign).toHaveBeenCalledTimes(1);
    const [task] = doSign.mock.calls[0];
    expect(task.name).toBeUndefined();
    expect(task.site).toBeUndefined();
    expect(task.computeSignToolArgs(true).join(' ')).not.toContain('社内版');
  });
});
