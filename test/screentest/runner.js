const { execSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function screenshotCommand(root = path.resolve(__dirname, '../..')) {
  const directory = path.join(root, 'test-dist', 'test', 'screentest', 'tests');
  const files = fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.js'))
    .map(entry => entry.name).sort()
    .map(file => path.join(directory, file));
  if (!files.length) throw new Error('No compiled screentests found');
  return {
    executable: process.execPath,
    args: [path.join(root, 'bin', 'test-e2e.js'), 'bridge', ...files],
    options: { cwd: root, stdio: 'inherit' },
  };
}

function runScreenshots(root, spawn = spawnSync) {
  const { executable, args, options } = screenshotCommand(root);
  // The wrapper holds the verified stage lease until its synchronous test child exits.
  const result = spawn(executable, args, options);
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function main() {
  const CONFIG = JSON.parse(fs.readFileSync('test/screentest/config.json'));
  const branches = ['current', CONFIG.baseBranch];
  log('use branches', branches);

  const dir = CONFIG.dist;
  fs.rmSync(dir, { recursive: true, force: true });

  // create dir
  let currentPath = '';
  dir.split('/').forEach((dirName) => {
    currentPath += dirName;
    if (!fs.existsSync(currentPath)) fs.mkdirSync(currentPath);
    currentPath += '/';
  });

  for (const branchName of branches) {
    checkoutBranch(branchName, CONFIG);

    log('project compilation');
    try {
      execSync('pnpm run compile:ci');
    } catch (e) {
      err('compilation failed', e);
      return 1;
    }

    log('tests compilation');

    try {
      execSync('pnpm run compile-tests');
    } catch (e) {
      err('compilation failed', e);
      return 1;
    }

    log('creating screenshots');
    try {
      const status = runScreenshots();
      if (status !== 0) {
        err('creating screenshots failed');
        return status;
      }
    } catch (error) {
      err('creating screenshots failed', error);
      return 1;
    }
  }

  checkoutBranch(branches[0], CONFIG);

  log('comparing screenshots');
  try {
    execSync(`node test-dist/test/screentest/comparator.js ${branches[0]} ${branches[1]}`);
  } catch {
    err('comparing screenshots failed');
    return 1;
  }

  checkoutBranch(branches[0], CONFIG);
  return 0;
}

if (require.main === module) process.exitCode = main();
module.exports = { screenshotCommand, runScreenshots };

function log(...args) {
  console.log(...args);
}

function err(...args) {
  console.error(...args);
}

function checkoutBranch(branchName, CONFIG) {
  const branchPath = `${CONFIG.dist}/${branchName}`;
  if (!fs.existsSync(branchPath)) fs.mkdirSync(branchPath);
  if (branchName !== 'current') {
    log(`checkout ${branchName}`);
    execSync(`git checkout ${branchName}`);
    log('run pnpm install');
    execSync('pnpm install');
  }
  fs.writeFileSync(`${CONFIG.dist}/current-branch.txt`, branchName);
}
