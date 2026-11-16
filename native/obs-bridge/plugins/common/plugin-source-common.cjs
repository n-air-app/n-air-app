'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const common = require('../../scripts/obs-bridge-setup-common.cjs');
const official = require('../../official/obs-bridge-official');

const inventory = directory => official.spoutSourceInventory(directory);
const git = (directory, args) => execFileSync('git.exe', ['-C', directory, ...args], { encoding: 'utf8', windowsHide: true }).trim();
const read = file => { official.assertPlain(file); return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); };

function verifyCheckout(directory, spec, parent = false) {
  inventory(directory);
  common.assertGitMetadata(directory);
  if (git(directory, ['rev-parse', 'HEAD']) !== spec.revision
    || git(directory, ['remote', 'get-url', 'origin']).replace(/\.git$/, '') !== spec.repository
    || git(directory, ['status', '--porcelain', '--untracked-files=all', '--ignored'])
    || git(directory, ['submodule', 'status', '--recursive']).split('\n').some(line => line && !(parent ? /^-[a-f0-9]{40} / : /^[a-f0-9]{40} /).test(line.trim()))
    || git(directory, ['submodule', 'foreach', '--quiet', '--recursive', 'git status --porcelain --untracked-files=all --ignored'])) {
    throw new Error(`Plugin source pin/recursive clean mismatch: ${spec.name || 'baseline'}`);
  }
}

function verifyParent(inputs, spec) {
  const directory = path.join(inputs, 'plugins-parent');
  verifyCheckout(directory, spec, true);
  const receipt = read(`${directory}.receipt.json`);
  if (JSON.stringify(receipt.source) !== JSON.stringify(spec)) throw new Error('Plugin parent receipt mismatch');
  official.compareInventory(inventory(directory), receipt.files, 'plugin parent');
}

function verifyPlugin(inputs, parent, spec) {
  if (git(parent, ['ls-tree', 'HEAD', spec.gitlink]) !== `160000 commit ${spec.revision}\t${spec.gitlink}`) {
    throw new Error(`Plugin baseline gitlink mismatch: ${spec.name}`);
  }
  const directory = path.join(inputs, `${spec.name}-source`);
  verifyCheckout(directory, spec);
  const receipt = read(`${directory}.receipt.json`);
  const source = receipt.source;
  if (!source || ['name', 'repository', 'revision', 'gitlink'].some(key => source[key] !== spec[key])) {
    throw new Error(`Plugin source receipt mismatch: ${spec.name}`);
  }
  official.compareInventory(inventory(directory), receipt.files, spec.name);
}

function acquire(inputs, name, spec, parent = false) {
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
  if (!parent) {
    git(stage, ['-c', 'core.autocrlf=false', '-c', 'core.symlinks=false', 'submodule', 'update', '--init', '--recursive']);
    inventory(stage);
    common.assertGitMetadata(stage);
    git(stage, ['submodule', 'foreach', '--quiet', '--recursive', 'git config --local core.symlinks false']);
  }
  fs.renameSync(stage, directory);
  fs.writeFileSync(receipt, JSON.stringify({ source: spec, files: inventory(directory) }, null, 2) + '\n');
}

function deriveOwnedSource({ inputsDirectory, binaryDirectory, name, inputsSha256, patchSha256, files, patches, create = true }) {
  const root = path.join(binaryDirectory, 'official-plugin-sources');
  const directory = path.join(root, name);
  const stage = `${directory}.stage`;
  const source = path.join(inputsDirectory, `${name}-source`);
  const derived = path.join(directory, 'source');
  const owner = { owner: `${name}/plugin.cjs`, plugin: name, schema: 1, inputsSha256, patchSha256, files };
  const patchFiles = new Map(patches.map(patch => [patch.file, patch.bytes]));
  if (patchFiles.size !== patches.length || patches.some(patch => !files.some(file => file.path === patch.file))) {
    throw new Error(`Invalid derived plugin patches: ${name}`);
  }
  if (!fs.existsSync(directory)) {
    if (!create) throw new Error(`derived source missing: ${name}`);
    official.assertPlain(binaryDirectory, true);
    if (fs.existsSync(stage)) throw new Error(`Incomplete derived plugin source preserved: ${name}`);
    fs.mkdirSync(path.join(stage, 'source'), { recursive: true });
    for (const entry of files) {
      const target = path.join(stage, 'source', entry.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (patchFiles.has(entry.path)) fs.writeFileSync(target, patchFiles.get(entry.path));
      else fs.copyFileSync(path.join(source, entry.path), target);
    }
    fs.writeFileSync(path.join(stage, 'owner.json'), JSON.stringify(owner, null, 2) + '\n');
    fs.renameSync(stage, directory);
  }
  official.assertPlain(directory, true);
  const actualOwner = JSON.parse(fs.readFileSync(path.join(directory, 'owner.json'), 'utf8').replace(/^\uFEFF/, ''));
  if (JSON.stringify(actualOwner) !== JSON.stringify(owner)) throw new Error(`Derived plugin source owner mismatch: ${name}`);
  official.compareInventory(inventory(derived), files, `derived ${name}`);
  if (fs.readdirSync(directory).sort().join('/') !== 'owner.json/source') {
    throw new Error(`Derived plugin source contains unexpected files: ${name}`);
  }
  return owner;
}

module.exports = { verifyCheckout, verifyParent, verifyPlugin, acquire, deriveOwnedSource };
