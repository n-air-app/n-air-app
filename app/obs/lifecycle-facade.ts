import { BridgeError, BridgeSession } from './bridge-session';

export enum EVideoCodes {
  Success = 0,
  Fail = -1,
  NotSupported = -2,
  InvalidParam = -3,
  CurrentlyActive = -4,
  ModuleNotFound = -5,
}

export function createLifecycleFacade(session: BridgeSession, runtimeDirectory?: string) {
  let destroyed = false;
  return {
    EVideoCodes,
    NodeObs: {
      SetWorkingDirectory(directory: string): void {
        if (typeof directory !== 'string' || !directory || directory.includes('\0')) {
          throw new BridgeError('invalid_argument', 'Module directory must be a nonempty string without NUL');
        }
        session.request('backend.setWorkingDirectory', [directory]);
      },
      InitShutdownSequence(): void {
        // Crash reporting is not hosted by this backend; only callback delivery needs stopping.
        session.stopCallbacks();
      },
      OBS_API_initAPI(locale: string, configDirectory: string, version: string, crashServerUrl?: string): number {
        if (![locale, configDirectory, version].every(value => typeof value === 'string' && !value.includes('\0'))
          || (crashServerUrl !== undefined && (typeof crashServerUrl !== 'string' || crashServerUrl.includes('\0')))) {
          throw new BridgeError('invalid_argument', 'Initialization arguments must be strings without NUL');
        }
        if (!runtimeDirectory) throw new BridgeError('invalid_runtime', 'A verified OBS runtime directory is required');
        const result = session.request('backend.init', [locale, configDirectory, runtimeDirectory]);
        if (typeof result !== 'number' || !Number.isInteger(result) || result < -5 || result > 0) {
          session.close();
          throw new BridgeError('invalid_reply', 'Invalid OBS initialization result');
        }
        return result;
      },
      OBS_API_destroyOBS_API(): void {
        if (destroyed) return;
        destroyed = true;
        try {
          session.request('backend.destroy');
        } finally {
          session.close();
        }
      },
    },
  };
}
