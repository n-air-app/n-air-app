import { BridgeError } from './bridge-session';
import { CompatibilityHost } from './compatibility-host';
import { compatibilityValues } from './compatibility-values';
import { createRuntimeOwner, VerifiedStartupBridge } from './runtime-owner';

export interface ProductBridgeOptions {
  environment: NodeJS.ProcessEnv;
  mainWindow: boolean;
  getStartupBridge: () => VerifiedStartupBridge | { error: string } | null;
  loadAddon: Parameters<typeof createRuntimeOwner>[1];
  callbackError: (error: unknown) => void;
  installOwnerRpc: (facade: () => CompatibilityHost['facade']) => void;
  createChildRpc: () => object;
}

/** No mixed fallback: a selected bridge either owns every API or fails explicitly. */
export function loadProductObs(options: ProductBridgeOptions): object {
  const selection = options.environment.NAIR_OBS_BACKEND;
  if (selection && selection !== 'bridge') throw new BridgeError('invalid_backend', 'Unknown OBS backend selection: only the official bridge is supported');
  if (!options.mainWindow) return options.createChildRpc();
  const startup = options.getStartupBridge();
  if (!startup || 'error' in startup) {
    throw new BridgeError('invalid_runtime', startup?.error ?? 'Bridge startup validation by main is required');
  }
  const owner = createRuntimeOwner(startup, options.loadAddon, options.callbackError, options.environment, startup);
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
