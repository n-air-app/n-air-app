import { BridgeError, BridgeSession, BridgeValue } from './bridge-session';

export type SubstreamCommand = 'start' | 'stop' | 'status' | 'enumEncoderTypes';

/** Native-only extension; the OSN product continues to use its plugin's named pipe. */
export function createSubstreamFacade(session: BridgeSession) {
  return {
    OBS_substream_call(command: SubstreamCommand, argument?: Record<string, unknown>): Record<string, any> {
      if (!['start', 'stop', 'status', 'enumEncoderTypes'].includes(command)) {
        throw new BridgeError('invalid_argument', 'Unknown substream command');
      }
      return session.request(`substream.${command}`, command === 'start' ? [argument as BridgeValue] : []) as Record<string, any>;
    },
  };
}
