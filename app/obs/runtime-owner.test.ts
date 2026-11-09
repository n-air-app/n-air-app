import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';

import { NativeTransportAddon } from './native-transport';
import { BridgeRuntimePaths, createRuntimeOwner, validateBridgePackage, validateBridgeRuntime } from './runtime-owner';

let directory: string;
let paths: BridgeRuntimePaths;

beforeEach(() => {
  directory = mkdtempSync(path.join(process.cwd(), '.nair-runtime-test-'));
  paths = { addon: path.join(directory, 'bridge.node'), backend: path.join(directory, 'backend.exe'),
    runtime: path.join(directory, 'runtime') };
  for (const folder of ['data\\libobs', 'obs-plugins\\64bit', 'resources']) {
    mkdirSync(path.join(paths.runtime, folder), { recursive: true });
  }
  for (const file of [paths.addon, paths.backend, path.join(paths.runtime, 'obs.dll'),
    path.join(paths.runtime, 'obs-ffmpeg-mux.exe'), path.join(paths.runtime, 'resources', 'roboto.png')]) {
    writeFileSync(file, 'fixture');
  }
  const hash = createHash('sha256').update('fixture').digest('hex');
  writeFileSync(path.join(paths.runtime, 'mux-sdk-provenance.json'), '\uFEFF' + JSON.stringify({
    tag: '30.2.4sl41', commit: 'a14a0c90dd99ddc25d3079362bc18f2282560518',
    baselineObsSha256: '06a86cf702e2a9ee9d3df2536dce254ee0732ef9e6d772675ea64aeb4ef772e0',
    builtObsSha256: hash, muxHelperSha256: hash,
  }));
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

test('validates generated runtime provenance and rejects changed binaries', () => {
  expect(() => validateBridgeRuntime(paths)).not.toThrow();
  writeFileSync(path.join(paths.runtime, 'obs.dll'), 'changed');
  expect(() => validateBridgeRuntime(paths)).toThrow('provenance');
});

function upstreamPaths(supplier: 'upstream' | 'official' = 'upstream'): BridgeRuntimePaths {
  const root = path.join(directory, supplier);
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
  for (const name of ['obs.dll', 'obs-ffmpeg-mux.exe']) writeFileSync(path.join(runtime, name), 'fixture');
  const hash = createHash('sha256').update('fixture').digest('hex');
  const vstAssets = ['obs-plugins/64bit/obs-vst.dll', 'data/obs-plugins/obs-vst/locale/en-US.ini',
    'bin/64bit/Qt6Core.dll', 'bin/64bit/Qt6Gui.dll', 'bin/64bit/Qt6Widgets.dll', 'bin/64bit/platforms/qwindows.dll'];
  if (supplier === 'official') {
    for (const file of vstAssets) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), 'fixture');
    }
  }
  writeFileSync(path.join(runtime, `${supplier}-runtime-provenance.json`), '\uFEFF' + JSON.stringify({
    version: '30.2.3',
    ...(supplier === 'official' ? {
      schemaVersion: 1, supplier: 'official', sdkSourceCommit: '144599fbff18e348652ccadfc3ca08794a03d970',
      runtimeArchiveSha256: 'c5bf721258f6d8b2342ed39f04e65cdd3a07a9d1300654471d4be91d87fee65b',
      excludedModules: ['frontend-tools', 'aja-output-ui', 'decklink-output-ui',
        'aja', 'decklink', 'decklink-captions', 'obs-websocket'],
      vstHost: 'qt6-main-thread-v1', vstAssets: vstAssets.map(file => ({ path: file, bytes: 7, sha256: hash })),
      releaseReady: false,
    } : { commit: '144599fbff18e348652ccadfc3ca08794a03d970' }),
    obsSha256: hash, muxHelperSha256: hash,
  }));
  return { ...paths, runtime };
}

test('creates an official runtime owner without an upstream marker and restores PATH on spawn', () => {
  const official = upstreamPaths('official');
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
  const official = upstreamPaths('official');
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
  const official = upstreamPaths('official');
  const { readFileSync } = require('node:fs');
  const manifest = path.join(official.runtime, 'official-runtime-provenance.json');
  const receipt = JSON.parse(readFileSync(manifest, 'utf8').replace(/^\uFEFF/, ''));
  writeFileSync(manifest, JSON.stringify({ ...receipt, [field as string]: value }));
  const load = jest.fn();
  expect(() => createRuntimeOwner(official, load, jest.fn())).toThrow('provenance');
  expect(load).not.toHaveBeenCalled();
});

test.each([
  'data/libobs/default.effect', 'obs-plugins/64bit/obs-text.dll',
  'obs-plugins/64bit/obs-browser-page.exe', 'obs-plugins/64bit/libcef.dll',
  'bin/64bit/obs.dll', 'bin/64bit/obs-ffmpeg-mux.exe', 'bin/64bit/official-runtime-provenance.json',
  'obs-plugins/64bit/obs-vst.dll', 'data/obs-plugins/obs-vst/locale/en-US.ini',
  'bin/64bit/Qt6Core.dll', 'bin/64bit/Qt6Gui.dll', 'bin/64bit/Qt6Widgets.dll', 'bin/64bit/platforms/qwindows.dll',
])('rejects missing official asset %s before loading an addon', file => {
  const official = upstreamPaths('official');
  rmSync(path.join(directory, 'official', file));
  const load = jest.fn();
  expect(() => createRuntimeOwner(official, load, jest.fn())).toThrow('missing');
  expect(load).not.toHaveBeenCalled();
});

test.each(['', '{}', '{invalid'])('rejects malformed official provenance without falling back: %s', receipt => {
  const official = upstreamPaths('official');
  writeFileSync(path.join(official.runtime, 'official-runtime-provenance.json'), receipt);
  const load = jest.fn();
  expect(() => createRuntimeOwner(official, load, jest.fn())).toThrow('provenance');
  expect(load).not.toHaveBeenCalled();
});

test('rejects conflicting official and upstream markers', () => {
  const official = upstreamPaths('official');
  writeFileSync(path.join(official.runtime, 'upstream-runtime-provenance.json'), '{}');
  const load = jest.fn();
  expect(() => createRuntimeOwner(official, load, jest.fn())).toThrow('ambiguous');
  expect(load).not.toHaveBeenCalled();
});

test.each(['obs-plugins/64bit/obs-vst.dll', 'bin/64bit/Qt6Core.dll', 'bin/64bit/platforms/qwindows.dll'])(
  'rejects changed official VST host asset %s', file => {
    const official = upstreamPaths('official');
    writeFileSync(path.join(directory, 'official', file), 'changed');
    expect(() => validateBridgeRuntime(official)).toThrow('provenance');
  });

test.each(['dll', 'pdb'])('rejects excluded official modules: %s', extension => {
  const official = upstreamPaths('official');
  writeFileSync(path.join(directory, 'official', 'obs-plugins', '64bit', `frontend-tools.${extension}`), 'fixture');
  expect(() => validateBridgeRuntime(official)).toThrow('provenance');
});

test('revalidates official runtime before spawning the backend', () => {
  const official = upstreamPaths('official');
  const addon: NativeTransportAddon = { create: jest.fn() };
  const owner = createRuntimeOwner(official, () => addon, jest.fn());
  writeFileSync(path.join(official.runtime, 'obs-ffmpeg-mux.exe'), 'changed');
  expect(() => owner.IPC.host('official')).toThrow('provenance');
  expect(addon.create).not.toHaveBeenCalled();
});

test('validates upstream layout and rejects modified binaries without weakening fork validation', () => {
  const upstream = upstreamPaths();
  expect(() => validateBridgeRuntime(upstream)).not.toThrow();
  writeFileSync(path.join(upstream.runtime, 'obs.dll'), 'changed');
  expect(() => validateBridgeRuntime(upstream)).toThrow('provenance');
  expect(() => validateBridgeRuntime(paths)).not.toThrow();
});

test('rejects upstream missing modules and malformed provenance before loading an addon', () => {
  const upstream = upstreamPaths();
  const manifest = path.join(upstream.runtime, 'upstream-runtime-provenance.json');
  writeFileSync(manifest, '{}');
  const load = jest.fn();
  expect(() => createRuntimeOwner(upstream, load, jest.fn())).toThrow('provenance');
  rmSync(path.join(directory, 'upstream', 'obs-plugins', '64bit', 'obs-browser-page.exe'));
  expect(() => createRuntimeOwner(upstream, load, jest.fn())).toThrow('missing');
  expect(load).not.toHaveBeenCalled();
});

test('rejects missing assets and relative executable paths before loading an addon', () => {
  const load = jest.fn();
  expect(() => createRuntimeOwner({ ...paths, backend: 'relative.exe' }, load, jest.fn())).toThrow('absolute');
  rmSync(path.join(paths.runtime, 'resources', 'roboto.png'));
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
  expect(addon.create).toHaveBeenCalledTimes(1);
});

test('restores PATH even when backend spawn fails', () => {
  const environment = { PATH: 'original-path' };
  const addon: NativeTransportAddon = { create: () => { throw new Error('spawn failed'); } };
  const owner = createRuntimeOwner(paths, () => addon, jest.fn(), environment);
  expect(() => owner.IPC.host('main')).toThrow('spawn failed');
  expect(environment.PATH).toBe('original-path');
  expect(() => owner.facade).toThrow('not connected');
});

test('revalidates runtime before every fresh backend spawn', () => {
  const addon: NativeTransportAddon = { create: jest.fn() };
  const owner = createRuntimeOwner(paths, () => addon, jest.fn());
  writeFileSync(path.join(paths.runtime, 'obs-ffmpeg-mux.exe'), 'changed');
  expect(() => owner.IPC.host('main')).toThrow('provenance');
  expect(addon.create).not.toHaveBeenCalled();
});

test('revalidates every staged asset and rejects manifest or layout changes', () => {
  const { readdirSync, readFileSync } = require('node:fs');
  const packagePaths = { ...paths, addon: path.join(directory, 'obs_bridge.node'), backend: path.join(paths.runtime, 'obs_backend.exe') };
  writeFileSync(packagePaths.addon, 'fixture');
  writeFileSync(packagePaths.backend, 'fixture');
  const files: { path: string; sha256: string }[] = [];
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const target = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(target);
      else files.push({ path: path.relative(directory, target), sha256: createHash('sha256').update(readFileSync(target)).digest('hex') });
    }
  };
  walk(directory);
  const manifest = JSON.stringify({ version: 1, backend: 'bridge', files });
  writeFileSync(path.join(directory, 'package-manifest.json'), manifest);
  const manifestSha256 = createHash('sha256').update(manifest).digest('hex');
  expect(() => validateBridgePackage(packagePaths, manifestSha256)).not.toThrow();
  expect(() => validateBridgePackage(packagePaths)).toThrow('manifest');
  expect(() => validateBridgePackage({ ...packagePaths, backend: paths.backend }, manifestSha256)).toThrow('manifest');
  writeFileSync(path.join(paths.runtime, 'resources', 'roboto.png'), 'changed');
  const load = jest.fn();
  expect(() => createRuntimeOwner(packagePaths, load, jest.fn(), { NAIR_OBS_BRIDGE_PACKAGE_SHA256: manifestSha256 })).toThrow('manifest');
  expect(load).not.toHaveBeenCalled();
});
