import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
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

export function validateBridgeRuntime(paths: BridgeRuntimePaths): void {
  requirePath(paths.addon, false);
  requirePath(paths.backend, false);
  requirePath(paths.runtime, true);
  const upstreamManifest = path.join(paths.runtime, 'upstream-runtime-provenance.json');
  if (existsSync(upstreamManifest)) {
    const root = path.resolve(paths.runtime, '..', '..');
    requirePath(path.join(root, 'data', 'libobs', 'default.effect'), false);
    for (const plugin of ['image-source', 'obs-browser', 'obs-ffmpeg', 'obs-filters',
      'obs-outputs', 'obs-x264', 'obs-text', 'obs-transitions', 'win-capture',
      'win-dshow', 'win-wasapi', 'rtmp-services']) {
      requirePath(path.join(root, 'core', plugin, `${plugin}.dll`), false);
    }
    requirePath(path.join(root, 'core', 'obs-browser', 'obs-browser-page.exe'), false);
    requirePath(path.join(root, 'core', 'obs-browser', 'libcef.dll'), false);
    const dll = path.join(paths.runtime, 'obs.dll');
    const mux = path.join(paths.runtime, 'obs-ffmpeg-mux.exe');
    requirePath(dll, false);
    requirePath(mux, false);
    try {
      const provenance = JSON.parse(readFileSync(upstreamManifest, 'utf8').replace(/^\uFEFF/, ''));
      if (provenance.version !== '33.0.1'
        || provenance.commit !== '65c320b46e1af5c7a555161aea6182cdf7a8c524'
        || provenance.obsSha256 !== digest(dll) || provenance.muxHelperSha256 !== digest(mux)) {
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
  validateBridgeRuntime(paths);
  const addon = loadAddon(paths.addon);
  return new CompatibilityHost(() => {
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
