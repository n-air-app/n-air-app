import { BridgeError, BridgeSession } from './bridge-session';

export type LoudnessCommand = 'create' | 'get' | 'destroy' | 'destroyAll';

export function createLoudnessFacade(session: BridgeSession) {
  let supported: boolean | undefined;
  return {
    OBS_loudness_supported(): boolean {
      if (supported === undefined) {
        try {
          supported = session.request('loudness.supported') === true;
        } catch (error) {
          if (!(error instanceof BridgeError) || error.code !== 'unsupported_operation') throw error;
          supported = false;
        }
      }
      return supported;
    },
    OBS_loudness_call(command: LoudnessCommand, argument: number = 0): Record<string, any> | null {
      switch (command) {
        case 'destroyAll':
          return session.request('loudness.destroyAll') as null;
        case 'create':
        case 'get':
        case 'destroy':
          return session.request(`loudness.${command}`, [argument]) as Record<string, any> | null;
        default:
          throw new BridgeError('invalid_argument', 'Unknown loudness command');
      }
    },
  };
}
