import { BridgeError } from './bridge-session';
import { CompatibilityHost } from './compatibility-host';
import { compatibilityValues } from './compatibility-values';
import { BridgeRuntimePaths, createRuntimeOwner } from './runtime-owner';

export interface ProductBridgeOptions {
  environment: NodeJS.ProcessEnv;
  mainWindow: boolean;
  loadAddon: Parameters<typeof createRuntimeOwner>[1];
  callbackError: (error: unknown) => void;
  installOwnerRpc: (facade: () => CompatibilityHost['facade']) => void;
  createChildRpc: () => object;
}

export function bridgeRuntimePaths(environment: NodeJS.ProcessEnv): BridgeRuntimePaths {
  const addon = environment.NAIR_OBS_BRIDGE_ADDON;
  const backend = environment.NAIR_OBS_BRIDGE_BACKEND;
  const runtime = environment.NAIR_OBS_BRIDGE_RUNTIME;
  if (!addon || !backend || !runtime) {
    throw new BridgeError('invalid_runtime', 'Bridge selection requires explicit addon, backend and runtime paths');
  }
  return { addon, backend, runtime };
}

/** No mixed fallback: a selected bridge either owns every API or fails explicitly. */
export function loadProductObs(options: ProductBridgeOptions, loadLegacy: () => object): object {
  const selection = options.environment.NAIR_OBS_BACKEND;
  if (!selection || selection === 'osn') return loadLegacy();
  if (selection !== 'bridge') throw new BridgeError('invalid_backend', 'Unknown OBS backend selection');
  if (!options.mainWindow) return options.createChildRpc();
  const paths = bridgeRuntimePaths(options.environment);
  const owner = createRuntimeOwner(paths, options.loadAddon, options.callbackError, options.environment);
  options.installOwnerRpc(() => owner.facade);
  // Module exports are read during import, before app.ts hosts the backend.
  const facadeNames = ['NodeObs', 'InputFactory', 'FilterFactory', 'SceneFactory', 'TransitionFactory',
    'VideoFactory', 'Video', 'Global', 'FaderFactory', 'VolmeterFactory'];
  const result: Record<string, unknown> = { ...compatibilityValues, IPC: owner.IPC };
  for (const name of facadeNames) {
    result[name] = new Proxy({}, {
      get: (_target, property) => {
        const target = (owner.facade as unknown as Record<string, any>)[name];
        const value = target[property];
        return typeof value === 'function' ? value.bind(target) : value;
      },
      set: (_target, property, value) => {
        (owner.facade as unknown as Record<string, any>)[name][property] = value;
        return true;
      },
    });
  }
  result.Fader = result.FaderFactory;
  result.Volmeter = result.VolmeterFactory;
  result.Video = result.VideoFactory;
  for (const name of ['addItems', 'createSources', 'getSourcesSize'] as const) {
    result[name] = (...args: any[]) => (owner.facade[name] as Function)(...args);
  }
  return result;
}
