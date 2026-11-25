import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';

import { NativeTransportAddon } from './native-transport';
import { BridgeRuntimePaths, createRuntimeOwner, validateBridgePackage, validateBridgeRuntime } from './runtime-owner';

let directory: string;
let paths: BridgeRuntimePaths;

beforeEach(() => {
  directory = mkdtempSync(path.join(process.cwd(), '.nair-runtime-test-'));
  paths = officialPaths();
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

test('validates generated runtime provenance and rejects changed binaries', () => {
  expect(() => validateBridgeRuntime(paths)).not.toThrow();
  writeFileSync(path.join(paths.runtime, 'obs.dll'), 'changed');
  expect(() => validateBridgeRuntime(paths)).toThrow('provenance');
});

function officialPaths(): BridgeRuntimePaths {
  const root = path.join(directory, 'runtime');
  const runtime = path.join(root, 'bin', '64bit');
  mkdirSync(runtime, { recursive: true });
  const data = path.join(root, 'data', 'libobs');
  mkdirSync(data, { recursive: true });
  writeFileSync(path.join(data, 'default.effect'), 'fixture');
  for (const plugin of ['image-source', 'obs-browser', 'obs-ffmpeg', 'obs-filters',
    'obs-outputs', 'obs-x264', 'obs-text', 'obs-transitions', 'win-capture',
    'win-dshow', 'win-wasapi', 'rtmp-services']) {
    const folder = path.join(root, 'obs-plugins', '64bit');
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, `${plugin}.dll`), 'fixture');
  }
  for (const name of ['obs-browser-page.exe', 'libcef.dll']) {
    writeFileSync(path.join(root, 'obs-plugins', '64bit', name), 'fixture');
  }
  const addon = path.join(directory, 'obs_bridge.node');
  const backend = path.join(runtime, 'obs_backend.exe');
  for (const file of [addon, backend, path.join(runtime, 'obs.dll'), path.join(runtime, 'obs-ffmpeg-mux.exe')]) {
    writeFileSync(file, 'fixture');
  }
  const hash = createHash('sha256').update('fixture').digest('hex');
  const vstAssets = ['obs-plugins/64bit/obs-vst.dll', 'data/obs-plugins/obs-vst/locale/en-US.ini',
    'bin/64bit/Qt6Core.dll', 'bin/64bit/Qt6Gui.dll', 'bin/64bit/Qt6Widgets.dll', 'bin/64bit/platforms/qwindows.dll'];
  for (const file of vstAssets) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), 'fixture');
  }
  writeFileSync(path.join(runtime, 'official-runtime-provenance.json'), '\uFEFF' + JSON.stringify({
    version: '30.2.3',
    schemaVersion: 1, supplier: 'official', sdkSourceCommit: '144599fbff18e348652ccadfc3ca08794a03d970',
    runtimeArchiveSha256: 'c5bf721258f6d8b2342ed39f04e65cdd3a07a9d1300654471d4be91d87fee65b',
    excludedModules: ['frontend-tools', 'aja-output-ui', 'decklink-output-ui',
      'aja', 'decklink', 'decklink-captions', 'obs-websocket'],
    vstHost: 'qt6-main-thread-v1', vstAssets: vstAssets.map(file => ({ path: file, bytes: 7, sha256: hash })),
    releaseReady: false,
    obsSha256: hash, muxHelperSha256: hash,
  }));
  return { addon, backend, runtime };
}

test('creates an official runtime owner without an upstream marker and restores PATH on spawn', () => {
  const official = paths;
  const environment = { PATH: 'original-path' };
  const addon: NativeTransportAddon = { create: jest.fn(() => {
    expect(environment.PATH).toBe(`${official.runtime};original-path`);
    return { request: jest.fn(), close: jest.fn() };
  }) };
  const load = jest.fn(() => addon);
  const owner = createRuntimeOwner(official, load, jest.fn(), environment);
  expect(load).toHaveBeenCalledWith(official.addon);
  owner.IPC.host('official');
  expect(environment.PATH).toBe('original-path');
  expect(addon.create).toHaveBeenCalledTimes(1);
  expect(() => validateBridgeRuntime(paths)).not.toThrow();
});

test.each(['obs.dll', 'obs-ffmpeg-mux.exe'])('rejects changed official binary %s before loading an addon', file => {
  const official = paths;
  writeFileSync(path.join(official.runtime, file), 'changed');
  const load = jest.fn();
  expect(() => createRuntimeOwner(official, load, jest.fn())).toThrow('provenance');
  expect(load).not.toHaveBeenCalled();
});

test.each([
  ['schemaVersion', 2], ['supplier', 'upstream'], ['version', '30.2.4'],
  ['sdkSourceCommit', 'wrong'], ['runtimeArchiveSha256', 'wrong'],
  ['releaseReady', true], ['excludedModules', []],
  ['vstHost', 'stub'], ['vstAssets', []],
  ['obsSha256', 'wrong'], ['muxHelperSha256', 'wrong'],
])('rejects invalid official receipt field %s', (field, value) => {
  const official = paths;
  const manifest = path.join(official.runtime, 'official-runtime-provenance.json');
  const receipt = JSON.parse(readFileSync(manifest, 'utf8').replace(/^\uFEFF/, ''));
  writeFileSync(manifest, JSON.stringify({ ...receipt, [field as string]: value }));
  const load = jest.fn();
  expect(() => createRuntimeOwner(official, load, jest.fn())).toThrow('provenance');
  expect(load).not.toHaveBeenCalled();
});

test.each([
  'data/libobs/default.effect',
  ...['image-source', 'obs-browser', 'obs-ffmpeg', 'obs-filters', 'obs-outputs', 'obs-x264',
    'obs-text', 'obs-transitions', 'win-capture', 'win-dshow', 'win-wasapi', 'rtmp-services']
    .map(plugin => `obs-plugins/64bit/${plugin}.dll`),
  'obs-plugins/64bit/obs-browser-page.exe', 'obs-plugins/64bit/libcef.dll',
  'bin/64bit/obs.dll', 'bin/64bit/obs-ffmpeg-mux.exe', 'bin/64bit/official-runtime-provenance.json',
  'obs-plugins/64bit/obs-vst.dll', 'data/obs-plugins/obs-vst/locale/en-US.ini',
  'bin/64bit/Qt6Core.dll', 'bin/64bit/Qt6Gui.dll', 'bin/64bit/Qt6Widgets.dll', 'bin/64bit/platforms/qwindows.dll',
])('rejects missing official asset %s before loading an addon', file => {
  const official = paths;
  rmSync(path.join(directory, 'runtime', file));
  const load = jest.fn();
  expect(() => createRuntimeOwner(official, load, jest.fn())).toThrow('missing');
  expect(load).not.toHaveBeenCalled();
});

test.each(['', '{}', '{invalid'])('rejects malformed official provenance without falling back: %s', receipt => {
  const official = paths;
  writeFileSync(path.join(official.runtime, 'official-runtime-provenance.json'), receipt);
  const load = jest.fn();
  expect(() => createRuntimeOwner(official, load, jest.fn())).toThrow('provenance');
  expect(load).not.toHaveBeenCalled();
});

test.each(['mux-sdk-provenance.json', 'upstream-runtime-provenance.json'])(
  'rejects obsolete marker %s even alongside a valid official marker', marker => {
    writeFileSync(path.join(paths.runtime, marker), '{}');
    const load = jest.fn();
    expect(() => createRuntimeOwner(paths, load, jest.fn())).toThrow('Obsolete');
    expect(load).not.toHaveBeenCalled();
  });

test.each(['obs-plugins/64bit/obs-vst.dll', 'data/obs-plugins/obs-vst/locale/en-US.ini',
  'bin/64bit/Qt6Core.dll', 'bin/64bit/Qt6Gui.dll', 'bin/64bit/Qt6Widgets.dll', 'bin/64bit/platforms/qwindows.dll'])(
  'rejects changed official VST host asset %s', file => {
    const official = paths;
    writeFileSync(path.join(directory, 'runtime', file), 'changed');
    expect(() => validateBridgeRuntime(official)).toThrow('provenance');
  });

test.each(['duplicate', 'unexpected', 'bytes', 'sha256'])('rejects invalid official VST inventory: %s', change => {
  const manifest = path.join(paths.runtime, 'official-runtime-provenance.json');
  const receipt = JSON.parse(readFileSync(manifest, 'utf8').replace(/^\uFEFF/, ''));
  if (change === 'duplicate') receipt.vstAssets[1] = receipt.vstAssets[0];
  else if (change === 'unexpected') receipt.vstAssets[0].path = 'unexpected.dll';
  else receipt.vstAssets[0][change] = change === 'bytes' ? 8 : 'wrong';
  writeFileSync(manifest, JSON.stringify(receipt));
  const load = jest.fn();
  expect(() => createRuntimeOwner(paths, load, jest.fn())).toThrow('provenance');
  expect(load).not.toHaveBeenCalled();
});

test.each(['frontend-tools', 'aja-output-ui', 'decklink-output-ui', 'aja', 'decklink', 'decklink-captions', 'obs-websocket']
  .flatMap(module => ['dll', 'pdb'].map(extension => `${module}.${extension}`)))(
  'rejects excluded official module: %s', file => {
    const official = paths;
    writeFileSync(path.join(directory, 'runtime', 'obs-plugins', '64bit', file), 'fixture');
    expect(() => validateBridgeRuntime(official)).toThrow('provenance');
  });

test('revalidates official runtime before spawning the backend', () => {
  const official = paths;
  const addon: NativeTransportAddon = { create: jest.fn() };
  const owner = createRuntimeOwner(official, () => addon, jest.fn());
  writeFileSync(path.join(official.runtime, 'obs-ffmpeg-mux.exe'), 'changed');
  expect(() => owner.IPC.host('official')).toThrow('provenance');
  expect(addon.create).not.toHaveBeenCalled();
});

test('rejects a previously valid source-built upstream runtime before loading an addon', () => {
  rmSync(path.join(paths.runtime, 'official-runtime-provenance.json'));
  const hash = createHash('sha256').update('fixture').digest('hex');
  writeFileSync(path.join(paths.runtime, 'upstream-runtime-provenance.json'), JSON.stringify({
    version: '30.2.3', commit: '144599fbff18e348652ccadfc3ca08794a03d970',
    obsSha256: hash, muxHelperSha256: hash,
  }));
  const load = jest.fn();
  expect(() => createRuntimeOwner(paths, load, jest.fn())).toThrow('Obsolete');
  expect(load).not.toHaveBeenCalled();
});

test.each([true, false])('rejects old mux layout without fallback (marker present: %s)', marker => {
  const runtime = path.join(directory, 'old-runtime');
  for (const folder of ['data/libobs', 'obs-plugins/64bit', 'resources']) {
    mkdirSync(path.join(runtime, folder), { recursive: true });
  }
  for (const file of ['obs.dll', 'obs-ffmpeg-mux.exe', 'resources/roboto.png']) {
    writeFileSync(path.join(runtime, file), 'fixture');
  }
  if (marker) {
    const hash = createHash('sha256').update('fixture').digest('hex');
    writeFileSync(path.join(runtime, 'mux-sdk-provenance.json'), JSON.stringify({
      tag: '30.2.4sl41', commit: 'a14a0c90dd99ddc25d3079362bc18f2282560518',
      baselineObsSha256: '06a86cf702e2a9ee9d3df2536dce254ee0732ef9e6d772675ea64aeb4ef772e0',
      builtObsSha256: hash, muxHelperSha256: hash,
    }));
  }
  const load = jest.fn();
  expect(() => createRuntimeOwner({ ...paths, runtime }, load, jest.fn())).toThrow(marker ? 'Obsolete' : 'missing');
  expect(load).not.toHaveBeenCalled();
});

test('rejects the old flat layout even with a valid official marker', () => {
  const runtime = path.join(directory, 'runtime');
  writeFileSync(path.join(runtime, 'official-runtime-provenance.json'),
    readFileSync(path.join(paths.runtime, 'official-runtime-provenance.json')));
  const load = jest.fn();
  expect(() => createRuntimeOwner({ ...paths, runtime }, load, jest.fn())).toThrow('bin/64bit');
  expect(load).not.toHaveBeenCalled();
});

test('rejects missing assets and relative executable paths before loading an addon', () => {
  const load = jest.fn();
  expect(() => createRuntimeOwner({ ...paths, backend: 'relative.exe' }, load, jest.fn())).toThrow('absolute');
  rmSync(path.join(directory, 'runtime', 'data', 'libobs', 'default.effect'));
  expect(() => createRuntimeOwner(paths, load, jest.fn())).toThrow('missing');
  expect(load).not.toHaveBeenCalled();
});

test.each([undefined, 'original-path'])('restores parent PATH after synchronous spawn: %s', previous => {
  const environment: NodeJS.ProcessEnv = previous === undefined ? {} : { PATH: previous };
  const addon: NativeTransportAddon = { create: jest.fn(() => {
    expect(environment.PATH).toBe(`${paths.runtime};${previous ?? ''}`);
    return { request: jest.fn(), close: jest.fn() };
  }) };
  const owner = createRuntimeOwner(paths, () => addon, jest.fn(), environment);
  expect(addon.create).not.toHaveBeenCalled();
  owner.IPC.host('main');
  expect(environment.PATH).toBe(previous);
  expect(Object.prototype.hasOwnProperty.call(environment, 'PATH')).toBe(previous !== undefined);
  expect(addon.create).toHaveBeenCalledTimes(1);
});

test.each([undefined, 'original-path'])('restores PATH even when backend spawn fails: %s', previous => {
  const environment: NodeJS.ProcessEnv = previous === undefined ? {} : { PATH: previous };
  const addon: NativeTransportAddon = { create: () => { throw new Error('spawn failed'); } };
  const owner = createRuntimeOwner(paths, () => addon, jest.fn(), environment);
  expect(() => owner.IPC.host('main')).toThrow('spawn failed');
  expect(environment.PATH).toBe(previous);
  expect(Object.prototype.hasOwnProperty.call(environment, 'PATH')).toBe(previous !== undefined);
  expect(() => owner.facade).toThrow('not connected');
});

test('revalidates runtime before every fresh backend spawn', () => {
  const addon: NativeTransportAddon = { create: jest.fn() };
  const owner = createRuntimeOwner(paths, () => addon, jest.fn());
  writeFileSync(path.join(paths.runtime, 'obs-ffmpeg-mux.exe'), 'changed');
  expect(() => owner.IPC.host('main')).toThrow('provenance');
  expect(addon.create).not.toHaveBeenCalled();
});

test.each(['mux-sdk-provenance.json', 'upstream-runtime-provenance.json', 'official-runtime-provenance.json'])(
  'revalidates runtime markers before spawning: %s', marker => {
    const environment = { PATH: 'original-path' };
    const addon: NativeTransportAddon = { create: jest.fn() };
    const owner = createRuntimeOwner(paths, () => addon, jest.fn(), environment);
    if (marker === 'official-runtime-provenance.json') rmSync(path.join(paths.runtime, marker));
    else writeFileSync(path.join(paths.runtime, marker), '{}');
    expect(() => owner.IPC.host('main')).toThrow(marker === 'official-runtime-provenance.json' ? 'missing' : 'Obsolete');
    expect(addon.create).not.toHaveBeenCalled();
    expect(environment.PATH).toBe('original-path');
  });

function packageManifest() {
  const files: { path: string; sha256: string }[] = [];
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const target = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(target);
      else files.push({ path: path.relative(directory, target), sha256: createHash('sha256').update(readFileSync(target)).digest('hex') });
    }
  };
  walk(directory);
  return { version: 1, backend: 'bridge', runtimeDirectory: 'runtime/bin/64bit', files };
}

function writePackageManifest(manifest: unknown): string {
  const content = JSON.stringify(manifest);
  writeFileSync(path.join(directory, 'package-manifest.json'), content);
  return createHash('sha256').update(content).digest('hex');
}

test('revalidates every staged asset and rejects manifest or layout changes', () => {
  const packagePaths = paths;
  const manifest = JSON.stringify(packageManifest());
  writeFileSync(path.join(directory, 'package-manifest.json'), manifest);
  const manifestSha256 = createHash('sha256').update(manifest).digest('hex');
  expect(() => validateBridgePackage(packagePaths, manifestSha256)).not.toThrow();
  expect(() => validateBridgePackage(packagePaths)).toThrow('manifest');
  expect(() => validateBridgePackage({ ...packagePaths, backend: path.join(directory, 'backend.exe') }, manifestSha256)).toThrow('manifest');
  const addon: NativeTransportAddon = { create: jest.fn() };
  const environment = { PATH: 'original-path', NAIR_OBS_BRIDGE_PACKAGE_SHA256: manifestSha256 };
  const owner = createRuntimeOwner(packagePaths, () => addon, jest.fn(), environment);
  writeFileSync(path.join(directory, 'runtime', 'data', 'libobs', 'default.effect'), 'changed');
  const load = jest.fn();
  expect(() => createRuntimeOwner(packagePaths, load, jest.fn(), environment)).toThrow('manifest');
  expect(load).not.toHaveBeenCalled();
  expect(() => owner.IPC.host('main')).toThrow('manifest');
  expect(addon.create).not.toHaveBeenCalled();
  expect(environment.PATH).toBe('original-path');
});

test('shares main verification for the first spawn but rejects changed assets on respawn', () => {
  const manifestSha256 = writePackageManifest(packageManifest());
  const startup = { ...paths, manifestSha256 };
  const addon: NativeTransportAddon = { create: jest.fn(() => ({ request: jest.fn(), close: jest.fn() })) };
  const read = jest.spyOn(require('node:fs'), 'readFileSync');
  const asset = path.join(directory, 'runtime', 'data', 'libobs', 'default.effect');
  const owner = (() => {
    try {
      const result = createRuntimeOwner(paths, () => addon, jest.fn(), {}, startup);
      expect(result.IPC.host('main')).toBe(0);
      expect(read).not.toHaveBeenCalledWith(asset);
      expect(read).not.toHaveBeenCalledWith(path.join(directory, 'package-manifest.json'));
      return result;
    } finally {
      read.mockRestore();
    }
  })();
  const connection = (addon.create as jest.Mock).mock.results[0].value;
  connection.request.mockImplementation(() => { throw new Error('connection closed'); });
  expect(() => owner.IPC.disconnect()).toThrow();
  writeFileSync(asset, 'changed');
  expect(() => owner.IPC.host('main')).toThrow('manifest');
  expect(addon.create).toHaveBeenCalledTimes(1);
});

test.each([undefined, 'runtime', 'runtime/bin', 'other/bin/64bit'])(
  'rejects missing or obsolete package runtime directory: %s', runtimeDirectory => {
    const hash = writePackageManifest({ ...packageManifest(), runtimeDirectory });
    const load = jest.fn();
    expect(() => createRuntimeOwner(paths, load, jest.fn(), { NAIR_OBS_BRIDGE_PACKAGE_SHA256: hash })).toThrow('manifest');
    expect(load).not.toHaveBeenCalled();
  });

test.each(['duplicate', 'missing', 'unexpected', 'hash', 'traversal', 'absolute'])(
  'rejects invalid official package inventory: %s', change => {
    const manifest = packageManifest();
    if (change === 'duplicate') manifest.files.push(manifest.files[0]);
    else if (change === 'missing') manifest.files = manifest.files.filter(file => file.path !== 'obs_bridge.node');
    else if (change === 'unexpected') writeFileSync(path.join(directory, 'unexpected.dll'), 'fixture');
    else if (change === 'hash') manifest.files[0].sha256 = 'wrong';
    else manifest.files[0].path = change === 'traversal' ? '../outside.dll' : paths.addon;
    const hash = writePackageManifest(manifest);
    expect(() => validateBridgePackage(paths, hash)).toThrow('manifest');
  });

test.each(['manifest', 'asset'])('rejects changes after verifying the official package: %s', change => {
  const hash = writePackageManifest(packageManifest());
  expect(() => validateBridgePackage(paths, hash)).not.toThrow();
  if (change === 'manifest') writeFileSync(path.join(directory, 'package-manifest.json'), '{}');
  else rmSync(path.join(paths.runtime, 'Qt6Widgets.dll'));
  expect(() => validateBridgePackage(paths, hash)).toThrow('manifest');
});
