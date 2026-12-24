import { BridgeError, BridgeSession, BridgeValue } from './bridge-session';
import { resolveVideoContext, VideoContext } from './video-facade';

export interface OutputSignalInfo {
  type: 'streaming' | 'recording' | 'replay-buffer';
  signal: string;
  code: number;
  error: string;
  service: 'default' | 'vertical';
}

function serviceIndex(service?: string): number {
  // Fixed OSN treats every unknown name (including horizontal) as Main.
  return service === 'vertical' ? 1 : 0;
}

export function createOutputFacade(session: BridgeSession) {
  let unsubscribe: (() => void) | undefined;
  function invalidReply(): never {
    session.close();
    throw new BridgeError('invalid_reply', 'Backend returned an invalid output value');
  }
  function signal(value: BridgeValue): OutputSignalInfo {
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || !['streaming', 'recording', 'replay-buffer'].includes(value.type as string)
      || typeof value.signal !== 'string' || typeof value.code !== 'number'
      || !Number.isInteger(value.code) || typeof value.error !== 'string'
      || (value.service !== 'default' && value.service !== 'vertical')) return invalidReply();
    return value as unknown as OutputSignalInfo;
  }
  function command(operation: string, args: BridgeValue[] = []): void {
    session.request(operation, args);
  }
  function lastFile(type: string): string {
    const value = session.request('output.lastFile', [type]);
    return typeof value === 'string' ? value : invalidReply();
  }
  return {
    OBS_service_connectOutputSignals(callback: (info: OutputSignalInfo) => void): boolean {
      if (typeof callback !== 'function') throw new BridgeError('invalid_argument', 'Expected an output callback');
      // Install before requesting: signals emitted during the request are deferred by BridgeSession.
      const next = session.subscribe('output.signal', value => callback(signal(value)));
      try {
        const value = session.request('output.subscribe');
        if (value !== true) invalidReply();
      } catch (error) {
        next();
        throw error;
      }
      unsubscribe?.();
      unsubscribe = next;
      return true;
    },
    OBS_service_removeCallback(): void {
      command('output.unsubscribe');
      unsubscribe?.();
      unsubscribe = undefined;
    },
    OBS_service_setVideoInfo(video: VideoContext, service: string): void {
      command('output.setVideo', [resolveVideoContext(session, video), serviceIndex(service)]);
    },
    OBS_service_startStreaming(service?: string): void {
      command('output.start', ['streaming', serviceIndex(service)]);
    },
    OBS_service_stopStreaming(forceStop: boolean, service?: string): void {
      command('output.stop', ['streaming', serviceIndex(service), Boolean(forceStop)]);
    },
    OBS_service_resetVideoContext(): void { command('backend.resetVideoContext'); },
    OBS_service_resetAudioContext(): void { command('backend.resetAudioContext'); },
    OBS_service_startRecording(): void { command('output.start', ['recording', 0]); },
    OBS_service_stopRecording(): void { command('output.stop', ['recording', 0, false]); },
    OBS_service_startReplayBuffer(): void { command('output.start', ['replay-buffer', 0]); },
    OBS_service_stopReplayBuffer(forceStop: boolean): void {
      command('output.stop', ['replay-buffer', 0, Boolean(forceStop)]);
    },
    OBS_service_processReplayBufferHotkey(): void { command('output.saveReplay'); },
    OBS_service_getLastReplay(): string { return lastFile('replay-buffer'); },
    OBS_service_getLastRecording(): string { return lastFile('recording'); },
    OBS_service_splitFile(): void { command('output.splitFile'); },
  };
}
