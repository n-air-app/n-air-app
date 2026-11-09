const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { withDevelopmentStage } = require('./obs-bridge-package');

function parseArguments(args) {
  const [backend, ...remaining] = args;
  if (!['osn', 'bridge'].includes(backend)) throw new Error('E2E backend must be osn or bridge');
  const files = [];
  let pattern;
  for (let index = 0; index < remaining.length; index++) {
    const argument = remaining[index];
    if (argument === '--') continue;
    if (argument === '--test-name-pattern' || argument.startsWith('--test-name-pattern=')) {
      if (pattern !== undefined) throw new Error('Duplicate test name pattern');
      pattern = argument === '--test-name-pattern' ? remaining[++index] : argument.slice('--test-name-pattern='.length);
      if (!pattern || pattern.startsWith('--')) throw new Error('Missing test name pattern');
      new RegExp(pattern);
    } else if (argument.startsWith('-')) {
      throw new Error(`Unknown E2E option: ${argument}`);
    } else {
      files.push(argument);
    }
  }
  return { backend, pattern, files };
}

function main(args) {
  const { backend, pattern, files } = parseArguments(args);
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
  } else {
    console.log('E2E OBS backend: osn');
    run(environment);
  }
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { parseArguments, main };
