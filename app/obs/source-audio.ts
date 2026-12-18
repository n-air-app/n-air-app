import { BridgeError, BridgeSession } from './bridge-session';

export interface SourceAudioCapture {
  read(): Buffer | undefined;
  stop(): void;
}

// The backend queues about half a second. Leave room for resampler output at the boundary.
const maxBase64Length = Math.ceil(32_000 / 3) * 4;

export function openSourceAudioCapture(session: BridgeSession, sourceId: string): SourceAudioCapture {
  const id = Number(sourceId);
  if (!Number.isSafeInteger(id) || id < 1 || String(id) !== sourceId) {
    throw new BridgeError('invalid_handle', 'Expected a numeric OBS source handle');
  }
  const captureId = session.request('sourceAudio.start', [{ id }]);
  if (typeof captureId !== 'number' || !Number.isSafeInteger(captureId) || captureId < 1) {
    throw new BridgeError('invalid_reply', 'Invalid OBS audio capture ID');
  }

  let stopped = false;
  return {
    read() {
      if (stopped) return;
      const value = session.request('sourceAudio.read', [{ captureId }]);
      if (value === '') return;
      if (typeof value === 'string' && value.length <= maxBase64Length && value.length % 4 === 0
        && /^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
        const pcm = Buffer.from(value, 'base64');
        if (pcm.length > 0 && pcm.length % 2 === 0 && pcm.toString('base64') === value) return pcm;
      }
      throw new BridgeError('invalid_reply', 'Invalid OBS audio capture data');
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (!session.isClosed) session.request('sourceAudio.stop', [{ captureId }]);
    },
  };
}
