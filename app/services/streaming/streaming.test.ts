import * as remote from '@electron/remote';
import FakeTimers from '@sinonjs/fake-timers';
import { EncoderFamily, OptimizedSettings } from 'services/settings/optimizer';
import { RequestError } from 'util/RequestError';
import { createSetupFunction } from 'util/test-setup';

import { NicoliveProgramStateService } from '../nicolive-program/state';

import { ERecordingState, EStreamingState } from './streaming-api';

function noop(..._args: any[]) {}

jest.mock('services/core/stateful-service');
jest.mock('services/core/injector');

// jest.resetModules() を beforeEach で呼ぶため、jest.mock のファクトリはその都度
// 再実行される。ファクトリの中で jest.fn() を作ると呼び出しごとに別インスタンスになり
// テストの static import が指すものと食い違って呼び出しを検出できなくなる
// (cf. obs-ipc-health.test.ts の同種の対策)。そのためモック関数はファクトリの外で保持する。
const sentryAddBreadcrumbMock = jest.fn();
const sentrySetTagMock = jest.fn();
const sentryReportErrorMock = jest.fn();
const sentryReportMessageMock = jest.fn();

jest.mock('@sentry/vue', () => ({
  addBreadcrumb: sentryAddBreadcrumbMock,
  setTag: sentrySetTagMock,
}));
jest.mock('util/sentry-report', () => ({
  SentryReport: {
    error: sentryReportErrorMock,
    message: sentryReportMessageMock,
  },
}));
jest.mock('../../../obs-api', () => ({
  NodeObs: {
    OBS_service_startStreaming: noop,
    OBS_service_stopStreaming: noop,
    OBS_service_connectOutputSignals: noop,
  },
}));
jest.mock('services/settings', () => ({}));
jest.mock('services/windows', () => ({}));
jest.mock('services/usage-statistics', () => ({}));
jest.mock('services/i18n', () => ({
  $t: (x: any) => x,
}));
jest.mock('@electron/remote', () => ({
  BrowserWindow: Object.assign(jest.fn(), {
    getAllWindows: jest.fn().mockReturnValue([
      { webContents: { getURL: () => 'app:///index.html?windowId=main' } },
    ]),
  }),
  getCurrentWindow: jest.fn(),
  powerSaveBlocker: {
    start: jest.fn(),
    stop: jest.fn(),
  },
  dialog: {
    showMessageBox: jest.fn().mockImplementation(async () => ({ response: 0 })),
  },
}));
jest.mock('services/customization', () => ({}));
jest.mock('services/user', () => ({}));
jest.mock('util/menus/Menu', () => ({}));
jest.mock('services/nicolive-program/nicolive-program', () => ({}));
jest.mock('services/nicolive-program/nicolive-comment-synthesizer', () => ({}));
jest.mock('services/custom-cast-usage', () => ({}));
jest.mock('services/nvoice-character-usage', () => ({}));
const showWindow = jest.fn();

const createInjectee = ({
  recordEvent = noop,
  generateStreamingTrackID = noop,
  getStreamEncoderSettings = () => {
    return {
      streamingURL: 'rtmp://service.domain/path',
      encoder: '',
      preset: '',
      profile: '',
      bitrate: '',
      baseResolution: '',
      outputResolution: '',
      fps: '',
      audio: {
        bitrate: '',
        sampleRate: 48000,
        rateControl: null,
      } as any,
    };
  },
  WarnBeforeStartingStream = false,
  WarnBeforeStoppingStream = false,
  RecordWhenStreaming = false,
  KeepRecordingWhenStreamStops = true,
  isNiconicoLoggedIn = false,
  updateStreamSettings = noop,
  optimizeForNiconico = false,
  panelProgramID = '',
  panelProgramStatus = 'end' as 'reserved' | 'test' | 'onAir' | 'end',
  isRecordingDiskSpaceLow = (() => false) as () => boolean,
} = {}) => ({
  SettingsService: {
    state: {
      General: {
        WarnBeforeStartingStream,
        WarnBeforeStoppingStream,
        RecordWhenStreaming,
        KeepRecordingWhenStreamStops,
      },
    },
    getStreamEncoderSettings,
    showSettings: noop,
    isRecordingDiskSpaceLow,
  },
  UserService: {
    isNiconicoLoggedIn() {
      return isNiconicoLoggedIn;
    },
    updateStreamSettings,
    isLoggedIn() {
      return isNiconicoLoggedIn;
    },
  },
  UsageStatisticsService: {
    recordEvent,
    generateStreamingTrackID,
    uuidService: { uuid: 'test-uuid' },
  },
  CustomizationService: {
    state: {
      autoCompactMode: false,
    },
    optimizeForNiconico,
  },
  WindowsService: {
    showWindow,
  },
  NicoliveCommentSynthesizerService: {},
  NicoliveProgramService: {
    state: {
      programID: panelProgramID,
      status: panelProgramStatus,
    },
    fetchProgram: noop,
  },
  VideoSettingsService: {
    contexts: { horizontal: '' },
  },
  CustomcastUsageService: {
    state: {
      isCustomcastUsed: false,
      programID: '',
    },
    startStreaming: noop,
    stopStreaming: noop,
  },
  RtvcStateService: {
    startStreaming: noop,
    stopStreaming: noop,
  },
  NicoliveProgramStateService: {
    state: NicoliveProgramStateService.defaultState,
  },
  SubStreamService: {
    state: noop,
    syncStart: noop,
    syncStop: noop,
  },
  TranscriptionService: {
    state: noop,
    startStreaming: noop,
    stopStreaming: noop,
  },
  SoundDetectorService: {
    getActionLog: () => ({
      enabled: false,
      sourceId: 'mic',
      soundThresholdDb: -19,
      resumeSilenceMs: 500,
      speechActionOnSoundDetected: 'graceful',
    }),
  },
  NVoiceCharacterUsageService: {
    startStreaming: noop,
    getActionLog: () => ({ used: false, standing1: false, standing2: false }),
  },
});

const setup = createSetupFunction({
  injectee: createInjectee(),
});

// StreamingServiceは配信開始無反応検知のウォッチドッグでsetTimeout/clearTimeoutを使う。
// Date/microtaskまで差し替えると既存の `await Promise.resolve()` 待ちに影響しうるため、
// setTimeout/clearTimeoutだけをフェイクにする。
let clock: FakeTimers.Clock;

beforeEach(() => {
  /**
   * jest.spyOnをリセット
   * @see https://jestjs.io/docs/ja/jest-object#jestrestoreallmocks
   **/
  jest.restoreAllMocks();

  jest.resetModules();

  // sentryAddBreadcrumbMock等はjest.mockのファクトリの外(モジュールトップレベル)で
  // 保持しているため、jest.resetModules()やjest.restoreAllMocksでは呼び出し履歴が
  // クリアされない。テスト間で呼び出し実績が漏れないよう明示的にクリアする。
  sentryAddBreadcrumbMock.mockClear();
  sentrySetTagMock.mockClear();
  sentryReportErrorMock.mockClear();
  sentryReportMessageMock.mockClear();

  localStorage.clear();
  clock = FakeTimers.install({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  clock.uninstall();
});

test('get instance', () => {
  setup();
  const { StreamingService } = require('./streaming');
  expect(StreamingService.instance()).toBeInstanceOf(StreamingService);
});

describe('toggleStreaming(外部API用)', () => {
  test('配信していなければ、配信開始ボタンと同じ toggleStreamingAsync で開始する', () => {
    setup({
      injectee: createInjectee(),
      state: { StreamingService: { streamingStatus: EStreamingState.Offline } },
    });

    const { StreamingService } = require('./streaming');
    const instance = StreamingService.instance();
    instance.toggleStreamingAsync = jest.fn(() => Promise.resolve());
    instance.toggleObsStreaming = jest.fn();

    instance.toggleStreaming();

    expect(instance.toggleStreamingAsync).toHaveBeenCalledTimes(1);
    expect(instance.toggleObsStreaming).not.toHaveBeenCalled();
  });

  test('startStreaming(非推奨)も同じ経路で開始する', () => {
    setup({
      injectee: createInjectee(),
      state: { StreamingService: { streamingStatus: EStreamingState.Offline } },
    });

    const { StreamingService } = require('./streaming');
    const instance = StreamingService.instance();
    instance.toggleStreamingAsync = jest.fn(() => Promise.resolve());
    instance.toggleObsStreaming = jest.fn();

    instance.startStreaming();

    expect(instance.toggleStreamingAsync).toHaveBeenCalledTimes(1);
    expect(instance.toggleObsStreaming).not.toHaveBeenCalled();
  });

  test('stopStreaming(非推奨)は配信していなければ何もしない(開始しない)', () => {
    setup({
      injectee: createInjectee(),
      state: { StreamingService: { streamingStatus: EStreamingState.Offline } },
    });

    const { StreamingService } = require('./streaming');
    const instance = StreamingService.instance();
    instance.toggleStreamingAsync = jest.fn(() => Promise.resolve());
    instance.toggleObsStreaming = jest.fn();

    instance.stopStreaming();

    expect(instance.toggleStreamingAsync).not.toHaveBeenCalled();
    expect(instance.toggleObsStreaming).not.toHaveBeenCalled();
  });

  test('stopStreaming(非推奨)は配信中なら止める', () => {
    setup({
      injectee: createInjectee(),
      state: { StreamingService: { streamingStatus: EStreamingState.Live } },
    });

    const { StreamingService } = require('./streaming');
    const instance = StreamingService.instance();
    instance.toggleObsStreaming = jest.fn();

    instance.stopStreaming();

    expect(instance.toggleObsStreaming).toHaveBeenCalledTimes(1);
  });

  test.each([EStreamingState.Starting, EStreamingState.Live, EStreamingState.Reconnecting, EStreamingState.Ending])(
    '%s なら OBS の配信を直接止める',
    (streamingStatus) => {
      setup({
        injectee: createInjectee(),
        state: { StreamingService: { streamingStatus } },
      });

      const { StreamingService } = require('./streaming');
      const instance = StreamingService.instance();
      instance.toggleStreamingAsync = jest.fn(() => Promise.resolve());
      instance.toggleObsStreaming = jest.fn();

      instance.toggleStreaming();

      expect(instance.toggleObsStreaming).toHaveBeenCalledTimes(1);
      expect(instance.toggleStreamingAsync).not.toHaveBeenCalled();
    },
  );
});

test('toggleObsStreamingでstreamingStatusがofflineの場合', () => {
  const OBS_service_startStreaming = jest.fn();
  const OBS_service_stopStreaming = jest.fn();
  const OBS_service_setVideoInfo = jest.fn();

  jest.mock('../../../obs-api', () => ({
    NodeObs: {
      OBS_service_startStreaming,
      OBS_service_stopStreaming,
      OBS_service_connectOutputSignals: noop,
      OBS_service_setVideoInfo,
    },
  }));

  setup({
    injectee: createInjectee(),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
        recordingStatus: ERecordingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();

  instance.toggleRecording = jest.fn();
  instance.toggleObsStreaming();
  instance.handleOBSOutputSignal({ type: 'streaming', signal: 'start' });

  expect(instance.toggleRecording).not.toHaveBeenCalled();
  expect(OBS_service_startStreaming).toHaveBeenCalledTimes(1);
  expect(OBS_service_stopStreaming).not.toHaveBeenCalled();
});

test('toggleObsStreamingで配信開始処理が同期例外になった場合はエラーを表示してスリープ抑止を解除する', async () => {
  const startError = new Error('failed to configure video output');
  const OBS_service_startStreaming = jest.fn();
  const OBS_service_setVideoInfo = jest.fn(() => { throw startError; });

  jest.mock('../../../obs-api', () => ({
    NodeObs: {
      OBS_service_startStreaming,
      OBS_service_stopStreaming: jest.fn(),
      OBS_service_connectOutputSignals: noop,
      OBS_service_setVideoInfo,
    },
  }));

  setup({
    injectee: createInjectee(),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
        recordingStatus: ERecordingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const currentRemote = require('@electron/remote') as typeof remote;
  const instance = StreamingService.instance();
  const showMessageBox = jest.spyOn(currentRemote.dialog, 'showMessageBox');
  jest.spyOn(currentRemote.powerSaveBlocker, 'start').mockReturnValue(123);

  instance.toggleObsStreaming();
  await Promise.resolve();

  expect(OBS_service_startStreaming).not.toHaveBeenCalled();
  expect(currentRemote.powerSaveBlocker.stop).toHaveBeenCalledWith(123);
  expect(showMessageBox).toHaveBeenCalledWith(
    currentRemote.getCurrentWindow(),
    expect.objectContaining({
      title: 'streaming.streamingError',
      message: 'streaming.startFailedError',
      type: 'error',
    }),
  );
});

describe('配信開始無反応検知ウォッチドッグ', () => {
  // OBS_service_startStreaming() を呼んだ後、シグナルが一度も来ない異常系を再現するための
  // セットアップ。既存の「toggleObsStreamingでstreamingStatusがofflineの場合」と同じOBSモック形。
  function setupForWatchdog(injecteeOverrides: Parameters<typeof createInjectee>[0] = {}) {
    const OBS_service_startStreaming = jest.fn();
    const OBS_service_stopStreaming = jest.fn();
    const OBS_service_setVideoInfo = jest.fn();

    jest.mock('../../../obs-api', () => ({
      NodeObs: {
        OBS_service_startStreaming,
        OBS_service_stopStreaming,
        OBS_service_connectOutputSignals: noop,
        OBS_service_setVideoInfo,
      },
    }));

    setup({
      injectee: createInjectee(injecteeOverrides),
      state: {
        StreamingService: {
          streamingStatus: EStreamingState.Offline,
          recordingStatus: ERecordingState.Offline,
        },
      },
    });

    const { StreamingService } = require('./streaming');
    const currentRemote = require('@electron/remote') as typeof remote;
    // streaming.ts が require したのと同じモジュールインスタンスを得るため、
    // jest.resetModules() 後にここで改めて require する
    // (util/stream-start-diagnostics参照)。
    const { getStreamStartFailure } = require('util/stream-start-diagnostics');
    const instance = StreamingService.instance();
    jest.spyOn(currentRemote.powerSaveBlocker, 'start').mockReturnValue(999);

    return {
      instance,
      currentRemote,
      OBS_service_startStreaming,
      OBS_service_stopStreaming,
      getStreamStartFailure,
    };
  }

  test('シグナルが一度も来ないまま15秒経過すると、ダイアログ表示・Sentry報告・スリープ抑止解除・失敗記録が行われる', async () => {
    const { instance, currentRemote, getStreamStartFailure } = setupForWatchdog();
    const showMessageBox = jest.spyOn(currentRemote.dialog, 'showMessageBox');

    instance.toggleObsStreaming();
    expect(getStreamStartFailure()).toBeNull(); // まだ武装中で発火していない

    await clock.tickAsync(15_000);

    expect(showMessageBox).toHaveBeenCalledWith(
      currentRemote.getCurrentWindow(),
      expect.objectContaining({
        title: 'streaming.startNoResponseError.title',
        message: 'streaming.startNoResponseError.message',
        type: 'error',
      }),
    );
    expect(currentRemote.powerSaveBlocker.stop).toHaveBeenCalledWith(999);
    expect(sentryReportMessageMock).toHaveBeenCalledWith(
      'StreamingService',
      'handleStartWatchdogTimeout',
      expect.any(String),
      expect.objectContaining({
        tags: expect.objectContaining({ diagnostic: 'stream-start-no-signal', attempts: '1' }),
      }),
    );

    const failure = getStreamStartFailure();
    expect(failure).not.toBeNull();
    expect(failure!.attempts).toBe(1);
  });

  test('ウォッチドッグタイムアウト後は多重呼び出しガードが解除され再試行できる', async () => {
    const updateStreamSettings = jest.fn(() => ({ key: 'stream-key' }));
    const { instance, OBS_service_startStreaming } = setupForWatchdog({
      isNiconicoLoggedIn: true,
      updateStreamSettings,
    });
    instance.client.fetchOnairUserProgram = jest.fn(() => Promise.resolve({
      programId: 'lv12345',
      nextProgramId: '',
    }));
    instance.client.fetchOnairChannels = jest.fn(() => Promise.resolve({ ok: true, value: [] }));

    await instance.toggleStreamingAsync();
    expect(OBS_service_startStreaming).toHaveBeenCalledTimes(1);

    await clock.tickAsync(15_000); // ウォッチドッグが発火し無反応失敗として記録される

    await instance.toggleStreamingAsync();

    // ウォッチドッグ発火時にフラグが解除されていなければ、ここで多重呼び出しガードに
    // 引っかかって updateStreamSettings/OBS_service_startStreaming が呼ばれない
    expect(updateStreamSettings).toHaveBeenCalledTimes(2);
    expect(OBS_service_startStreaming).toHaveBeenCalledTimes(2);
  });

  test('タイムアウト前にstartingシグナルが来ればウォッチドッグは発火しない', async () => {
    const { instance, currentRemote, getStreamStartFailure } = setupForWatchdog();
    const showMessageBox = jest.spyOn(currentRemote.dialog, 'showMessageBox');

    instance.toggleObsStreaming();
    instance.handleOBSOutputSignal({ type: 'streaming', signal: 'starting' });

    await clock.tickAsync(15_000);

    expect(showMessageBox).not.toHaveBeenCalled();
    expect(sentryReportMessageMock).not.toHaveBeenCalled();
    expect(getStreamStartFailure()).toBeNull();
  });

  test('配信開始が同期例外で失敗した場合はウォッチドッグは武装されず二重にダイアログが出ない', async () => {
    const startError = new Error('failed to configure video output');
    const OBS_service_startStreaming = jest.fn();
    const OBS_service_setVideoInfo = jest.fn(() => { throw startError; });

    jest.mock('../../../obs-api', () => ({
      NodeObs: {
        OBS_service_startStreaming,
        OBS_service_stopStreaming: jest.fn(),
        OBS_service_connectOutputSignals: noop,
        OBS_service_setVideoInfo,
      },
    }));

    setup({
      injectee: createInjectee(),
      state: {
        StreamingService: {
          streamingStatus: EStreamingState.Offline,
          recordingStatus: ERecordingState.Offline,
        },
      },
    });

    const { StreamingService } = require('./streaming');
    const currentRemote = require('@electron/remote') as typeof remote;
    const { getStreamStartFailure } = require('util/stream-start-diagnostics');
    const instance = StreamingService.instance();
    const showMessageBox = jest.spyOn(currentRemote.dialog, 'showMessageBox');
    jest.spyOn(currentRemote.powerSaveBlocker, 'start').mockReturnValue(123);

    instance.toggleObsStreaming();
    await Promise.resolve();
    jest.clearAllMocks(); // 同期例外時に出る既存のダイアログ呼び出しはここでは見ない

    await clock.tickAsync(15_000);

    expect(showMessageBox).not.toHaveBeenCalled();
    expect(sentryReportMessageMock).not.toHaveBeenCalled();
    expect(getStreamStartFailure()).toBeNull();
  });

  test('ウォッチドッグ発火後に配信が成功すると設定差分付きの回収イベントが送られ失敗記録が消える', async () => {
    const streamSettings = {
      streamingURL: 'rtmp://service.domain/path',
      outputMode: 'Simple' as const,
      encoder: 'obs_x264',
      preset: 'veryfast',
      profile: '',
      bitrate: '2000',
      baseResolution: '1920x1080',
      outputResolution: '1280x720',
      fps: '30',
      audio: { bitrate: '128', sampleRate: 48000 as const, rateControl: null },
    };
    const getStreamEncoderSettings = jest.fn(() => streamSettings);

    const { instance, getStreamStartFailure } = setupForWatchdog({ getStreamEncoderSettings });

    instance.toggleObsStreaming();
    await clock.tickAsync(15_000);
    expect(getStreamStartFailure()).not.toBeNull();

    // 失敗後、ユーザーがエンコーダーを変更してから再度配信を試みて成功したケースを再現する
    streamSettings.encoder = 'jim_nvenc';
    jest.clearAllMocks();

    instance.handleOBSOutputSignal({ type: 'streaming', signal: 'start' });

    expect(sentryReportMessageMock).toHaveBeenCalledWith(
      'StreamingService',
      'handleOBSOutputSignal',
      expect.any(String),
      expect.objectContaining({
        tags: expect.objectContaining({
          diagnostic: 'stream-start-recovered',
          changedKeys: 'encoder.type',
          attempts: '1',
        }),
      }),
    );
    expect(getStreamStartFailure()).toBeNull();
  });

  test('設定を変えずに再試行して成功した場合はchangedKeysがnoneになる', async () => {
    const streamSettings = {
      streamingURL: 'rtmp://service.domain/path',
      outputMode: 'Simple' as const,
      encoder: 'obs_x264',
      preset: 'veryfast',
      profile: '',
      bitrate: '2000',
      baseResolution: '1920x1080',
      outputResolution: '1280x720',
      fps: '30',
      audio: { bitrate: '128', sampleRate: 48000 as const, rateControl: null },
    };
    const getStreamEncoderSettings = jest.fn(() => streamSettings);

    const { instance, getStreamStartFailure } = setupForWatchdog({ getStreamEncoderSettings });

    instance.toggleObsStreaming();
    await clock.tickAsync(15_000);
    jest.clearAllMocks();

    instance.handleOBSOutputSignal({ type: 'streaming', signal: 'start' });

    expect(sentryReportMessageMock).toHaveBeenCalledWith(
      'StreamingService',
      'handleOBSOutputSignal',
      expect.any(String),
      expect.objectContaining({
        tags: expect.objectContaining({ diagnostic: 'stream-start-recovered', changedKeys: 'none' }),
      }),
    );
  });

  test('設定スナップショット取得が例外を投げてもウォッチドッグは完走してダイアログを出す', async () => {
    const getStreamEncoderSettings = jest.fn(() => {
      throw new Error('OBS IPC is lost');
    });

    const { instance, currentRemote, getStreamStartFailure } = setupForWatchdog({
      getStreamEncoderSettings,
    });
    const showMessageBox = jest.spyOn(currentRemote.dialog, 'showMessageBox');

    instance.toggleObsStreaming();
    await clock.tickAsync(15_000);

    expect(showMessageBox).toHaveBeenCalledWith(
      currentRemote.getCurrentWindow(),
      expect.objectContaining({ title: 'streaming.startNoResponseError.title' }),
    );
    const failure = getStreamStartFailure();
    expect(failure).not.toBeNull();
    expect(failure!.settings).toBeNull();
  });
});

test('toggleObsStreamingでstreamingStatusがoffline、配信開始時に確認して、配信開始をやめる場合', () => {
  const OBS_service_startStreaming = jest.fn();
  const OBS_service_stopStreaming = jest.fn();
  const OBS_service_setVideoInfo = jest.fn();

  jest.mock('../../../obs-api', () => ({
    NodeObs: {
      OBS_service_startStreaming,
      OBS_service_stopStreaming,
      OBS_service_connectOutputSignals: noop,
      OBS_service_setVideoInfo,
    },
  }));

  setup({
    injectee: createInjectee({
      WarnBeforeStartingStream: true,
    }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
        recordingStatus: ERecordingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();

  instance.toggleRecording = jest.fn();
  jest.spyOn(window, 'confirm').mockReturnValue(false);
  instance.toggleObsStreaming();

  expect(window.confirm).toHaveBeenCalledTimes(1);
  expect(instance.toggleRecording).not.toHaveBeenCalled();
  expect(OBS_service_startStreaming).not.toHaveBeenCalled();
  expect(OBS_service_stopStreaming).not.toHaveBeenCalled();
});

test('toggleObsStreamingでstreamingStatusがoffline、配信開始時に確認して、配信を始める場合', () => {
  const OBS_service_startStreaming = jest.fn();
  const OBS_service_stopStreaming = jest.fn();
  const OBS_service_setVideoInfo = jest.fn();

  jest.mock('../../../obs-api', () => ({
    NodeObs: {
      OBS_service_startStreaming,
      OBS_service_stopStreaming,
      OBS_service_connectOutputSignals: noop,
      OBS_service_setVideoInfo,
    },
  }));

  setup({
    injectee: createInjectee({
      WarnBeforeStartingStream: true,
    }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
        recordingStatus: ERecordingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();

  instance.toggleRecording = jest.fn();
  jest.spyOn(window, 'confirm').mockReturnValue(true);
  instance.toggleObsStreaming();
  instance.handleOBSOutputSignal({ type: 'streaming', signal: 'start' });

  expect(window.confirm).toHaveBeenCalledTimes(1);
  expect(instance.toggleRecording).not.toHaveBeenCalled();
  expect(OBS_service_startStreaming).toHaveBeenCalledTimes(1);
  expect(OBS_service_stopStreaming).not.toHaveBeenCalled();
});

test('toggleObsStreamingでstreamingStatusがoffline、配信開始と同時に録画開始する場合', () => {
  const OBS_service_startStreaming = jest.fn();
  const OBS_service_stopStreaming = jest.fn();
  const OBS_service_connectOutputSignals = jest.fn();
  const OBS_service_setVideoInfo = jest.fn();

  jest.mock('../../../obs-api', () => ({
    NodeObs: {
      OBS_service_startStreaming,
      OBS_service_stopStreaming,
      OBS_service_connectOutputSignals,
      OBS_service_setVideoInfo,
    },
  }));

  setup({
    injectee: createInjectee({
      RecordWhenStreaming: true,
    }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
        recordingStatus: ERecordingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();

  expect(OBS_service_connectOutputSignals).toHaveBeenCalledTimes(1);
  const handler = OBS_service_connectOutputSignals.mock.calls[0][0];

  instance.toggleRecording = jest.fn();
  instance.toggleObsStreaming();
  expect(typeof handler).toBe('function');
  handler({ type: 'streaming', signal: 'start' });

  expect(instance.toggleRecording).toHaveBeenCalledTimes(1);
  expect(OBS_service_startStreaming).toHaveBeenCalledTimes(1);
  expect(OBS_service_stopStreaming).not.toHaveBeenCalled();
});

[EStreamingState.Starting, EStreamingState.Live, EStreamingState.Reconnecting].forEach(
  (streamingStatus) => {
    test(`toggleObsStreamingでstreamingStatusが${streamingStatus}の場合`, () => {
      const OBS_service_startStreaming = jest.fn();
      const OBS_service_stopStreaming = jest.fn();

      jest.mock('../../../obs-api', () => ({
        NodeObs: {
          OBS_service_startStreaming,
          OBS_service_stopStreaming,
          OBS_service_connectOutputSignals: noop,
        },
      }));

      setup({
        injectee: createInjectee({}),
        state: {
          StreamingService: {
            streamingStatus,
            recordingStatus: ERecordingState.Offline,
          },
        },
      });

      const { StreamingService } = require('./streaming');
      const instance = StreamingService.instance();

      instance.toggleRecording = jest.fn();
      instance.toggleObsStreaming();

      expect(instance.toggleRecording).not.toHaveBeenCalled();
      expect(OBS_service_startStreaming).not.toHaveBeenCalled();
      expect(OBS_service_stopStreaming).toHaveBeenCalledTimes(1);
      expect(OBS_service_stopStreaming).toHaveBeenCalledWith(false);
    });

    test(`toggleObsStreamingでstreamingStatusが${streamingStatus}、配信終了前に確認して、配信終了をやめる場合`, () => {
      const OBS_service_startStreaming = jest.fn();
      const OBS_service_stopStreaming = jest.fn();

      jest.mock('../../../obs-api', () => ({
        NodeObs: {
          OBS_service_startStreaming,
          OBS_service_stopStreaming,
          OBS_service_connectOutputSignals: noop,
        },
      }));

      setup({
        injectee: createInjectee({
          WarnBeforeStoppingStream: true,
        }),
        state: {
          StreamingService: {
            streamingStatus,
            recordingStatus: ERecordingState.Offline,
          },
        },
      });

      const { StreamingService } = require('./streaming');
      const instance = StreamingService.instance();

      instance.toggleRecording = jest.fn();
      jest.spyOn(window, 'confirm').mockReturnValue(false);
      instance.toggleObsStreaming();

      expect(window.confirm).toHaveBeenCalledTimes(1);
      expect(instance.toggleRecording).not.toHaveBeenCalled();
      expect(OBS_service_startStreaming).not.toHaveBeenCalled();
      expect(OBS_service_stopStreaming).not.toHaveBeenCalled();
    });

    test(`toggleObsStreamingでstreamingStatusが${streamingStatus}、配信終了前に確認して、配信終了する場合`, () => {
      const OBS_service_startStreaming = jest.fn();
      const OBS_service_stopStreaming = jest.fn();

      jest.mock('../../../obs-api', () => ({
        NodeObs: {
          OBS_service_startStreaming,
          OBS_service_stopStreaming,
          OBS_service_connectOutputSignals: noop,
        },
      }));

      setup({
        injectee: createInjectee({
          WarnBeforeStoppingStream: true,
        }),
        state: {
          StreamingService: {
            streamingStatus,
            recordingStatus: ERecordingState.Offline,
          },
        },
      });

      const { StreamingService } = require('./streaming');
      const instance = StreamingService.instance();

      instance.toggleRecording = jest.fn();
      jest.spyOn(window, 'confirm').mockReturnValue(true);
      instance.toggleObsStreaming();

      expect(window.confirm).toHaveBeenCalledTimes(1);
      expect(instance.toggleRecording).not.toHaveBeenCalled();
      expect(OBS_service_startStreaming).not.toHaveBeenCalled();
      expect(OBS_service_stopStreaming).toHaveBeenCalledTimes(1);
      expect(OBS_service_stopStreaming).toHaveBeenCalledWith(false);
    });

    test(`toggleObsStreamingでstreamingStatusが${streamingStatus}、配信終了と同時に録画終了する場合`, () => {
      const OBS_service_startStreaming = jest.fn();
      const OBS_service_stopStreaming = jest.fn();

      jest.mock('../../../obs-api', () => ({
        NodeObs: {
          OBS_service_startStreaming,
          OBS_service_stopStreaming,
          OBS_service_connectOutputSignals: noop,
        },
      }));

      setup({
        injectee: createInjectee({
          KeepRecordingWhenStreamStops: false,
        }),
        state: {
          StreamingService: {
            streamingStatus,
            recordingStatus: ERecordingState.Recording,
          },
        },
      });

      const { StreamingService } = require('./streaming');
      const instance = StreamingService.instance();

      instance.toggleRecording = jest.fn();
      instance.toggleObsStreaming();

      expect(instance.toggleRecording).toHaveBeenCalledTimes(1);
      expect(OBS_service_startStreaming).not.toHaveBeenCalled();
      expect(OBS_service_stopStreaming).toHaveBeenCalledTimes(1);
      expect(OBS_service_stopStreaming).toHaveBeenCalledWith(false);
    });
  },
);

test('toggleObsStreamingでstreamingStatusがendingの場合', () => {
  const OBS_service_startStreaming = jest.fn();
  const OBS_service_stopStreaming = jest.fn();

  jest.mock('../../../obs-api', () => ({
    NodeObs: {
      OBS_service_startStreaming,
      OBS_service_stopStreaming,
      OBS_service_connectOutputSignals: noop,
    },
  }));

  setup({
    injectee: createInjectee({
      KeepRecordingWhenStreamStops: false,
    }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Ending,
        recordingStatus: ERecordingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();

  instance.toggleRecording = jest.fn();

  instance.toggleObsStreaming();

  expect(instance.toggleRecording).not.toHaveBeenCalled();
  expect(OBS_service_startStreaming).not.toHaveBeenCalled();
  expect(OBS_service_stopStreaming).toHaveBeenCalledTimes(1);
  expect(OBS_service_stopStreaming).toHaveBeenCalledWith(true);
});

test('toggleStreamingAsyncでstreamingStatusがoffline以外の場合', async () => {
  setup({
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Live,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();

  instance.client.fetchOnairUserProgram = jest.fn(() => Promise.resolve('lv12345'));
  instance.client.fetchOnairChannels = jest.fn(() => Promise.resolve({ ok: true, value: [] }));

  instance.toggleObsStreaming = jest.fn();

  await instance.toggleStreamingAsync();

  expect(instance.toggleObsStreaming).toHaveBeenCalledTimes(1);
});

test('toggleStreamingAsyncの配信開始準備中は多重呼び出しを無視する', async () => {
  let resolveFetchOnairUserProgram: (value: { programId: string; nextProgramId: string }) => void;
  const fetchOnairUserProgram = jest.fn(() => new Promise<{ programId: string; nextProgramId: string }>((resolve) => {
    resolveFetchOnairUserProgram = resolve;
  }));
  const updateStreamSettings = jest.fn(() => ({ key: 'stream-key' }));

  setup({
    injectee: createInjectee({
      isNiconicoLoggedIn: true,
      updateStreamSettings,
    }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();
  instance.client.fetchOnairUserProgram = fetchOnairUserProgram;
  instance.client.fetchOnairChannels = jest.fn(() => Promise.resolve({ ok: true, value: [] }));
  instance.toggleObsStreaming = jest.fn();

  const firstCall = instance.toggleStreamingAsync();
  const secondCall = instance.toggleStreamingAsync();

  expect(fetchOnairUserProgram).toHaveBeenCalledTimes(1);

  resolveFetchOnairUserProgram!({ programId: 'lv12345', nextProgramId: '' });
  await Promise.all([firstCall, secondCall]);

  expect(updateStreamSettings).toHaveBeenCalledTimes(1);
  expect(instance.toggleObsStreaming).toHaveBeenCalledTimes(1);
});

test('toggleStreamingAsyncでOBSの状態通知を待っている間は再実行しない', async () => {
  const OBS_service_startStreaming = jest.fn();
  jest.mock('../../../obs-api', () => ({
    NodeObs: {
      OBS_service_startStreaming,
      OBS_service_stopStreaming: jest.fn(),
      OBS_service_connectOutputSignals: noop,
      OBS_service_setVideoInfo: jest.fn(),
    },
  }));

  const updateStreamSettings = jest.fn(() => ({ key: 'stream-key' }));

  setup({
    injectee: createInjectee({
      isNiconicoLoggedIn: true,
      updateStreamSettings,
    }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();
  instance.client.fetchOnairUserProgram = jest.fn(() => Promise.resolve({
    programId: 'lv12345',
    nextProgramId: '',
  }));
  instance.client.fetchOnairChannels = jest.fn(() => Promise.resolve({ ok: true, value: [] }));
  instance.nicoliveProgramService.fetchProgram = jest.fn();

  await instance.toggleStreamingAsync();
  await instance.toggleStreamingAsync();

  expect(updateStreamSettings).toHaveBeenCalledTimes(1);
  expect(OBS_service_startStreaming).toHaveBeenCalledTimes(1);
});

test('toggleStreamingAsyncでstreamingStatusがoffline、ニコニコにログインしていない場合', async () => {
  setup({
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();

  instance.toggleObsStreaming = jest.fn();

  await instance.toggleStreamingAsync();

  expect(instance.toggleObsStreaming).toHaveBeenCalledTimes(1);
});

test('toggleStreamingAsyncでstreamingStatusがoffline、ニコニコにログインしていて、アクションを求めている場合', async () => {
  setup({
    injectee: createInjectee({
      isNiconicoLoggedIn: true,
      updateStreamSettings: () => {
        return { url: '', name: '' };
      },
    }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();
  const channels = [
    {
      id: 'id',
      name: 'name',
      ownerName: 'ownerName',
      thumbnailUrl: 'thumbnailUrl',
      smallThumbnailUrl: 'smallThumbnailUrl',
    },
  ];

  instance.client.fetchOnairUserProgram = jest.fn(() => Promise.resolve({ programId: 'lv12345' }));
  instance.client.fetchOnairChannels = jest.fn(() =>
    Promise.resolve({ ok: true, value: channels }),
  );

  instance.toggleObsStreaming = jest.fn();
  showWindow.mockClear();

  await instance.toggleStreamingAsync();

  // パネル未取得 + チャンネルあり → 種別選択ダイアログ
  expect(showWindow).toHaveBeenCalled();
  expect(instance.toggleObsStreaming).not.toHaveBeenCalled();
});

test('toggleStreamingAsync: パネルで番組取得済みならチャンネル権限があってもダイアログなしで配信開始する', async () => {
  const updateStreamSettings = jest.fn(() => {
    return { key: 'stream-key' };
  });
  setup({
    injectee: createInjectee({
      isNiconicoLoggedIn: true,
      updateStreamSettings,
      panelProgramID: 'lv-panel-1',
      panelProgramStatus: 'test',
    }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();
  const channels = [
    {
      id: 'ch1',
      name: 'channel',
      ownerName: 'owner',
      thumbnailUrl: '',
      smallThumbnailUrl: '',
    },
  ];

  instance.client.fetchOnairUserProgram = jest.fn(() => Promise.resolve({ programId: 'lv-user-1' }));
  instance.client.fetchOnairChannels = jest.fn(() =>
    Promise.resolve({ ok: true, value: channels }),
  );
  instance.toggleObsStreaming = jest.fn();
  instance.optimizeForNiconicoAndStartStreaming = jest.fn();
  showWindow.mockClear();

  await instance.toggleStreamingAsync();

  expect(showWindow).not.toHaveBeenCalled();
  // onairs/user があればそれを優先
  expect(updateStreamSettings).toHaveBeenCalledWith('lv-user-1');
  expect(instance.client.fetchOnairChannels).not.toHaveBeenCalled();
});

test('toggleStreamingAsync: onairs/user が空でもパネル番組があればダイアログなしで配信開始する', async () => {
  const updateStreamSettings = jest.fn(() => {
    return { key: 'stream-key' };
  });
  setup({
    injectee: createInjectee({
      isNiconicoLoggedIn: true,
      updateStreamSettings,
      panelProgramID: 'lv-panel-1',
      panelProgramStatus: 'test',
    }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();

  instance.client.fetchOnairUserProgram = jest.fn(() => Promise.resolve({}));
  instance.client.fetchOnairChannels = jest.fn(() =>
    Promise.resolve({
      ok: true,
      value: [
        {
          id: 'ch1',
          name: 'channel',
          ownerName: 'owner',
          thumbnailUrl: '',
          smallThumbnailUrl: '',
        },
      ],
    }),
  );
  instance.toggleObsStreaming = jest.fn();
  instance.optimizeForNiconicoAndStartStreaming = jest.fn();
  showWindow.mockClear();

  await instance.toggleStreamingAsync();

  expect(showWindow).not.toHaveBeenCalled();
  expect(updateStreamSettings).toHaveBeenCalledWith('lv-panel-1');
  expect(instance.client.fetchOnairChannels).not.toHaveBeenCalled();
});

test('toggleStreamingAsyncでstreamingStatusがoffline、ニコニコにログインしていて、番組がなかった場合', async () => {
  setup({
    injectee: createInjectee({
      isNiconicoLoggedIn: true,
      updateStreamSettings: () => {
        return { key: '' };
      },
    }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();

  instance.client.fetchOnairUserProgram = jest.fn(() => Promise.resolve(undefined));
  instance.client.fetchOnairChannels = jest.fn(() => Promise.resolve({ ok: true, value: [] }));

  instance.toggleObsStreaming = jest.fn();
  instance.optimizeForNiconicoAndStartStreaming = jest.fn();

  jest.spyOn(remote.dialog, 'showMessageBox').mockImplementation(async function showMessageBox() {
    return { response: 0, checkboxChecked: false };
  });

  await instance.toggleStreamingAsync();

  expect(instance.toggleObsStreaming).not.toHaveBeenCalled();
  expect(instance.optimizeForNiconicoAndStartStreaming).not.toHaveBeenCalled();
});

test('toggleStreamingAsyncでstreamingStatusがoffline、ニコニコにログインしていて、番組が定まり(番組放送中)、最適化を行う場合', async () => {
  const updateStreamSettings = jest.fn(() => {
    return { key: 'hoge' };
  });
  setup({
    injectee: createInjectee({
      isNiconicoLoggedIn: true,
      updateStreamSettings,
      optimizeForNiconico: true,
    }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();
  instance.optimizeForNiconicoAndStartStreaming = jest.fn();
  instance.toggleObsStreaming = jest.fn();

  instance.client.fetchOnairUserProgram = jest.fn(() => Promise.resolve({ programId: 'lv12345' }));
  instance.client.fetchOnairChannels = jest.fn(() => Promise.resolve({ ok: true, value: [] }));

  await instance.toggleStreamingAsync();
  expect(updateStreamSettings).toHaveBeenCalledWith('lv12345');
  expect(instance.optimizeForNiconicoAndStartStreaming).toHaveBeenCalledTimes(1);
  expect(instance.toggleObsStreaming).not.toHaveBeenCalled();
});

test('toggleStreamingAsyncでstreamingStatusがoffline、ニコニコにログインしていて、番組が定まり(番組放送中+予約番組あり)、最適化を行う場合', async () => {
  const updateStreamSettings = jest.fn(() => {
    return { key: 'hoge' };
  });
  setup({
    injectee: createInjectee({
      isNiconicoLoggedIn: true,
      updateStreamSettings,
      optimizeForNiconico: true,
    }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();
  instance.optimizeForNiconicoAndStartStreaming = jest.fn();
  instance.toggleObsStreaming = jest.fn();

  instance.client.fetchOnairUserProgram = jest.fn(() =>
    Promise.resolve({
      programId: 'lv12345',
      nextProgramId: 'lv67890',
    }),
  );
  instance.client.fetchOnairChannels = jest.fn(() => Promise.resolve({ ok: true, value: [] }));

  await instance.toggleStreamingAsync();
  expect(updateStreamSettings).toHaveBeenCalledWith('lv12345');
  expect(instance.optimizeForNiconicoAndStartStreaming).toHaveBeenCalledTimes(1);
  expect(instance.toggleObsStreaming).not.toHaveBeenCalled();
});

test('toggleStreamingAsyncでstreamingStatusがoffline、ニコニコにログインしていて、番組が定まり(予約番組のみ)、最適化を行う場合', async () => {
  const updateStreamSettings = jest.fn(() => {
    return { key: 'hoge' };
  });
  setup({
    injectee: createInjectee({
      isNiconicoLoggedIn: true,
      updateStreamSettings,
      optimizeForNiconico: true,
    }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();
  instance.optimizeForNiconicoAndStartStreaming = jest.fn();
  instance.toggleObsStreaming = jest.fn();

  instance.client.fetchOnairUserProgram = jest.fn(() =>
    Promise.resolve({ nextProgramId: 'lv67890' }),
  );
  instance.client.fetchOnairChannels = jest.fn(() => Promise.resolve({ ok: true, value: [] }));

  await instance.toggleStreamingAsync();

  expect(updateStreamSettings).toHaveBeenCalledWith('lv67890');
  expect(instance.optimizeForNiconicoAndStartStreaming).toHaveBeenCalledTimes(1);
  expect(instance.toggleObsStreaming).not.toHaveBeenCalled();
});

test('toggleStreamingAsyncでstreamingStatusがoffline、ニコニコにログインしていて、番組が定まり、最適化を行わない場合', async () => {
  setup({
    injectee: createInjectee({
      isNiconicoLoggedIn: true,
      updateStreamSettings: () => {
        return { key: 'hoge' };
      },
    }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();
  instance.toggleObsStreaming = jest.fn();
  instance.optimizeForNiconicoAndStartStreaming = jest.fn();

  instance.client.fetchOnairUserProgram = jest.fn(() => Promise.resolve({ programId: 'lv12345' }));
  instance.client.fetchOnairChannels = jest.fn(() => Promise.resolve({ ok: true, value: [] }));

  await instance.toggleStreamingAsync();

  expect(instance.optimizeForNiconicoAndStartStreaming).not.toHaveBeenCalled();
  expect(instance.toggleObsStreaming).toHaveBeenCalledTimes(1);
});

test('toggleStreamingAsyncでstreamingStatusがoffline、ニコニコにログインしていて、番組取得にネットワークエラーで失敗した場合', async () => {
  setup({
    injectee: createInjectee({
      isNiconicoLoggedIn: true,
      updateStreamSettings: () => {
        throw new Error('NetworkError');
      },
    }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
      },
    },
  });

  jest.spyOn(remote.dialog, 'showMessageBox').mockImplementation(async function showMessageBox() {
    return { response: 0, checkboxChecked: false };
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();
  instance.toggleObsStreaming = jest.fn();
  instance.optimizeForNiconicoAndStartStreaming = jest.fn();

  instance.client.fetchOnairUserProgram = jest.fn(() => Promise.resolve({ programId: 'lv12345' }));
  instance.client.fetchOnairChannels = jest.fn(() => Promise.resolve({ ok: true, value: [] }));

  await instance.toggleStreamingAsync();

  expect(instance.optimizeForNiconicoAndStartStreaming).not.toHaveBeenCalled();
  expect(instance.toggleObsStreaming).not.toHaveBeenCalled();
});

test('toggleStreamingAsyncでstreamingStatusがoffline、ニコニコにログインしていて、番組取得にHTTPエラーで失敗した場合', async () => {
  setup({
    injectee: createInjectee({
      isNiconicoLoggedIn: true,
      updateStreamSettings: () => {
        throw new RequestError(500, 'updateStreamSettings dummy URL');
      },
    }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
      },
    },
  });

  jest.spyOn(remote.dialog, 'showMessageBox').mockImplementation(async function showMessageBox() {
    return { response: 0, checkboxChecked: false };
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();
  instance.toggleObsStreaming = jest.fn();
  instance.optimizeForNiconicoAndStartStreaming = jest.fn();

  instance.client.fetchOnairUserProgram = jest.fn(() => Promise.resolve({ programId: 'lv12345' }));
  instance.client.fetchOnairChannels = jest.fn(() => Promise.resolve({ ok: true, value: [] }));

  await instance.toggleStreamingAsync();

  expect(instance.optimizeForNiconicoAndStartStreaming).not.toHaveBeenCalled();
  expect(instance.toggleObsStreaming).not.toHaveBeenCalled();
});

const createInjecteeForOptimizeTest = ({
  showOptimizationDialogForNiconico = true,
  optimizeWithHardwareEncoder = false,
  diffDelta = { encoder: EncoderFamily.x264 } as OptimizedSettings['delta'],
  canvasResolutionWarning = undefined as OptimizedSettings['canvasResolutionWarning'],
} = {}) => {
  const injectee = createInjectee({
    isNiconicoLoggedIn: true,
    optimizeForNiconico: true,
    updateStreamSettings: () => ({
      key: 'hoge',
      quality: { bitrate: 6000, height: 720, fps: 30 },
    }),
  });
  return {
    ...injectee,
    CustomizationService: {
      ...injectee.CustomizationService,
      showOptimizationDialogForNiconico,
      optimizeWithHardwareEncoder,
    },
    SettingsService: {
      ...injectee.SettingsService,
      diffOptimizedSettings: jest.fn((): OptimizedSettings => ({
        best: {},
        current: {},
        delta: diffDelta,
        info: [],
        canvasResolutionWarning,
      })),
      optimizeForNiconico: jest.fn(),
    },
  };
};

test('optimizeForNiconicoAndStartStreaming: 差分あり・ダイアログ有効・非録画中はshowWindowを呼ぶ', async () => {
  const injectee = createInjecteeForOptimizeTest({ showOptimizationDialogForNiconico: true });
  setup({
    injectee,
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
        recordingStatus: ERecordingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();
  instance.toggleObsStreaming = jest.fn();

  instance.client.fetchOnairUserProgram = jest.fn(() => Promise.resolve({ programId: 'lv12345' }));
  instance.client.fetchOnairChannels = jest.fn(() => Promise.resolve({ ok: true, value: [] }));

  showWindow.mockClear();
  await instance.toggleStreamingAsync();

  expect(showWindow).toHaveBeenCalledTimes(1);
  expect(injectee.SettingsService.optimizeForNiconico).not.toHaveBeenCalled();
  expect(instance.toggleObsStreaming).not.toHaveBeenCalled();
});

test('optimizeForNiconicoAndStartStreaming: 差分あり・ダイアログ無効・非録画中はoptimizeForNiconicoを即適用してtoggleObsStreamingを呼ぶ', async () => {
  const injectee = createInjecteeForOptimizeTest({ showOptimizationDialogForNiconico: false });
  setup({
    injectee,
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
        recordingStatus: ERecordingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();
  instance.toggleObsStreaming = jest.fn();

  instance.client.fetchOnairUserProgram = jest.fn(() => Promise.resolve({ programId: 'lv12345' }));
  instance.client.fetchOnairChannels = jest.fn(() => Promise.resolve({ ok: true, value: [] }));

  showWindow.mockClear();
  await instance.toggleStreamingAsync();

  expect(showWindow).not.toHaveBeenCalled();
  expect(injectee.SettingsService.optimizeForNiconico).toHaveBeenCalledTimes(1);
  expect(instance.toggleObsStreaming).toHaveBeenCalledTimes(1);
});

test('optimizeForNiconicoAndStartStreaming: 差分あり・ダイアログ無効・録画中はshowWindowを呼び即適用しない', async () => {
  const injectee = createInjecteeForOptimizeTest({ showOptimizationDialogForNiconico: false });
  setup({
    injectee,
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
        recordingStatus: ERecordingState.Recording,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();
  instance.toggleObsStreaming = jest.fn();

  instance.client.fetchOnairUserProgram = jest.fn(() => Promise.resolve({ programId: 'lv12345' }));
  instance.client.fetchOnairChannels = jest.fn(() => Promise.resolve({ ok: true, value: [] }));

  showWindow.mockClear();
  await instance.toggleStreamingAsync();

  expect(showWindow).toHaveBeenCalledTimes(1);
  expect(injectee.SettingsService.optimizeForNiconico).not.toHaveBeenCalled();
  expect(instance.toggleObsStreaming).not.toHaveBeenCalled();
});

test('optimizeForNiconicoAndStartStreaming: 差分なし・録画中でもtoggleObsStreamingを呼ぶ', async () => {
  const injectee = createInjecteeForOptimizeTest({ diffDelta: {}, showOptimizationDialogForNiconico: false });
  setup({
    injectee,
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
        recordingStatus: ERecordingState.Recording,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();
  instance.toggleObsStreaming = jest.fn();

  instance.client.fetchOnairUserProgram = jest.fn(() => Promise.resolve({ programId: 'lv12345' }));
  instance.client.fetchOnairChannels = jest.fn(() => Promise.resolve({ ok: true, value: [] }));

  showWindow.mockClear();
  await instance.toggleStreamingAsync();

  expect(showWindow).not.toHaveBeenCalled();
  expect(injectee.SettingsService.optimizeForNiconico).not.toHaveBeenCalled();
  expect(instance.toggleObsStreaming).toHaveBeenCalledTimes(1);
});

test('optimizeForNiconicoAndStartStreaming: 差分なし・canvasResolutionWarningあり・ダイアログ無効でもshowWindowを呼ぶ', async () => {
  const injectee = createInjecteeForOptimizeTest({
    diffDelta: {},
    showOptimizationDialogForNiconico: false,
    canvasResolutionWarning: {
      canvas: '1280x720',
      recommendedResolution: '1920x1080',
      appliedResolution: '1280x720',
    },
  });
  setup({
    injectee,
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
        recordingStatus: ERecordingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();
  instance.toggleObsStreaming = jest.fn();

  instance.client.fetchOnairUserProgram = jest.fn(() => Promise.resolve({ programId: 'lv12345' }));
  instance.client.fetchOnairChannels = jest.fn(() => Promise.resolve({ ok: true, value: [] }));

  showWindow.mockClear();
  await instance.toggleStreamingAsync();

  expect(showWindow).toHaveBeenCalledTimes(1);
  expect(injectee.SettingsService.optimizeForNiconico).not.toHaveBeenCalled();
  expect(instance.toggleObsStreaming).not.toHaveBeenCalled();
});

test('optimizeForNiconicoAndStartStreaming: diffOptimizedSettingsが例外を投げてもtoggleStreamingAsyncがハングせず、エラーダイアログを表示する', async () => {
  const injectee = createInjecteeForOptimizeTest();
  injectee.SettingsService.diffOptimizedSettings = jest.fn(() => {
    throw new Error('boom');
  });
  setup({
    injectee,
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
        recordingStatus: ERecordingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const { SentryReport } = require('util/sentry-report');
  const currentRemote = require('@electron/remote') as typeof remote;
  const errorSpy = jest.spyOn(SentryReport, 'error');
  const instance = StreamingService.instance();
  instance.toggleObsStreaming = jest.fn();

  instance.client.fetchOnairUserProgram = jest.fn(() => Promise.resolve({ programId: 'lv12345' }));
  instance.client.fetchOnairChannels = jest.fn(() => Promise.resolve({ ok: true, value: [] }));

  // return await していないと、この await は解決しても例外は握り込まれず
  // unhandled rejection になり、テストの評価より後に発火してしまう。
  await instance.toggleStreamingAsync();

  expect(instance.toggleObsStreaming).not.toHaveBeenCalled();
  expect(errorSpy).toHaveBeenCalledWith(
    'StreamingService',
    'optimizeForNiconicoAndStartStreaming',
    expect.any(Error),
    expect.objectContaining({
      fingerprint: ['StreamingService', 'optimizeForNiconicoAndStartStreaming', 'niconico', 'exception'],
    }),
  );
  expect(currentRemote.dialog.showMessageBox).toHaveBeenCalledWith(
    currentRemote.getCurrentWindow(),
    expect.objectContaining({ title: 'streaming.streamingError', message: 'streaming.startFailedError' }),
  );
});

test('optimizeForNiconicoAndStartStreaming: optimizeForNiconico(即時適用)が例外を投げてもエラーダイアログを表示する', async () => {
  const injectee = createInjecteeForOptimizeTest({ showOptimizationDialogForNiconico: false });
  injectee.SettingsService.optimizeForNiconico = jest.fn(() => {
    throw new Error('boom');
  });
  setup({
    injectee,
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Offline,
        recordingStatus: ERecordingState.Offline,
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const { SentryReport } = require('util/sentry-report');
  const currentRemote = require('@electron/remote') as typeof remote;
  const errorSpy = jest.spyOn(SentryReport, 'error');
  const instance = StreamingService.instance();
  instance.toggleObsStreaming = jest.fn();

  instance.client.fetchOnairUserProgram = jest.fn(() => Promise.resolve({ programId: 'lv12345' }));
  instance.client.fetchOnairChannels = jest.fn(() => Promise.resolve({ ok: true, value: [] }));

  await instance.toggleStreamingAsync();

  expect(instance.toggleObsStreaming).not.toHaveBeenCalled();
  expect(errorSpy).toHaveBeenCalledWith(
    'StreamingService',
    'optimizeForNiconicoAndStartStreaming',
    expect.any(Error),
    expect.objectContaining({
      fingerprint: ['StreamingService', 'optimizeForNiconicoAndStartStreaming', 'niconico', 'exception'],
    }),
  );
  expect(currentRemote.dialog.showMessageBox).toHaveBeenCalledWith(
    currentRemote.getCurrentWindow(),
    expect.objectContaining({ title: 'streaming.streamingError', message: 'streaming.startFailedError' }),
  );
});

test('logStreamEndがstreamingTrackIdが設定されている場合にstream_endを送信する', () => {
  const recordEvent = jest.fn();
  setup({
    injectee: createInjectee({
      recordEvent,
      generateStreamingTrackID: () => 'test-track-id',
    }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Live,
        streamingTrackId: 'test-track-id',
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();

  instance.logStreamEnd();

  expect(recordEvent).toHaveBeenCalledWith(
    expect.objectContaining({
      event: 'stream_end',
      stream_track_id: 'test-track-id',
    }),
  );
});

test('logStreamEndがstreamingTrackIdが空の場合に何もしない', () => {
  const recordEvent = jest.fn();
  setup({
    injectee: createInjectee({ recordEvent }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Starting,
        streamingTrackId: '',
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();

  instance.logStreamEnd();

  expect(recordEvent).not.toHaveBeenCalled();
});

test('logStreamEndが冪等である（2回呼んでもrecordEventは1回のみ）', () => {
  const recordEvent = jest.fn();
  setup({
    injectee: createInjectee({
      recordEvent,
      generateStreamingTrackID: () => 'test-track-id',
    }),
    state: {
      StreamingService: {
        streamingStatus: EStreamingState.Live,
        streamingTrackId: 'test-track-id',
      },
    },
  });

  const { StreamingService } = require('./streaming');
  const instance = StreamingService.instance();

  instance.logStreamEnd();
  instance.logStreamEnd();

  expect(recordEvent).toHaveBeenCalledTimes(1);
});

describe('local output startup failures', () => {
  test.each(['recording', 'replay-buffer'])('%s reports startup failures and permits retry', async type => {
    const start = jest.fn();
    jest.doMock('../../../obs-api', () => ({
      ...jest.requireActual('obs/compatibility-values'),
      NodeObs: {
        OBS_service_startRecording: start,
        OBS_service_startReplayBuffer: start,
      },
    }));
    const injectee = createInjectee();
    setup({ injectee: { ...injectee, WindowsService: { ...injectee.WindowsService, closeChildWindow: noop } } });
    const instance = require('./streaming').StreamingService.instance();
    const showMessageBox = require('@electron/remote').dialog.showMessageBox;
    const invokeStart = () => type === 'recording' ? instance.toggleRecording() : instance.startReplayBuffer();
    for (const [code, message] of [
      ['bad_path', 'streaming.badPathError'],
      ['encoder_create_failed', 'streaming.encoderError'],
      ['unsupported_format', 'streaming.unsupportedError'],
      ['output_create_failed', 'streaming.error'],
      [-1, 'streaming.error'],
    ]) {
      showMessageBox.mockClear();
      start.mockImplementation(() => { throw Object.assign(new Error('private details'), { code }); });
      invokeStart();
      await Promise.resolve();
      expect(instance.state.recordingStatus).toBe(ERecordingState.Offline);
      expect(instance.state.replayBufferStatus).toBe('offline');
      expect(showMessageBox).toHaveBeenCalledTimes(1);
      expect(showMessageBox).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        message,
        title: type === 'recording' ? 'streaming.recordingError' : 'streaming.replayBufferError',
      }));
      expect(sentryReportErrorMock).toHaveBeenCalled();
    }
    showMessageBox.mockClear();
    start.mockImplementation(noop);
    invokeStart();
    expect(showMessageBox).not.toHaveBeenCalled();
    // A successful request still waits for the real OBS start signal.
    expect(instance.state.recordingStatus).toBe(ERecordingState.Offline);
    expect(instance.state.replayBufferStatus).toBe('offline');
  });

  test('output_start_failed relies on the native stop event without a duplicate dialog', () => {
    jest.doMock('../../../obs-api', () => ({
      ...jest.requireActual('obs/compatibility-values'),
      NodeObs: {
        OBS_service_startRecording: () => { throw Object.assign(new Error('Start failed'), { code: 'output_start_failed' }); },
      },
    }));
    setup({ injectee: createInjectee() });
    const instance = require('./streaming').StreamingService.instance();
    instance.toggleRecording();
    expect(require('@electron/remote').dialog.showMessageBox).not.toHaveBeenCalled();
  });
});

describe('handleOBSOutputSignalのEncoderError処理', () => {
  beforeEach(() => {
    // Earlier tests replace this module's factory; supply the full app-owned
    // output codes explicitly for signal handling without loading native OBS.
    jest.doMock('../../../obs-api', () => ({
      ...jest.requireActual('obs/compatibility-values'),
      NodeObs: {
        OBS_service_connectOutputSignals: noop,
      },
    }));
  });

  test('録画中のEncoderErrorで空き容量が少ない場合はencoderErrorLowDiskSpaceを表示する', async () => {
    setup({
      injectee: createInjectee({ isRecordingDiskSpaceLow: () => true }),
    });

    const { StreamingService } = require('./streaming');
    const instance = StreamingService.instance();
    const currentRemote = require('@electron/remote');
    const showMessageBox = jest.spyOn(currentRemote.dialog, 'showMessageBox');

    instance.handleOBSOutputSignal({ type: 'recording', signal: 'stop', code: -8, error: 'Encoder error' });
    await Promise.resolve();
    await Promise.resolve();

    expect(showMessageBox).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ message: 'streaming.encoderErrorLowDiskSpace' }),
    );
  });

  test('録画中のEncoderErrorで空き容量に問題ない場合はencoderErrorを表示する', async () => {
    setup({
      injectee: createInjectee({ isRecordingDiskSpaceLow: () => false }),
    });

    const { StreamingService } = require('./streaming');
    const instance = StreamingService.instance();
    const currentRemote = require('@electron/remote');
    const showMessageBox = jest.spyOn(currentRemote.dialog, 'showMessageBox');

    instance.handleOBSOutputSignal({ type: 'recording', signal: 'stop', code: -8, error: 'Encoder error' });
    await Promise.resolve();
    await Promise.resolve();

    expect(showMessageBox).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ message: 'streaming.encoderError' }),
    );
  });

  test('配信中のEncoderErrorは空き容量チェックをせずencoderErrorを表示する', async () => {
    const isRecordingDiskSpaceLow = jest.fn().mockReturnValue(true);
    setup({
      injectee: createInjectee({ isRecordingDiskSpaceLow }),
    });

    const { StreamingService } = require('./streaming');
    const instance = StreamingService.instance();
    const currentRemote = require('@electron/remote');
    const showMessageBox = jest.spyOn(currentRemote.dialog, 'showMessageBox');

    instance.handleOBSOutputSignal({ type: 'streaming', signal: 'stop', code: -8, error: 'Encoder error' });
    await Promise.resolve();
    await Promise.resolve();

    expect(isRecordingDiskSpaceLow).not.toHaveBeenCalled();
    expect(showMessageBox).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ message: 'streaming.encoderError' }),
    );
  });
});

describe('delaySecondsRemaining', () => {
  const setupWithDelay = ({
    DelayEnable,
    DelaySec,
    streamingStatus,
    elapsedMs,
  }: {
    DelayEnable: boolean;
    DelaySec: number;
    streamingStatus: EStreamingState;
    elapsedMs: number;
  }) => {
    // 実時間の経過でテストが揺れないよう、luxonが参照するDate.nowを固定する
    const now = Date.parse('2026-01-01T00:00:00.000Z');
    jest.spyOn(Date, 'now').mockReturnValue(now);
    const injectee = createInjectee();
    (injectee.SettingsService.state as any).Advanced = { DelayEnable, DelaySec };
    setup({
      injectee,
      state: {
        StreamingService: {
          streamingStatus,
          streamingStatusTime: new Date(now - elapsedMs).toISOString(),
        },
      },
    });
    const { StreamingService } = require('./streaming');
    return StreamingService.instance();
  };

  test.each([EStreamingState.Starting, EStreamingState.Ending])(
    '%s中は残り秒数を整数に切り上げて返す',
    (streamingStatus) => {
      const instance = setupWithDelay({
        DelayEnable: true,
        DelaySec: 10,
        streamingStatus,
        elapsedMs: 1234,
      });
      expect(instance.delaySecondsRemaining).toBe(9);
    },
  );

  test('遅延時間を過ぎたら0を返す', () => {
    const instance = setupWithDelay({
      DelayEnable: true,
      DelaySec: 10,
      streamingStatus: EStreamingState.Starting,
      elapsedMs: 10500,
    });
    expect(instance.delaySecondsRemaining).toBe(0);
  });

  test('配信遅延が無効なら0を返す', () => {
    const instance = setupWithDelay({
      DelayEnable: false,
      DelaySec: 10,
      streamingStatus: EStreamingState.Starting,
      elapsedMs: 1234,
    });
    expect(instance.delaySecondsRemaining).toBe(0);
  });

  test('Live中は0を返す', () => {
    const instance = setupWithDelay({
      DelayEnable: true,
      DelaySec: 10,
      streamingStatus: EStreamingState.Live,
      elapsedMs: 1234,
    });
    expect(instance.delaySecondsRemaining).toBe(0);
  });
});
