import { BridgeError, BridgeSession, BridgeValue } from './bridge-session';
import { resolveVideoContext, VideoContext } from './video-facade';

export interface PerformanceStatistics {
  CPU: number;
  numberDroppedFrames: number;
  percentageDroppedFrames: number;
  streamingBandwidth: number;
  streamingDataOutput: number;
  recordingBandwidth: number;
  recordingDataOutput: number;
  frameRate: number;
  averageTimeToRenderFrame: number;
  memoryUsage: number;
  diskSpaceAvailable: string;
  streamingBandwidthSecond: number;
  streamingDataOutputSecond: number;
}

export interface PerformanceFrameCounters {
  lagged: number;
  rendered: number;
  skipped: number;
  encoded: number;
}

export interface PerformanceSnapshot extends PerformanceFrameCounters {
  statistics: PerformanceStatistics;
}

const counterFields = ['lagged', 'rendered', 'skipped', 'encoded'] as const;

const numericFields = [
  'CPU', 'numberDroppedFrames', 'percentageDroppedFrames', 'streamingBandwidth',
  'streamingDataOutput', 'recordingBandwidth', 'recordingDataOutput', 'frameRate',
  'averageTimeToRenderFrame', 'memoryUsage', 'streamingBandwidthSecond', 'streamingDataOutputSecond',
] as const;

function statistics(session: BridgeSession, value: BridgeValue): PerformanceStatistics {
  if (value === null || typeof value !== 'object' || Array.isArray(value)
    || !numericFields.every(field => typeof value[field] === 'number' && Number.isFinite(value[field]))
    || typeof value.diskSpaceAvailable !== 'string') {
    session.close();
    throw new BridgeError('invalid_reply', 'Backend returned invalid performance statistics');
  }
  return Object.fromEntries(
    [...numericFields, 'diskSpaceAvailable'].map(field => [field, value[field]]),
  ) as unknown as PerformanceStatistics;
}

export function createPerformanceFacade(session: BridgeSession) {
  return {
    OBS_API_getPerformanceStatistics(): PerformanceStatistics {
      return statistics(session, session.request('performance.statistics'));
    },
    OBS_API_getPerformanceSnapshot(context?: VideoContext): PerformanceSnapshot {
      const args = context === undefined ? [] : [resolveVideoContext(session, context)];
      const value = session.request('performance.snapshot', args);
      if (value === null || typeof value !== 'object' || Array.isArray(value)
        || !counterFields.every(field => typeof value[field] === 'number'
          && Number.isFinite(value[field]) && value[field] >= 0)) {
        session.close();
        throw new BridgeError('invalid_reply', 'Backend returned invalid performance counters');
      }
      return {
        statistics: statistics(session, value.statistics),
        ...Object.fromEntries(counterFields.map(field => [field, value[field]])),
      } as PerformanceSnapshot;
    },
  };
}
