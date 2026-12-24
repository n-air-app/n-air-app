const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const formatter = 'clang-format';
const requiredMajor = 21;
if (process.argv.length !== 2) {
  console.error('Usage: node scripts/format-native.cjs');
  process.exit(1);
}

const version = spawnSync(formatter, ['--version'], { encoding: 'utf8' });
if (version.status !== 0 || Number(version.stdout?.match(/\bclang-format version (\d+)\./)?.[1]) !== requiredMajor) {
  console.error(`Install clang-format ${requiredMajor}.x and make it available on PATH.`);
  process.exit(1);
}

const files = execFileSync('git', ['ls-files', '-z', '--',
  'native/common', 'native/obs-bridge/src', 'native/obs-bridge/tests',
  'native/windows-addon/src', 'native/windows-addon/tests',
], { cwd: root, encoding: 'utf8' }).split('\0').filter(file => /\.(?:c|cc|cpp|cxx|h|hh|hpp|hxx)$/.test(file));

for (let i = 0; i < files.length; i += 50) {
  const result = spawnSync(formatter, ['--style=file', '-i', ...files.slice(i, i + 50)], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.error) console.error(result.error.message);
  if (result.status !== 0) process.exit(result.status ?? 1);
}
