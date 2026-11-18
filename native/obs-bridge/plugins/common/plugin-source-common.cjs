'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const common = require('../../scripts/obs-bridge-setup-common.cjs');
const official = require('../../official/obs-bridge-official');

const inventory = directory => official.spoutSourceInventory(directory);
const git = (directory, args) => execFileSync('git.exe', ['-C', directory, ...args], { encoding: 'utf8', windowsHide: true }).trim();

function verifyCheckout(directory, spec) {
  inventory(directory);
  common.assertGitMetadata(directory);
  if (git(directory, ['rev-parse', 'HEAD']) !== spec.revision
    || git(directory, ['remote', 'get-url', 'origin']).replace(/\.git$/, '') !== spec.repository
    || git(directory, ['status', '--porcelain', '--untracked-files=all', '--ignored'])
    || git(directory, ['submodule', 'status', '--recursive']).split('\n').some(line => line && !/^[a-f0-9]{40} /.test(line.trim()))
    || git(directory, ['submodule', 'foreach', '--quiet', '--recursive', 'git status --porcelain --untracked-files=all --ignored'])) {
    throw new Error(`Plugin source pin/recursive clean mismatch: ${spec.name || 'baseline'}`);
  }
}

function acquire(inputs, name, spec) {
  const directory = path.join(inputs, name);
  if (fs.existsSync(directory)) return;
  const receipt = `${directory}.receipt.json`;
  const stage = `${directory}.stage`;
  official.assertPlain(inputs, true);
  if (fs.existsSync(receipt) || fs.existsSync(stage)) throw new Error(`Partial plugin acquisition preserved: ${name}`);
  execFileSync('git.exe', ['init', stage], { stdio: 'inherit' });
  git(stage, ['config', '--local', 'core.symlinks', 'false']);
  git(stage, ['remote', 'add', 'origin', spec.repository]);
  git(stage, ['fetch', '--depth', '1', 'origin', spec.revision]);
  git(stage, ['-c', 'core.autocrlf=false', 'checkout', '--detach', spec.revision]);
  git(stage, ['-c', 'core.autocrlf=false', '-c', 'core.symlinks=false', 'submodule', 'update', '--init', '--recursive']);
  inventory(stage);
  common.assertGitMetadata(stage);
  git(stage, ['submodule', 'foreach', '--quiet', '--recursive', 'git config --local core.symlinks false']);
  fs.renameSync(stage, directory);
  fs.writeFileSync(receipt, JSON.stringify({ source: spec, files: inventory(directory) }, null, 2) + '\n');
}

module.exports = { verifyCheckout, acquire };
