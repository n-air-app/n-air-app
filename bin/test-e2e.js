const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { withDevelopmentStage } = require('../native/obs-bridge/scripts/obs-bridge-package');

function parseArguments(args) {
  const remaining = args.filter(argument => argument !== '--');
  if (remaining[0] === 'osn') throw new Error('E2E requires the official bridge; OSN is unsupported');
  if (remaining[0] === 'bridge') remaining.shift();
  const backend = 'bridge';
  const files = [];
  let pattern;
  let shard;
  for (let index = 0; index < remaining.length; index++) {
    const argument = remaining[index];
    if (argument === '--') continue;
    if (argument === '--test-name-pattern' || argument.startsWith('--test-name-pattern=')) {
      if (pattern !== undefined) throw new Error('Duplicate test name pattern');
      pattern = argument === '--test-name-pattern' ? remaining[++index] : argument.slice('--test-name-pattern='.length);
      if (!pattern || pattern.startsWith('--')) throw new Error('Missing test name pattern');
      new RegExp(pattern);
    } else if (argument === '--test-shard' || argument.startsWith('--test-shard=')) {
      if (shard !== undefined) throw new Error('Duplicate test shard');
      shard = argument === '--test-shard' ? remaining[++index] : argument.slice('--test-shard='.length);
      if (!/^[1-9]\d*\/[1-9]\d*$/.test(shard || '') || Number(shard.split('/')[0]) > Number(shard.split('/')[1])) {
        throw new Error('Invalid test shard');
      }
    } else if (argument.startsWith('-')) {
      throw new Error(`Unknown E2E option: ${argument}`);
    } else {
      files.push(argument);
    }
  }
  return { backend, pattern, files, ...(shard === undefined ? {} : { shard }) };
}

function main(args) {
  const { backend, pattern, files, shard } = parseArguments(args);
  const root = path.resolve(__dirname, '..');
  const testFiles = files.length ? files : ['e2e', 'api'].flatMap(directory => {
    const folder = path.join(root, 'test-dist', 'test', directory);
    return require('node:fs').readdirSync(folder).filter(file => file.endsWith('.js')).sort()
      .map(file => path.join(folder, file));
  });
  if (!testFiles.length) throw new Error('No compiled E2E/API tests found');
  function run(environment) {
    const result = spawnSync(process.execPath, [
      '--test', '--test-force-exit', '--test-concurrency=1',
      ...(shard === undefined ? [] : [`--test-shard=${shard}`]),
      ...(pattern === undefined ? [] : [`--test-name-pattern=${pattern}`]), ...testFiles,
    ], { cwd: root, env: environment, stdio: 'inherit' });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  }
  const environment = { ...process.env, NAIR_OBS_BACKEND: backend };
  if (backend === 'bridge') {
    withDevelopmentStage({ resources: path.join(root, '.local', 'obs-bridge-e2e', 'resources') }, stage => {
      console.log(`E2E OBS backend: bridge (${stage.directory})`);
      run({ ...environment, ...stage.environment });
    });
  }
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { parseArguments, main };
