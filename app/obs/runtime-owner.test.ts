import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { NativeTransportAddon } from './native-transport';
import { BridgeRuntimePaths, createRuntimeOwner, validateBridgeRuntime } from './runtime-owner';

let directory: string;
let paths: BridgeRuntimePaths;

beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'nair-runtime-'));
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
