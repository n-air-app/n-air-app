const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

// 配布物に入る、自前またはフォークでビルドしているネイティブモジュール。
// n-voice は自分のランタイムを同梱しているので対象にしない
const nativePackages = ['obs-studio-node', 'vosk-cli', 'crash-handler', 'font-manager', 'node-fontinfo'];

function findBinaries(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return findBinaries(fullPath);
    return /\.(dll|exe|node|vvfx)$/i.test(entry.name) ? [fullPath] : [];
  });
}

/** Visual C++ ランタイムを使うファイルなら、リンカーの版を返す */
function readLinkerVersion(file) {
  const data = fs.readFileSync(file);
  if (data.length < 0x40 || data.toString('latin1', 0, 2) !== 'MZ') return null;
  const pe = data.readUInt32LE(0x3c);
  if (data.toString('latin1', pe, pe + 4) !== 'PE\0\0') return null;
  if (!/(msvcp|vcruntime)140/i.test(data.toString('latin1'))) return null;
  return { major: data[pe + 26], minor: data[pe + 27] };
}

test('installer が求める Visual C++ ランタイムの下限は、同梱する DLL のツールセット以上', () => {
  const installer = fs.readFileSync(path.join(root, 'installer.nsh'), 'utf-8');
  const minMinor = Number(installer.match(/^!define VCREDIST_MIN_MINOR (\d+)\r?$/m)[1]);

  const binaries = nativePackages
    .flatMap((name) => findBinaries(path.join(root, 'node_modules', name)))
    .map((file) => ({ file: path.relative(root, file), version: readLinkerVersion(file) }))
    .filter(({ version }) => version?.major === 14);

  expect(binaries.length).toBeGreaterThan(0);
  expect(binaries.filter(({ version }) => version.minor > minMinor)).toEqual([]);
});
