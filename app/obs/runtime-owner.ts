import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import * as path from 'node:path';

import { BridgeError, BridgeSession } from './bridge-session';
import { CompatibilityHost } from './compatibility-host';
import { NativeBridgeTransport, NativeTransportAddon } from './native-transport';

export interface BridgeRuntimePaths {
  addon: string;
  backend: string;
  runtime: string;
}

function requirePath(value: string, directory: boolean): void {
  if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('\0')) {
    throw new BridgeError('invalid_runtime', 'Bridge paths must be absolute and without NUL');
  }
  try {
    const stat = statSync(value);
    if (directory ? !stat.isDirectory() : !stat.isFile()) throw new Error('Wrong path type');
  } catch {
    throw new BridgeError('invalid_runtime', 'A required bridge runtime path is missing');
  }
}

function digest(filename: string): string {
  return createHash('sha256').update(readFileSync(filename)).digest('hex');
}

export function validateBridgePackage(paths: BridgeRuntimePaths, manifestSha256?: string): void {
  const directory = path.dirname(paths.addon);
  const file = path.join(directory, 'package-manifest.json');
  if (!manifestSha256 && !existsSync(file)) return;
  try {
    if (!manifestSha256 || digest(file) !== manifestSha256) throw new Error('Manifest hash mismatch');
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    if (manifest.version !== 1 || manifest.backend !== 'bridge' || !Array.isArray(manifest.files)
      || (manifest.runtimeDirectory !== undefined && manifest.runtimeDirectory !== 'runtime/bin/64bit')) {
      throw new Error('Invalid manifest');
    }
    const runtime = path.join(directory, manifest.runtimeDirectory || 'runtime');
    if (paths.addon !== path.join(directory, 'obs_bridge.node') || paths.runtime !== runtime
      || paths.backend !== path.join(runtime, 'obs_backend.exe')) throw new Error('Package paths mismatch');
    const actual: string[] = [];
    const walk = (folder: string): void => {
      for (const entry of readdirSync(folder)) {
        const target = path.join(folder, entry);
        const stat = lstatSync(target);
        if (stat.isSymbolicLink()) throw new Error('Symlink forbidden');
        if (stat.isDirectory()) walk(target);
        else if (stat.isFile()) actual.push(path.relative(directory, target));
        else throw new Error('Invalid asset');
      }
    };
    walk(directory);
    const names = new Set<string>();
    for (const asset of manifest.files) {
      if (typeof asset.path !== 'string' || path.isAbsolute(asset.path) || asset.path.includes(':')
        || asset.path.split(/[\\/]/).includes('..')) throw new Error('Unsafe asset');
      const target = path.resolve(directory, asset.path);
      if (!target.startsWith(directory + path.sep) || names.has(path.relative(directory, target))
        || digest(target) !== asset.sha256) throw new Error('Asset hash mismatch');
      names.add(path.relative(directory, target));
    }
    for (const required of ['obs_bridge.node', path.join(manifest.runtimeDirectory || 'runtime', 'obs_backend.exe'),
      path.join(manifest.runtimeDirectory || 'runtime', 'obs.dll')]) {
      if (!names.has(required)) throw new Error('Missing required asset');
    }
    if (actual.length !== names.size + 1 || actual.some(name => name !== 'package-manifest.json' && !names.has(name))) {
      throw new Error('Unexpected asset');
    }
  } catch {
    throw new BridgeError('invalid_runtime', 'Bridge package assets do not match the verified manifest');
  }
}

export function validateBridgeRuntime(paths: BridgeRuntimePaths): void {
  requirePath(paths.addon, false);
  requirePath(paths.backend, false);
  requirePath(paths.runtime, true);
  const upstreamManifest = path.join(paths.runtime, 'upstream-runtime-provenance.json');
  const officialManifest = path.join(paths.runtime, 'official-runtime-provenance.json');
  const official = existsSync(officialManifest);
  if (official && existsSync(upstreamManifest)) {
    throw new BridgeError('invalid_runtime', 'Bridge runtime provenance is ambiguous');
  }
  if (official || existsSync(upstreamManifest)) {
    const root = path.resolve(paths.runtime, '..', '..');
    requirePath(path.join(root, 'data', 'libobs', 'default.effect'), false);
    for (const plugin of ['image-source', 'obs-browser', 'obs-ffmpeg', 'obs-filters',
      'obs-outputs', 'obs-x264', 'obs-text', 'obs-transitions', 'win-capture',
      'win-dshow', 'win-wasapi', 'rtmp-services']) {
      requirePath(path.join(root, 'obs-plugins', '64bit', `${plugin}.dll`), false);
    }
    requirePath(path.join(root, 'obs-plugins', '64bit', 'obs-browser-page.exe'), false);
    requirePath(path.join(root, 'obs-plugins', '64bit', 'libcef.dll'), false);
    const vstAssets = ['obs-plugins/64bit/obs-vst.dll', 'data/obs-plugins/obs-vst/locale/en-US.ini',
      'bin/64bit/Qt6Core.dll', 'bin/64bit/Qt6Gui.dll', 'bin/64bit/Qt6Widgets.dll', 'bin/64bit/platforms/qwindows.dll'];
    if (official) {
      for (const file of vstAssets) requirePath(path.join(root, file), false);
    }
    const dll = path.join(paths.runtime, 'obs.dll');
    const mux = path.join(paths.runtime, 'obs-ffmpeg-mux.exe');
    requirePath(dll, false);
    requirePath(mux, false);
    try {
      const provenance = JSON.parse(readFileSync(official ? officialManifest : upstreamManifest, 'utf8').replace(/^\uFEFF/, ''));
      if (provenance.version !== '30.2.3'
        || provenance.obsSha256 !== digest(dll) || provenance.muxHelperSha256 !== digest(mux)) {
        throw new Error('Runtime provenance mismatch');
      }
      if (official) {
        const excludedModules = ['frontend-tools', 'aja-output-ui', 'decklink-output-ui',
          'aja', 'decklink', 'decklink-captions', 'obs-websocket'];
        if (provenance.schemaVersion !== 1 || provenance.supplier !== 'official'
          || provenance.sdkSourceCommit !== '144599fbff18e348652ccadfc3ca08794a03d970'
          || provenance.runtimeArchiveSha256 !== 'c5bf721258f6d8b2342ed39f04e65cdd3a07a9d1300654471d4be91d87fee65b'
          || provenance.releaseReady !== false
          || provenance.vstHost !== 'qt6-main-thread-v1'
          || !Array.isArray(provenance.vstAssets) || provenance.vstAssets.length !== vstAssets.length
          || vstAssets.some(file => {
            const assets = provenance.vstAssets.filter((asset: { path: string }) => asset.path === file);
            const target = path.join(root, file);
            return assets.length !== 1 || assets[0].sha256 !== digest(target) || assets[0].bytes !== statSync(target).size;
          })
          || JSON.stringify(provenance.excludedModules) !== JSON.stringify(excludedModules)
          || excludedModules.some(name => ['dll', 'pdb'].some(extension =>
            existsSync(path.join(root, 'obs-plugins', '64bit', `${name}.${extension}`))))) {
          throw new Error('Official runtime provenance mismatch');
        }
      } else if (provenance.commit !== '144599fbff18e348652ccadfc3ca08794a03d970') {
        throw new Error('Runtime provenance mismatch');
      }
    } catch {
      throw new BridgeError('invalid_runtime', 'Bridge runtime provenance is missing or does not match its binaries');
    }
    return;
  }
  requirePath(path.join(paths.runtime, 'data', 'libobs'), true);
  requirePath(path.join(paths.runtime, 'obs-plugins', '64bit'), true);
  requirePath(path.join(paths.runtime, 'resources', 'roboto.png'), false);
  const dll = path.join(paths.runtime, 'obs.dll');
  const mux = path.join(paths.runtime, 'obs-ffmpeg-mux.exe');
  requirePath(dll, false);
  requirePath(mux, false);
  try {
    const provenance = JSON.parse(readFileSync(path.join(paths.runtime, 'mux-sdk-provenance.json'), 'utf8').replace(/^\uFEFF/, ''));
    if (provenance.tag !== '30.2.4sl41' || provenance.commit !== 'a14a0c90dd99ddc25d3079362bc18f2282560518'
      || provenance.baselineObsSha256 !== '06a86cf702e2a9ee9d3df2536dce254ee0732ef9e6d772675ea64aeb4ef772e0'
      || provenance.builtObsSha256 === provenance.baselineObsSha256
      || provenance.builtObsSha256 !== digest(dll) || provenance.muxHelperSha256 !== digest(mux)) {
      throw new Error('Runtime provenance mismatch');
    }
  } catch {
    throw new BridgeError('invalid_runtime', 'Bridge runtime provenance is missing or does not match its binaries');
  }
}

/** Selects the child process DLL search path only during synchronous spawn. */
export function createRuntimeOwner(
  paths: BridgeRuntimePaths,
  loadAddon: (filename: string) => NativeTransportAddon,
  callbackError: (error: unknown) => void,
  environment: NodeJS.ProcessEnv = process.env,
): CompatibilityHost {
  validateBridgePackage(paths, environment.NAIR_OBS_BRIDGE_PACKAGE_SHA256);
  validateBridgeRuntime(paths);
  const addon = loadAddon(paths.addon);
  return new CompatibilityHost(() => {
    validateBridgePackage(paths, environment.NAIR_OBS_BRIDGE_PACKAGE_SHA256);
    validateBridgeRuntime(paths);
    const previous = environment.PATH;
    environment.PATH = `${paths.runtime};${previous ?? ''}`;
    try {
      return new BridgeSession(randomUUID(), new NativeBridgeTransport(addon, paths.backend, [], 10000), callbackError);
    } finally {
      if (previous === undefined) delete environment.PATH;
      else environment.PATH = previous;
    }
  }, paths.runtime);
}
