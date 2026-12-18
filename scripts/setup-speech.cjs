const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const pin = require('./speech-runtime.json');
const repository = 'nyosegawa/speech.cpp';
const root = path.join(__dirname, '..', '.local');
const destination = path.join(root, 'speech');
const receiptName = '.speech-runtime-receipt.json';

function hash(data) {
  return createHash('sha256').update(data).digest('hex');
}

async function fetchAsset(url, options) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000), ...options });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response;
}

async function download(url, sha256) {
  const response = await fetchAsset(url);
  const data = Buffer.from(await response.arrayBuffer());
  if (hash(data) !== sha256) throw new Error(`SHA-256 mismatch: ${url}`);
  return data;
}

function runSpeech(directory, args) {
  const result = spawnSync(path.join(directory, 'speech.exe'), args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
    env: { ...process.env, SPEECH_NO_UPDATE_CHECK: '1', SPEECH_MODEL_DIR: path.join(directory, 'probe-models') },
  });
  if (result.error || result.status !== 0) {
    throw result.error ?? new Error(`speech ${args.join(' ')} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

async function fingerprint(directory) {
  const names = (await fs.readdir(directory)).filter((name) => name !== receiptName).sort();
  const files = {};
  for (const name of names) {
    const file = path.join(directory, name);
    if (!(await fs.lstat(file)).isFile()) throw new Error(`Unexpected speech runtime entry: ${name}`);
    files[name] = hash(await fs.readFile(file));
  }
  return files;
}

async function canReuse() {
  try {
    const receipt = JSON.parse(await fs.readFile(path.join(destination, receiptName), 'utf8'));
    return receipt.pin === hash(JSON.stringify(pin))
      && JSON.stringify(receipt.files) === JSON.stringify(await fingerprint(destination));
  } catch {
    return false;
  }
}

async function withStagedRuntime(config, useRuntime) {
  await fs.mkdir(root, { recursive: true });
  const temporary = await fs.mkdtemp(path.join(root, 'speech-setup-'));
  try {
    const archive = path.join(temporary, 'speech.zip');
    const output = path.join(temporary, 'speech');
    await fs.mkdir(output);
    await fs.writeFile(archive, await download(config.windowsX64.url, config.windowsX64.sha256));
    const extracted = spawnSync('tar.exe', ['-xf', archive, '-C', output], { stdio: 'inherit' });
    if (extracted.error || extracted.status !== 0) throw extracted.error ?? new Error('Cannot extract speech.cpp');
    await fs.writeFile(path.join(output, 'LICENSE'), await download(config.license.url, config.license.sha256));
    for (const { name, url, sha256 } of config.thirdPartyLicenses) {
      await fs.writeFile(path.join(output, name), await download(url, sha256));
    }
    const version = runSpeech(output, ['--version']);
    if (version.match(/^speech\.cpp ([^,\s]+)/)?.[1] !== config.version) {
      throw new Error(`Unexpected speech.cpp version: ${version}`);
    }
    await useRuntime(output, version);
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

async function update(tag) {
  if (tag && !/^v?\d+\.\d+\.\d+$/.test(tag)) throw new Error('Use a version such as v0.19.0');
  const endpoint = tag ? `tags/v${tag.replace(/^v/, '')}` : 'latest';
  const response = await fetchAsset(`https://api.github.com/repos/${repository}/releases/${endpoint}`, {
    headers: { Accept: 'application/vnd.github+json' },
  });
  const release = await response.json();
  if (!/^v\d+\.\d+\.\d+$/.test(release.tag_name)) throw new Error(`Unsupported release tag: ${release.tag_name}`);
  const version = release.tag_name.slice(1);
  const name = `speech-${version}-windows-x64-vulkan.zip`;
  const url = `https://github.com/${repository}/releases/download/${release.tag_name}/${name}`;
  const asset = release.assets.find((item) => item.name === name && item.browser_download_url === url);
  if (!/^sha256:[a-f0-9]{64}$/.test(asset?.digest ?? '')) throw new Error(`Missing official SHA-256 for ${name}`);

  const licenseUrl = `https://raw.githubusercontent.com/${repository}/${release.tag_name}/LICENSE`;
  const license = Buffer.from(await (await fetchAsset(licenseUrl)).arrayBuffer());
  // Reject license changes until the new terms have been reviewed manually.
  if (hash(license) !== pin.license.sha256) throw new Error(`Review the changed upstream license: ${licenseUrl}`);
  const treeResponse = await fetchAsset(`https://api.github.com/repos/${repository}/git/trees/${release.tag_name}`);
  const { tree } = await treeResponse.json();
  const ggml = tree.find((entry) => entry.path === 'ggml' && entry.type === 'commit')?.sha;
  if (!/^[a-f0-9]{40}$/.test(ggml ?? '')) throw new Error('Cannot locate the release ggml submodule');
  const next = {
    version,
    windowsX64: { url, sha256: asset.digest.slice('sha256:'.length) },
    license: { ...pin.license, url: licenseUrl },
    thirdPartyLicenses: pin.thirdPartyLicenses.map((entry) => ({
      ...entry,
      url: entry.name === 'LICENSE-ggml.txt'
        ? `https://raw.githubusercontent.com/nyosegawa/ggml/${ggml}/LICENSE`
        : entry.url.replace(`/v${pin.version}/`, `/${release.tag_name}/`),
    })),
  };
  if (version === pin.version) {
    if (JSON.stringify(next) !== JSON.stringify(pin)) throw new Error('Pinned release metadata has changed');
    console.log(`speech.cpp ${version} is already pinned`);
    return;
  }

  await withStagedRuntime(next, async (output) => {
    const { models } = JSON.parse(runSpeech(output, ['models', '--json']));
    if (!models.some((model) => model.task === 'recognition') || !models.some((model) => model.name === 'silero-vad')) {
      throw new Error('speech.cpp model catalog is missing recognition models or Silero VAD');
    }
    const file = path.join(__dirname, 'speech-runtime.json');
    const temporary = `${file}.${process.pid}.tmp`;
    try {
      await fs.writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { flag: 'wx' });
      await fs.rename(temporary, file);
    } finally {
      await fs.rm(temporary, { force: true });
    }
  });
  console.log(`speech.cpp ${version} pinned. Review speech-runtime.json and run pnpm install to apply it.`);
}

async function ensureSpeechRuntime({ optional = false } = {}) {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    if (optional) return;
    throw new Error('speech.cpp setup requires Windows x64');
  }
  if (await canReuse()) {
    console.log(`speech.cpp ${pin.version} already verified`);
    return;
  }
  await withStagedRuntime(pin, async (output, version) => {
    const receipt = { pin: hash(JSON.stringify(pin)), files: await fingerprint(output) };
    await fs.writeFile(path.join(output, receiptName), JSON.stringify(receipt));
    const backup = await fs.mkdtemp(path.join(root, 'speech-backup-'));
    const previous = path.join(backup, 'speech');
    let moved = false;
    try {
      try {
        await fs.rename(destination, previous);
        moved = true;
      } catch (error) {
        if (error.code !== 'ENOENT') throw new Error('Cannot replace speech.cpp. Close N Air and retry.', { cause: error });
      }
      try {
        await fs.rename(output, destination);
      } catch (error) {
        if (moved) {
          await fs.rename(previous, destination);
          moved = false;
        }
        throw error;
      }
    } catch (error) {
      if (!moved) await fs.rmdir(backup);
      throw error;
    }
    await fs.rm(backup, { recursive: true, force: true }).catch((error) => {
      console.warn(`Could not remove previous speech.cpp runtime at ${backup}: ${error.message}`);
    });
    console.log(version);
  });
}

async function copySpeechRuntime(resources) {
  await ensureSpeechRuntime();
  const required = [
    'speech.exe', 'speech.dll', 'ggml.dll', 'ggml-base.dll', 'ggml-cpu-x64.dll', 'ggml-vulkan.dll', 'LICENSE',
    ...pin.thirdPartyLicenses.map(({ name }) => name),
  ];
  const names = await fs.readdir(destination);
  for (const name of required) {
    if (!names.includes(name)) throw new Error(`Missing speech runtime file: ${name}`);
  }
  const target = path.join(resources, 'speech');
  await fs.mkdir(target, { recursive: true });
  const runtimeFiles = new Set([...required, ...names.filter((name) => /^ggml-cpu-[a-z0-9]+\.dll$/.test(name))]);
  for (const name of runtimeFiles) {
    await fs.copyFile(path.join(destination, name), path.join(target, name));
  }
}

async function main([mode, tag, ...rest]) {
  if (rest.length || (tag && mode !== '--update') || (mode && !['--update', '--postinstall'].includes(mode))) {
    throw new Error('Usage: setup-speech.cjs [--postinstall | --update [tag]]');
  }
  if (mode === '--update') {
    if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('speech.cpp update requires Windows x64');
    return update(tag);
  }
  return ensureSpeechRuntime({ optional: mode === '--postinstall' });
}

module.exports = { copySpeechRuntime };

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
