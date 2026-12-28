import * as remote from '@electron/remote';
import * as Sentry from '@sentry/vue';
import { DateTime } from 'luxon';
import * as obs from 'obs/api';
import { Subject } from 'rxjs';
import { Inject } from 'services/core/injector';
import { mutation, StatefulService } from 'services/core/stateful-service';
import { CustomizationService } from 'services/customization';
import { $t } from 'services/i18n';
import { HttpRelation } from 'services/nicolive-program/httpRelation';
import { NicoliveCommentSynthesizerService } from 'services/nicolive-program/nicolive-comment-synthesizer';
import { NicoliveProgramService } from 'services/nicolive-program/nicolive-program';
import { isOk, NicoliveClient } from 'services/nicolive-program/NicoliveClient';
import { NicoliveProgramStateService, SynthesizerSelector } from 'services/nicolive-program/state';
import { SettingsService } from 'services/settings';
import { EncoderFamily, OptimizedSettings } from 'services/settings/optimizer';
import { VideoSettingsService } from 'services/settings-v2/video';
import { TranscriptionService } from 'services/transcription/transcription';
import { TUsageEvent, UsageStatisticsService } from 'services/usage-statistics';
import { UserService } from 'services/user';
import Utils from 'services/utils';
import { WindowsService } from 'services/windows';
import { getLastObsOp, markObsOp, runObsOp } from 'util/sentry-obs-breadcrumb';
import { SentryReport } from 'util/sentry-report';
import {
  clearStreamStartFailure,
  getStreamStartFailure,
  IStreamSettingsSnapshot,
  recordStreamStartFailure,
  summarizeChangedKeys,
} from 'util/stream-start-diagnostics';

import { RtvcStateService } from '../../services/rtvcStateService';
import { CustomcastUsageService } from '../custom-cast-usage';
import { NVoiceCharacterUsageService } from '../nvoice-character-usage';
import { IStreamingSetting } from '../platforms';
import { NiconicoService } from '../platforms/niconico';
import { stringifyPlatformForLog } from '../platforms/redact-for-log';
import { SoundDetectorService } from '../sound-detector/sound-detector';
import { SubStreamService } from '../substream/SubStreamService';

import { extractPlatform } from './extractPlatform';
import {
  ERecordingState,
  EReplayBufferState,
  EStreamingState,
  IStreamingServiceApi,
  IStreamingServiceState,
} from './streaming-api';

enum EOBSOutputType {
  Streaming = 'streaming',
  Recording = 'recording',
  ReplayBuffer = 'replay-buffer',
}

enum EOBSOutputSignal {
  Starting = 'starting',
  Start = 'start',
  Stopping = 'stopping',
  Stop = 'stop',
  Reconnect = 'reconnect',
  ReconnectSuccess = 'reconnect_success',
  Wrote = 'wrote',
  WriteError = 'writing_error',
}

interface IOBSOutputSignalInfo {
  type: EOBSOutputType;
  signal: EOBSOutputSignal;
  code: obs.EOutputCode;
  error: string;
}

const OBS_OUTPUT_CODE_NAMES: Record<number, string> = {
  [-1]: 'BadPath',
  [-2]: 'ConnectFailed',
  [-3]: 'InvalidStream',
  [-4]: 'Error',
  [-5]: 'Disconnected',
  [-6]: 'Unsupported',
  [-7]: 'NoSpace',
  [-8]: 'EncoderError',
  [-65]: 'OutdatedDriver',
};

export class StreamingService
  extends StatefulService<IStreamingServiceState>
  implements IStreamingServiceApi {
  @Inject() settingsService: SettingsService;
  @Inject() userService: UserService;
  @Inject() windowsService: WindowsService;
  @Inject() usageStatisticsService: UsageStatisticsService;
  @Inject() customizationService: CustomizationService;
  @Inject() private nicoliveCommentSynthesizerService: NicoliveCommentSynthesizerService;
  @Inject() private nicoliveProgramService: NicoliveProgramService;
  @Inject() private videoSettingsService: VideoSettingsService;
  @Inject() private customcastUsageService: CustomcastUsageService;
  @Inject() private rtvcStateService: RtvcStateService;
  @Inject() private nicoliveProgramStateService: NicoliveProgramStateService;
  @Inject() private subStreamService: SubStreamService;
  @Inject() private transcriptionService: TranscriptionService;
  @Inject() private soundDetectorService: SoundDetectorService;
  @Inject() private nVoiceCharacterUsageService: NVoiceCharacterUsageService;

  streamingStatusChange = new Subject<EStreamingState>();
  recordingStatusChange = new Subject<ERecordingState>();
  replayBufferStatusChange = new Subject<EReplayBufferState>();
  replayBufferFileWrite = new Subject<string>();

  client: NicoliveClient = new NicoliveClient();

  // Dummy subscription for stream deck
  streamingStateChange = new Subject<void>();

  powerSaveId: number;

  // OBS_service_startStreaming() は戻り値を持たず、成否は
  // OBS_service_connectOutputSignals のシグナルのみで通知される。何らかの理由で
  // シグナルが一度も来ないまま配信開始前の状態に戻ってしまうケースがあり、その場合
  // ダイアログも Sentry 報告も一切発生しない「完全な沈黙」になる。この無反応状態を
  // 検知するためのウォッチドッグタイマー。
  private static readonly START_WATCHDOG_MS = 15_000;
  private startWatchdogTimer: ReturnType<typeof setTimeout> | null = null;

  private streamingStartInProgress = false;

  private waitingForObsStreamingSignal = false;

  static initialState: IStreamingServiceState = {
    programFetching: false,
    streamingStatus: EStreamingState.Offline,
    streamingStatusTime: new Date().toISOString(),
    recordingStatus: ERecordingState.Offline,
    recordingStatusTime: new Date().toISOString(),
    replayBufferStatus: EReplayBufferState.Offline,
    replayBufferStatusTime: new Date().toISOString(),
    streamingTrackId: '',
  };

  init() {
    super.init();

    runObsOp('StreamingService', 'init', () => {
      obs.NodeObs.OBS_service_connectOutputSignals((info: IOBSOutputSignalInfo) => {
        this.handleOBSOutputSignal(info);
      });
    }, { fingerprint: ['StreamingService', 'init', 'obs', 'exception'] });
  }

  getModel() {
    return this.state;
  }

  get isStreaming() {
    return this.state.streamingStatus !== EStreamingState.Offline;
  }

  get isRecording() {
    return this.state.recordingStatus !== ERecordingState.Offline;
  }

  /**
   * @deprecated Use toggleStreaming instead
   */
  startStreaming() {
    this.toggleStreaming();
  }

  /**
   * 配信中なら停止する。配信していなければ何もしない(toggleStreaming と違い開始はしない)
   * @deprecated Use toggleStreaming instead
   */
  stopStreaming() {
    if (this.state.streamingStatus === EStreamingState.Offline) return;
    this.toggleObsStreaming();
  }

  private async showNotBroadcastingMessageBoxForNicolive(
    reason: 'no_user_program' | 'no_program_id',
  ) {
    Sentry.addBreadcrumb({
      category: 'streaming',
      message: 'showNotBroadcastingMessageBox',
      data: { reason },
    });
    const { response } = await remote.dialog.showMessageBox(remote.getCurrentWindow(), {
      title: $t('streaming.notBroadcasting'),
      type: 'warning',
      message: $t('streaming.notBroadcastingMessage'),
      noLink: true,
      buttons: [$t('streaming.notBroadcastingCreateProgram'), $t('common.close')],
      cancelId: 1,
    });
    if (response === 0) {
      await this.nicoliveProgramService.createProgram(true);
    }
    return response;
  }

  /**
   * 配信開始ボタンまたはショートカットキーによる配信開始(対話可能)
   *
   * ニコ生パネルで番組取得済み（test / onAir / reserved）のときは、その番組でそのまま配信開始する。
   *
   * パネル未取得かつ現在ログインされているユーザーで配信可能なチャンネルが存在する場合には、
   * 配信番組選択ウィンドウを開きます。
   *
   * 配信番組選択ウィンドウで「配信開始」ボタンを押した時にもこのメソッドが呼ばれ、
   * options.nicoliveProgramSelectorResult に、ウィンドウで選ばれた配信種別と
   * チャンネル番組の場合は番組IDが与えられます。
   *
   * 配信番組選択ウィンドウからの呼び出しの場合、および現在ログインされているユーザーで
   * 配信可能なチャンネルが存在しない場合には、配信開始を試みます。
   */
  async toggleStreamingAsync(
    options: {
      nicoliveProgramSelectorResult?: {
        providerType: 'channel' | 'user';
        channelProgramId?: string;
      };
      mustShowOptimizationDialog?: boolean;
    } = {},
  ) {
    const opts = Object.assign(
      {
        mustShowOptimizationDialog: false,
      },
      options,
    );

    if (this.isStreaming) {
      this.toggleObsStreaming();
      return;
    }

    // StatefulService の同期を待たず、同一プロセス内で多重呼び出しを即座に防ぐ
    if (this.streamingStartInProgress) {
      return;
    }
    this.streamingStartInProgress = true;

    console.log('Start Streaming button: platform=' + stringifyPlatformForLog(this.userService.platform));
    if (this.userService.isNiconicoLoggedIn()) {
      try {
        this.SET_PROGRAM_FETCHING(true);
        const broadcastableUserProgram = await this.client.fetchOnairUserProgram();

        // ニコ生パネルで既に番組取得済みで、配信可能な状態ならそれを優先する
        // （チャンネル配信権限がある場合でも種別ダイアログを挟まない）
        const panelProgramId = this.nicoliveProgramService.state.programID;
        const panelStatus = this.nicoliveProgramService.state.status;
        const panelStreamable =
          Boolean(panelProgramId)
          && (panelStatus === 'test' || panelStatus === 'onAir' || panelStatus === 'reserved');

        // 配信番組選択ウィンドウ以外からの呼び出し時
        if (!opts.nicoliveProgramSelectorResult) {
          // パネル未取得のときだけチャンネル有無を見て選択 UI を出す
          if (!panelStreamable) {
            const broadcastableChannelsResult = await this.client.fetchOnairChannels();

            // 配信可能チャンネルがある時
            // エラー時は チャンネルがない時と同様の挙動とする
            // Array.isArray でガード: 認証失敗時などに data が配列以外でも length>0 になり得ないようにする
            if (
              isOk(broadcastableChannelsResult)
              && Array.isArray(broadcastableChannelsResult.value)
              && broadcastableChannelsResult.value.length > 0
            ) {
              this.windowsService.showWindow({
                title: $t('streaming.nicoliveProgramSelector.title'),
                componentName: 'NicoliveProgramSelector',
                size: {
                  width: 800,
                  height: 800,
                },
              });
              return;
            }

            // 配信可能チャンネルがなく、配信できるユーザー生放送もない場合
            if (!broadcastableUserProgram.programId && !broadcastableUserProgram.nextProgramId) {
              return this.showNotBroadcastingMessageBoxForNicolive('no_user_program');
            }
          }
        }

        // 配信番組選択ウィンドウでチャンネル番組が選ばれた時はそのチャンネル番組を,
        // それ以外は onairs/user → パネル取得済み番組の順で採用する
        const programId = opts.nicoliveProgramSelectorResult
            && opts.nicoliveProgramSelectorResult.providerType === 'channel'
            && opts.nicoliveProgramSelectorResult.channelProgramId
          ? opts.nicoliveProgramSelectorResult.channelProgramId
          : broadcastableUserProgram.programId
            || broadcastableUserProgram.nextProgramId
            || (panelStreamable ? panelProgramId : undefined);

        // 配信番組選択ウィンドウでユーザー番組を選んだが、配信可能なユーザー番組がない場合
        if (!programId) {
          return this.showNotBroadcastingMessageBoxForNicolive('no_program_id');
        }

        const setting = await this.userService.updateStreamSettings(programId);
        if (!setting) {
          return this.showNotBroadcastingMessageBoxForNicolive('no_program_id');
        }
        const streamKey = setting.key;
        if (streamKey === '') {
          const failure = this.userService.platform?.type === 'niconico'
            ? NiconicoService.instance().lastSetupFailure
            : null;

          Sentry.addBreadcrumb({
            category: 'streaming',
            message: 'streamKey is empty',
            data: {
              programId,
              failureStep: failure?.method ?? 'unknown',
              failureKind: failure?.failureKind ?? failure?.reason ?? 'unknown',
              failureRoute: failure?.route ?? 'unknown',
            },
          });

          // 失敗種別に応じてメッセージを出し分ける
          let message: string;
          if (failure && failure.type === 'network_error' && failure.reason === 'certificate_error') {
            // TLS 証明書の検証失敗。原因(セキュリティソフト/プロキシ/端末時刻等)は code だけでは
            // 断定できないため、中立的なヒント + 切り分け用の原因コードを提示する
            message = $t('streaming.broadcastStatusFetchingError.certificateError', {
              errorCode: failure.errorCode || 'unknown',
            });
          } else if (!failure || (failure.type === 'network_error' && failure.reason === 'network_error')) {
            // 接続系エラー全般。原因コード(ENOTFOUND/ETIMEDOUT/ECONNRESET 等)が取れていれば
            // 切り分けのために併記する
            message = failure?.errorCode
              ? $t('streaming.broadcastStatusFetchingError.networkErrorWithCode', {
                errorCode: failure.errorCode,
              })
              : $t('streaming.broadcastStatusFetchingError.networkError');
          } else if (failure.type === 'network_error' && failure.reason === 'set_settings_failed') {
            message = $t('streaming.broadcastStatusFetchingError.settingsError');
          } else if (failure.type === 'http_error') {
            const statusCode = failure.reason;
            message = $t('streaming.broadcastStatusFetchingError.serverError', { statusCode });
          } else if (failure.type === 'logic' && failure.reason === 'not_logged_in') {
            message = $t('streaming.invalidSessionError');
          } else {
            message = $t('streaming.broadcastStatusFetchingError.default');
          }

          await remote.dialog.showMessageBox(remote.getCurrentWindow(), {
            title: $t('streaming.streamingError'),
            type: 'warning',
            message,
            buttons: ['Close'],
          });
          return;
        }

        // [番組情報を取得]してニコ生パネルを更新する
        try {
          // ここまで来ている段階で配信情報は揃っていて、
          // この fetchProgram はニコ生パネルの情報更新だけを目的に呼んでいる
          await this.nicoliveProgramService.fetchProgram();
        } catch (e) {
          // 例外が発生するのはチャンネル配信をしようとしてユーザー生番組が見つからないケースであり
          // チャンネルのためにそのまま配信開始を続行する
          SentryReport.error('StreamingService', 'fetchProgram', e, {
            level: 'info',
            fingerprint: ['StreamingService', 'fetchProgram', 'niconico', 'exception'],
          });
        }

        if (this.customizationService.optimizeForNiconico) {
          // await しないと、この catch では拾えず unhandled rejection になる
          // (optimizeForNiconicoAndStartStreaming 自身も内部で例外を処理するが、
          // 二重の安全策として await する)
          return await this.optimizeForNiconicoAndStartStreaming(
            setting,
            opts.mustShowOptimizationDialog,
          );
        }
      } catch (e) {
        SentryReport.error('StreamingService', 'toggleStreamingAsync', e, {
          fingerprint: ['StreamingService', 'toggleStreamingAsync', 'niconico', 'exception'],
        });
        let message: string;
        if (e instanceof Response) {
          if (e.status === 401) {
            message = $t('streaming.invalidSessionError');
          } else {
            message = $t('streaming.broadcastStatusFetchingError.httpError', {
              requestURL: e.url,
              statusText: e.statusText,
            });
          }
        } else {
          message = $t('streaming.broadcastStatusFetchingError.default');
        }

        return new Promise((resolve) => {
          remote.dialog
            .showMessageBox(remote.getCurrentWindow(), {
              type: 'warning',
              message,
              buttons: ['Close'],
            })
            .then(({ response: done }) => resolve(done));
        });
      } finally {
        if (!this.waitingForObsStreamingSignal) {
          this.streamingStartInProgress = false;
        }
        this.SET_PROGRAM_FETCHING(false);
      }
    }
    this.streamingStartInProgress = false;
    this.toggleObsStreaming();
  }

  /**
   * 配信の開始/停止(外部API用)
   *
   * 配信していなければ、配信開始ボタンと同じ経路(toggleStreamingAsync)で開始する。
   * 番組の取得、ストリームキーの更新、ニコ生パネルの更新を経由するため、
   * 外部ツールから開始しても古いストリームキーで配信しない。
   * 配信中なら停止する。
   */
  toggleStreaming() {
    if (this.state.streamingStatus === EStreamingState.Offline) {
      void this.toggleStreamingAsync();
      return;
    }
    this.toggleObsStreaming();
  }

  /**
   * OBS の配信を直接開始/停止する。開始時は番組の取得やストリームキーの更新をしないので、
   * 準備を済ませた呼び出し元(toggleStreamingAsync、最適化ダイアログ)や停止だけで使う。
   */
  toggleObsStreaming() {
    if (this.state.streamingStatus === EStreamingState.Offline) {
      const shouldConfirm = this.settingsService.state.General.WarnBeforeStartingStream;
      const confirmText = $t('streaming.startStreamingConfirm');

      if (shouldConfirm && !confirm(confirmText)) return;

      this.powerSaveId = remote.powerSaveBlocker.start('prevent-display-sleep');
      const horizontalContext = this.videoSettingsService.contexts.horizontal!;
      try {
        this.streamingStartInProgress = true;
        this.waitingForObsStreamingSignal = true;
        runObsOp('StreamingService', 'startStreaming', () => {
          obs.NodeObs.OBS_service_setVideoInfo(horizontalContext, 'horizontal');
          obs.NodeObs.OBS_service_startStreaming();
          this.subStreamService.syncStart();
        }, {
          data: { action: 'start' },
          fingerprint: ['StreamingService', 'startStreaming', 'obs', 'exception'],
          // 配信開始前の同期例外は OBS の output signal が発火しないため、
          // 呼び出し元でユーザーへ通知できるようにする。
          rethrow: true,
        });
        // 同期例外が出なかった場合でも、その後 OBS からのシグナルが
        // 一度も来ないまま終わる異常系がある。それを検知するために武装する。
        this.armStartWatchdog();
      } catch (e) {
        this.waitingForObsStreamingSignal = false;
        this.streamingStartInProgress = false;
        if (this.powerSaveId) {
          remote.powerSaveBlocker.stop(this.powerSaveId);
          this.powerSaveId = 0;
        }
        void remote.dialog.showMessageBox(remote.getCurrentWindow(), {
          buttons: ['OK'],
          title: $t('streaming.streamingError'),
          type: 'error',
          message: $t('streaming.startFailedError'),
        });
      }
      return;
    }

    if (
      this.state.streamingStatus === EStreamingState.Starting
      || this.state.streamingStatus === EStreamingState.Live
      || this.state.streamingStatus === EStreamingState.Reconnecting
    ) {
      const shouldConfirm = this.settingsService.state.General.WarnBeforeStoppingStream;
      const confirmText = $t('streaming.stopStreamingConfirm');

      if (shouldConfirm && !confirm(confirmText)) return;

      // この分岐に来る時点で何らかのシグナルは既に来ているはずだが、念のため解除する
      this.clearStartWatchdog();

      markObsOp('StreamingService', 'stopStreaming', { action: 'stop' });
      if (this.powerSaveId) {
        remote.powerSaveBlocker.stop(this.powerSaveId);
      }

      try {
        obs.NodeObs.OBS_service_stopStreaming(false);
        this.subStreamService.syncStop();
      } catch (e) {
        SentryReport.error('StreamingService', 'stopStreaming', e, {
          fingerprint: ['StreamingService', 'stopStreaming', 'obs', 'exception'],
        });
        return;
      }

      const keepRecording = this.settingsService.state.General.KeepRecordingWhenStreamStops;
      if (!keepRecording && this.state.recordingStatus === ERecordingState.Recording) {
        this.toggleRecording();
      }

      const keepReplaying = this.settingsService.state.General.KeepReplayBufferStreamStops;
      if (!keepReplaying && this.state.replayBufferStatus === EReplayBufferState.Running) {
        this.stopReplayBuffer();
      }
      return;
    }

    if (this.state.streamingStatus === EStreamingState.Ending) {
      try {
        obs.NodeObs.OBS_service_stopStreaming(true);
      } catch (e) {
        SentryReport.error('StreamingService', 'stopStreaming', e, {
          fingerprint: ['StreamingService', 'stopStreaming', 'obs', 'exception'],
        });
        return;
      }
      return;
    }
  }

  // 最適化ウィンドウの高さを計算する
  private calculateOptimizeWindowSize(settings: OptimizedSettings): number {
    const windowHeader = 6 + 20 + 1;
    const descriptionLabel = 22.4 + 12;
    const useHardwareCheck = 28 + 12;
    const doNotShowCheck = 28 + 12;
    const contentOverhead = 16;
    const modalControls = 8 + 36 + 8;
    const categoryOverhead = 22.4 + 4 + 8 + 8 + 12;
    const lineHeight = 20.8;

    const overhead = windowHeader
      + descriptionLabel
      + useHardwareCheck
      + doNotShowCheck
      + contentOverhead
      + modalControls;

    const numCategories = settings.info.length;
    const numLines = settings.info.reduce((sum, tuple) => sum + tuple[1].length, 0);
    const height = overhead + numCategories * categoryOverhead + numLines * lineHeight;
    return Math.floor(height); // floorしないと死ぬ
  }

  /**
   * ニコニコ生放送用設定最適化を行い、配信を開始する。この際、必要なら最適化ダイアログ表示を行う。
   * @param streamingSetting 番組の情報から得られる最適化の前提となる情報
   * @param mustShowDialog trueなら、設定に変更が必要ない場合や、最適化ダイアログを表示しない接敵のときであっても最適化ダイアログを表示する。
   */
  private async optimizeForNiconicoAndStartStreaming(
    streamingSetting: IStreamingSetting,
    mustShowDialog: boolean,
  ) {
    if (streamingSetting.quality === undefined) {
      SentryReport.error(
        'StreamingService',
        'optimizeForNiconicoAndStartStreaming',
        new Error('StreamingSetting.quality is undefined'),
        { fingerprint: ['StreamingService', 'optimizeForNiconicoAndStartStreaming', 'niconico', 'exception'] },
      );
      return new Promise((resolve) => {
        remote.dialog
          .showMessageBox(remote.getCurrentWindow(), {
            title: $t('streaming.bitrateFetchingError.title'),
            type: 'warning',
            message: $t('streaming.bitrateFetchingError.message'),
            buttons: ['Close'],
          })
          .then(({ response: done }) => resolve(done));
      });
    }
    try {
      const settings = this.settingsService.diffOptimizedSettings({
        bitrate: streamingSetting.quality.bitrate,
        height: streamingSetting.quality.height,
        fps: streamingSetting.quality.fps,
        useHardwareEncoder: this.customizationService.optimizeWithHardwareEncoder,
      });
      if (Object.keys(settings.delta).length > 0 || mustShowDialog || settings.canvasResolutionWarning) {
        if (
          this.customizationService.showOptimizationDialogForNiconico
          || mustShowDialog
          || this.isRecording
          || settings.canvasResolutionWarning
        ) {
          this.windowsService.showWindow({
            componentName: 'OptimizeForNiconico',
            title: $t('streaming.optimizationForNiconico.title'),
            queryParams: settings,
            size: {
              width: 600,
              height: 594, // なぜ {@link this.calculateOptimizeWindowSize()} を使っていない?
            },
          });
        } else {
          this.settingsService.optimizeForNiconico(settings.best);
          this.toggleObsStreaming();
        }
      } else {
        this.toggleObsStreaming();
      }
    } catch (e) {
      // 呼び出し元(toggleStreamingAsync)でも catch するが、二重の安全策としてここでも捕捉し
      // ユーザーに必ずエラーダイアログを表示する。
      SentryReport.error('StreamingService', 'optimizeForNiconicoAndStartStreaming', e, {
        fingerprint: ['StreamingService', 'optimizeForNiconicoAndStartStreaming', 'niconico', 'exception'],
      });
      await remote.dialog.showMessageBox(remote.getCurrentWindow(), {
        buttons: ['OK'],
        title: $t('streaming.streamingError'),
        type: 'error',
        message: $t('streaming.startFailedError'),
      });
    }
  }

  /**
   * @deprecated Use toggleRecording instead
   */
  startRecording() {
    this.toggleRecording();
  }

  /**
   * @deprecated Use toggleRecording instead
   */
  stopRecording() {
    this.toggleRecording();
  }

  toggleRecording() {
    if (this.state.recordingStatus === ERecordingState.Recording) {
      runObsOp('StreamingService', 'stopRecording', () => obs.NodeObs.OBS_service_stopRecording(), {
        fingerprint: ['StreamingService', 'stopRecording', 'obs', 'exception'],
      });
      return;
    }

    if (this.state.recordingStatus === ERecordingState.Offline) {
      if (this.userService.isNiconicoLoggedIn()) {
        const recordingSettings = this.settingsService.getRecordingSettings();
        if (recordingSettings) {
          // send Recording type to Sentry (どれぐらいURL出力が使われているかの比率を調査する)
          SentryReport.message(
            'StreamingService',
            'toggleRecording',
            'Recording / recType:' + recordingSettings.recType,
            {
              level: 'info',
              tags: { recType: recordingSettings.recType },
              extra: { path: recordingSettings.path },
              fingerprint: ['Recording'],
            },
          );
        }
      }

      this.startLocalOutput(EOBSOutputType.Recording, 'startRecording', () => obs.NodeObs.OBS_service_startRecording());
      return;
    }
  }

  private startLocalOutput(type: EOBSOutputType, method: string, start: () => void) {
    try {
      runObsOp('StreamingService', method, start, {
        fingerprint: ['StreamingService', method, 'obs', 'exception'],
        rethrow: true,
      });
    } catch (error) {
      const errorCode = (error as { code?: unknown } | null)?.code;
      const bridgeCode = typeof errorCode === 'string' ? errorCode : undefined;
      // OBS already emits a stop signal when obs_output_start itself fails.
      if (bridgeCode === 'output_start_failed') return;
      const code = bridgeCode === 'bad_path'
        ? obs.EOutputCode.BadPath
        : bridgeCode === 'encoder_create_failed'
          ? obs.EOutputCode.EncoderError
          : bridgeCode?.startsWith('unsupported_')
            ? obs.EOutputCode.Unsupported
            : obs.EOutputCode.Error;
      // Failures before signal connection have no native stop event. Use the
      // same offline/error handling, without displaying potentially secret text.
      this.handleOBSOutputSignal({ type, signal: EOBSOutputSignal.Stop, code, error: '' });
    }
  }

  startReplayBuffer() {
    if (this.state.replayBufferStatus !== EReplayBufferState.Offline) return;

    this.windowsService.closeChildWindow();

    this.startLocalOutput(EOBSOutputType.ReplayBuffer, 'startReplayBuffer', () => obs.NodeObs.OBS_service_startReplayBuffer());
  }

  stopReplayBuffer() {
    if (this.state.replayBufferStatus === EReplayBufferState.Running) {
      runObsOp('StreamingService', 'stopReplayBuffer', () => obs.NodeObs.OBS_service_stopReplayBuffer(false), {
        fingerprint: ['StreamingService', 'stopReplayBuffer(running)', 'obs', 'exception'],
      });
    } else if (this.state.replayBufferStatus === EReplayBufferState.Stopping) {
      runObsOp('StreamingService', 'stopReplayBuffer', () => obs.NodeObs.OBS_service_stopReplayBuffer(true), {
        fingerprint: ['StreamingService', 'stopReplayBuffer(stopping)', 'obs', 'exception'],
      });
    }
  }

  saveReplay() {
    if (this.state.replayBufferStatus === EReplayBufferState.Running) {
      this.SET_REPLAY_BUFFER_STATUS(EReplayBufferState.Saving);
      this.replayBufferStatusChange.next(EReplayBufferState.Saving);
      runObsOp('StreamingService', 'saveReplay', () => obs.NodeObs.OBS_service_processReplayBufferHotkey(), {
        fingerprint: ['StreamingService', 'saveReplay', 'obs', 'exception'],
      });
    }
  }

  get delayEnabled() {
    return this.settingsService.state.Advanced.DelayEnable;
  }

  get delaySeconds() {
    return this.settingsService.state.Advanced.DelaySec;
  }

  get delaySecondsRemaining() {
    if (!this.delayEnabled) return 0;

    if (
      this.state.streamingStatus === EStreamingState.Starting
      || this.state.streamingStatus === EStreamingState.Ending
    ) {
      // luxonのtoSeconds()はミリ秒を含む小数を返すため、そのままだと表示が小数になる。
      // カウントダウン表示として残り秒数を整数に切り上げる(0になるのは遅延時間が経過したときだけ)
      const elapsedTime = DateTime.now().toSeconds() - this.streamingStateChangeTime.toSeconds();
      return Math.max(Math.ceil(this.delaySeconds - elapsedTime), 0);
    }

    return 0;
  }

  /**
   * Gives a formatted time that the streaming output has been in
   * its current state.
   */
  get formattedDurationInCurrentStreamingState() {
    return this.formattedDurationSince(this.streamingStateChangeTime);
  }

  get streamingStateChangeTime() {
    return DateTime.fromISO(this.state.streamingStatusTime);
  }

  private formattedDurationSince(timestamp: DateTime) {
    const duration = DateTime.now().diff(timestamp);
    return duration.shiftTo('hours', 'minutes', 'seconds').toFormat('hh:mm:ss');
  }

  private async logStreamStart() {
    const streamingTrackId = this.usageStatisticsService.generateStreamingTrackID();
    this.SET_STREAMING_TRACK_ID(streamingTrackId);
    await this.actionLog('stream_start', streamingTrackId);
    this.customcastUsageService.startStreaming();
    this.rtvcStateService.startStreaming();
    this.transcriptionService.startStreaming();
    this.nVoiceCharacterUsageService.startStreaming();
  }

  private logStreamEndPromise: Promise<void> | null = null;

  logStreamEnd(): Promise<void> {
    // すでに実行中のPromiseがあればそれを返す（OBSシグナルとshutdownの両方から呼ばれた場合も同じPromiseを待てる）
    if (this.logStreamEndPromise !== null) return this.logStreamEndPromise;
    const streamingTrackId = this.state.streamingTrackId;
    if (!streamingTrackId) return Promise.resolve();
    this.SET_STREAMING_TRACK_ID('');
    this.logStreamEndPromise = this.sendLogStreamEnd(streamingTrackId).finally(() => {
      this.logStreamEndPromise = null;
    });
    return this.logStreamEndPromise;
  }

  private async sendLogStreamEnd(streamingTrackId: string): Promise<void> {
    await this.actionLog('stream_end', streamingTrackId);
    this.customcastUsageService.stopStreaming();
    this.rtvcStateService.stopStreaming();
    this.transcriptionService.stopStreaming();

    await HttpRelation.sendLog(
      this.nicoliveProgramService.state.programID,
      this.usageStatisticsService.uuidService.uuid,
      this.nicoliveProgramStateService.state.httpRelation,
    );
  }

  private actionLog(eventType: 'stream_start' | 'stream_end', streamingTrackId: string): Promise<Response | undefined> {
    const settings = this.settingsService.getStreamEncoderSettings();

    const voicevoxFilter = (src: SynthesizerSelector, value: string) =>
      src === 'voicevox' ? value : '';

    const event: TUsageEvent & Record<string, any> = {
      event: eventType,
      platform: extractPlatform(settings.streamingURL),
      stream_track_id: streamingTrackId,
      content_id: this.nicoliveProgramService.state.programID || null,
      output_mode: settings.outputMode,
      video: {
        base_resolution: settings.baseResolution,
        output_resolution: settings.outputResolution,
        bitrate: settings.bitrate,
        fps: settings.fps,
      },
      audio: {
        bitrate: Number(settings.audio.bitrate),
        sample_rate: settings.audio.sampleRate,
      },
      advanced:
        settings.outputMode === 'Advanced'
          ? {
            rate_control: settings.audio.rateControl ?? 'CBR',
            profile: settings.profile ?? 'main',
          }
          : undefined,
      encoder: {
        encoder_type: settings.encoder as unknown as EncoderFamily,
        preset: settings.preset,
      },
      auto_optimize: {
        enabled: this.customizationService.optimizeForNiconico,
        use_hardware_encoder: this.customizationService.optimizeWithHardwareEncoder,
      },
      yomiage: {
        enabled: this.nicoliveCommentSynthesizerService.enabled,
        pitch: this.nicoliveCommentSynthesizerService.pitch,
        rate: this.nicoliveCommentSynthesizerService.rate,
        volume: this.nicoliveCommentSynthesizerService.volume,
        max_seconds: this.nicoliveCommentSynthesizerService.maxTime,
        engine: {
          normal: this.nicoliveCommentSynthesizerService.normal,
          operator: this.nicoliveCommentSynthesizerService.operator,
          system: this.nicoliveCommentSynthesizerService.system,
        },
        voicevox: {
          normal: voicevoxFilter(
            this.nicoliveCommentSynthesizerService.normal,
            this.nicoliveCommentSynthesizerService.voicevoxNormal?.name ?? '',
          ),
          operator: voicevoxFilter(
            this.nicoliveCommentSynthesizerService.operator,
            this.nicoliveCommentSynthesizerService.voicevoxOperator?.name ?? '',
          ),
          system: voicevoxFilter(
            this.nicoliveCommentSynthesizerService.system,
            this.nicoliveCommentSynthesizerService.voicevoxSystem?.name ?? '',
          ),
        },
        onecomme: {
          used: this.nicoliveProgramStateService.state.onecommeRelation.use,
          removeComment: this.nicoliveProgramStateService.state.onecommeRelation.removeComment,
        },
      },
      compact_mode: {
        auto_compact_mode: this.customizationService.state.autoCompactMode,
        current: this.customizationService.state.compactMode,
      },
      rtvc: eventType === 'stream_end' ? this.rtvcStateService.eventLog : {},
    };

    if (this.subStreamService.state.use) {
      event.substream = {
        url: extractPlatform(this.subStreamService.state.url),
        videoBitrate: this.subStreamService.state.videoBitrate,
        audioBitrate: this.subStreamService.state.audioBitrate,
        videoCodec: this.subStreamService.state.videoCodec,
        audioCodec: this.subStreamService.state.audioCodec,
        sync: this.subStreamService.state.sync,
      };
    }
    if (this.transcriptionService.state.enabled) {
      event.transcription = this.transcriptionService.getActionLog();
    }
    event.soundDetector = this.soundDetectorService.getActionLog();

    if (eventType === 'stream_end') {
      const nvoiceLog = this.nVoiceCharacterUsageService.getActionLog();
      if (nvoiceLog.used) {
        event.nvoiceCharacter = nvoiceLog;
      }
    }

    return this.usageStatisticsService.recordEvent(event);
  }

  private outputErrorOpen = false;

  private reconnectStartedAt: number | null = null;
  private reconnectCount = 0;

  private armStartWatchdog(): void {
    this.clearStartWatchdog();
    this.startWatchdogTimer = setTimeout(() => {
      this.startWatchdogTimer = null;
      this.handleStartWatchdogTimeout();
    }, StreamingService.START_WATCHDOG_MS);
  }

  private clearStartWatchdog(): void {
    if (this.startWatchdogTimer !== null) {
      clearTimeout(this.startWatchdogTimer);
      this.startWatchdogTimer = null;
    }
  }

  /**
   * OBS_service_startStreaming() を呼んだにもかかわらず、一定時間シグナルが
   * 一度も来なかった場合の処理。配信ボタンが「番組取得中」から無反応に
   * 配信開始前へ戻るだけでダイアログも報告も出ない、という完全な沈黙を解消する。
   */
  private handleStartWatchdogTimeout(): void {
    if (this.powerSaveId) {
      remote.powerSaveBlocker.stop(this.powerSaveId);
      this.powerSaveId = 0;
    }
    // シグナルが一度も来ないままなので、多重呼び出しガード用のフラグも
    // ここで解除しないと再試行時に toggleStreamingAsync() の入口で弾かれてしまう。
    this.waitingForObsStreamingSignal = false;
    this.streamingStartInProgress = false;

    const snapshot = this.captureStreamSettingsSnapshot();
    recordStreamStartFailure(snapshot);
    const failure = getStreamStartFailure();
    const attempts = failure?.attempts ?? 1;

    Sentry.addBreadcrumb({
      category: 'streaming',
      message: 'startWatchdog.timeout',
      level: 'warning',
      data: { attempts },
    });
    SentryReport.message(
      'StreamingService',
      'handleStartWatchdogTimeout',
      'Stream start produced no OBS output signal',
      {
        level: 'warning',
        fingerprint: ['StreamingService', 'startWatchdog', 'noSignal'],
        tags: {
          diagnostic: 'stream-start-no-signal',
          attempts: String(attempts),
        },
        extra: { settings: snapshot, attempts, obsLastOp: getLastObsOp() },
      },
    );

    void remote.dialog
      .showMessageBox(remote.getCurrentWindow(), {
        buttons: [$t('streaming.startNoResponseError.openSettings'), $t('common.close')],
        cancelId: 1,
        title: $t('streaming.startNoResponseError.title'),
        type: 'error',
        message: $t('streaming.startNoResponseError.message'),
      })
      .then(({ response }) => {
        if (response === 0) {
          this.settingsService.showSettings('Output');
        }
      });
  }

  /**
   * 直前に無反応失敗の記録が残っている状態で配信が実際に成功したときに、
   * 失敗時点との設定差分を Sentry へ送る。「何を変更したら配信できるようになったか」を
   * ユーザーを跨いで回収するための仕組み。
   */
  private reportStreamStartRecoveryIfNeeded(): void {
    const failure = getStreamStartFailure();
    if (!failure) return;

    const current = this.captureStreamSettingsSnapshot();
    const changedKeys = summarizeChangedKeys(failure.settings, current);

    SentryReport.message(
      'StreamingService',
      'handleOBSOutputSignal',
      'Stream start recovered after no-signal failure',
      {
        level: 'info',
        fingerprint: ['StreamingService', 'startWatchdog', 'recovered'],
        tags: {
          diagnostic: 'stream-start-recovered',
          changedKeys,
          attempts: String(failure.attempts),
        },
        extra: {
          before: failure.settings,
          after: current,
          elapsedMsSinceFirstFailure: Date.now() - failure.firstAt,
        },
      },
    );

    clearStreamStartFailure();
  }

  /**
   * 配信開始に関わる設定のスナップショットを取る。無反応失敗の前後で差分を取るための
   * ベースラインで、取得自体に失敗した場合(OBS の IPC が死んでいる可能性がある)は
   * null を返す。
   */
  private captureStreamSettingsSnapshot(): IStreamSettingsSnapshot | null {
    try {
      const settings = this.settingsService.getStreamEncoderSettings();
      return {
        platform: extractPlatform(settings.streamingURL),
        outputMode: settings.outputMode,
        video: {
          baseResolution: settings.baseResolution,
          outputResolution: settings.outputResolution,
          bitrate: settings.bitrate,
          fps: settings.fps,
        },
        audio: {
          bitrate: settings.audio.bitrate,
          sampleRate: settings.audio.sampleRate,
        },
        encoder: {
          type: settings.encoder,
          preset: settings.preset,
        },
        autoOptimize: {
          enabled: this.customizationService.optimizeForNiconico,
          useHardwareEncoder: this.customizationService.optimizeWithHardwareEncoder,
        },
      };
    } catch (e) {
      SentryReport.error('StreamingService', 'captureStreamSettingsSnapshot', e, {
        level: 'warning',
        fingerprint: ['StreamingService', 'captureStreamSettingsSnapshot', 'exception'],
      });
      return null;
    }
  }

  private handleOBSOutputSignal(info: IOBSOutputSignalInfo) {
    console.debug('OBS Output signal: ', info);

    const time = new Date().toISOString();
    const outputCodeName = info.code ? (OBS_OUTPUT_CODE_NAMES[info.code] ?? String(info.code)) : '';

    if (info.type === EOBSOutputType.Streaming) {
      const time = new Date().toISOString();

      // シグナルが来た＝フィードバック経路自体は生きている。以降のエラー処理は
      // 既存の仕組み(このメソッド末尾の info.code 処理)に任せてよいので解除する。
      this.clearStartWatchdog();

      if (info.signal === EOBSOutputSignal.Start || info.signal === EOBSOutputSignal.Stop) {
        this.waitingForObsStreamingSignal = false;
        this.streamingStartInProgress = false;
      }

      if (info.signal === EOBSOutputSignal.Start) {
        this.reconnectCount = 0;
        this.reconnectStartedAt = null;
        Sentry.addBreadcrumb({
          category: 'streaming.signal',
          message: 'start',
          level: 'info',
        });
        this.SET_STREAMING_STATUS(EStreamingState.Live, time);
        this.streamingStatusChange.next(EStreamingState.Live);

        this.reportStreamStartRecoveryIfNeeded();

        const recordWhenStreaming = this.settingsService.state.General.RecordWhenStreaming;
        if (recordWhenStreaming && this.state.recordingStatus === ERecordingState.Offline) {
          this.toggleRecording();
        }

        const replayWhenStreaming = this.settingsService.state.General.ReplayBufferWhileStreaming;

        if (replayWhenStreaming && this.state.replayBufferStatus === EReplayBufferState.Offline) {
          this.startReplayBuffer();
        }

        void this.logStreamStart(); // fire-and-forget: シグナルコールバックはawaitできないため
      } else if (info.signal === EOBSOutputSignal.Starting) {
        Sentry.addBreadcrumb({
          category: 'streaming.signal',
          message: 'starting',
          level: 'info',
        });
        this.SET_STREAMING_STATUS(EStreamingState.Starting, time);
        this.streamingStatusChange.next(EStreamingState.Starting);
      } else if (info.signal === EOBSOutputSignal.Stop) {
        Sentry.addBreadcrumb({
          category: 'streaming.signal',
          message: 'stop',
          level: 'info',
          data: { code: info.code, outputCode: outputCodeName, error: info.error },
        });
        this.SET_STREAMING_STATUS(EStreamingState.Offline, time);
        this.streamingStatusChange.next(EStreamingState.Offline);
      } else if (info.signal === EOBSOutputSignal.Stopping) {
        Sentry.addBreadcrumb({
          category: 'streaming.signal',
          message: 'stopping',
          level: 'info',
        });
        this.SET_STREAMING_STATUS(EStreamingState.Ending, time);
        this.streamingStatusChange.next(EStreamingState.Ending);
        void this.logStreamEnd(); // fire-and-forget: シグナルコールバックはawaitできないため
      } else if (info.signal === EOBSOutputSignal.Reconnect) {
        this.reconnectStartedAt = Date.now();
        this.reconnectCount++;
        this.SET_STREAMING_STATUS(EStreamingState.Reconnecting);
        this.streamingStatusChange.next(EStreamingState.Reconnecting);
        Sentry.addBreadcrumb({
          category: 'streaming.signal',
          message: 'reconnect',
          level: 'warning',
          data: { code: info.code, outputCode: outputCodeName, error: info.error, reconnectCount: this.reconnectCount },
        });
      } else if (info.signal === EOBSOutputSignal.ReconnectSuccess) {
        const durationMs =
          this.reconnectStartedAt != null ? Date.now() - this.reconnectStartedAt : -1;
        this.reconnectStartedAt = null;
        this.SET_STREAMING_STATUS(EStreamingState.Live);
        this.streamingStatusChange.next(EStreamingState.Live);
        Sentry.addBreadcrumb({
          category: 'streaming.signal',
          message: 'reconnect_success',
          level: 'info',
          data: { durationMs, reconnectCount: this.reconnectCount },
        });
      }
    } else if (info.type === EOBSOutputType.Recording) {
      const nextState = (
        {
          [EOBSOutputSignal.Start]: ERecordingState.Recording,
          [EOBSOutputSignal.Starting]: ERecordingState.Starting,
          [EOBSOutputSignal.Stop]: ERecordingState.Offline,
          [EOBSOutputSignal.Stopping]: ERecordingState.Stopping,
        } as { [key: string]: ERecordingState }
      )[info.signal];

      if (nextState) {
        this.SET_RECORDING_STATUS(nextState, time);
        this.recordingStatusChange.next(nextState);
      }
    } else if (info.type === EOBSOutputType.ReplayBuffer) {
      const nextState: EReplayBufferState = (
        {
          [EOBSOutputSignal.Start]: EReplayBufferState.Running,
          [EOBSOutputSignal.Stopping]: EReplayBufferState.Stopping,
          [EOBSOutputSignal.Stop]: EReplayBufferState.Offline,
          [EOBSOutputSignal.Wrote]: EReplayBufferState.Running,
          [EOBSOutputSignal.WriteError]: EReplayBufferState.Running,
          [EOBSOutputSignal.Reconnect]: EReplayBufferState.Running,
          [EOBSOutputSignal.ReconnectSuccess]: EReplayBufferState.Running,
        } as { [key: string]: EReplayBufferState }
      )[info.signal];

      if (nextState) {
        this.SET_REPLAY_BUFFER_STATUS(nextState, time);
        this.replayBufferStatusChange.next(nextState);
      }

      if (info.signal === EOBSOutputSignal.Wrote) {
        this.replayBufferFileWrite.next(obs.NodeObs.OBS_service_getLastReplay());
      }
    }

    if (info.code) {
      if (
        info.signal !== EOBSOutputSignal.Reconnect &&
        info.signal !== EOBSOutputSignal.ReconnectSuccess &&
        info.code !== obs.EOutputCode.Disconnected
      ) {
        SentryReport.message('StreamingService', 'handleOBSOutputSignal', `OBS output error code: ${outputCodeName}`, {
          level: 'warning',
          fingerprint: ['StreamingService', 'outputCode'],
          tags: { signal: String(info.signal), outputType: String(info.type), outputCode: outputCodeName },
          extra: { info, reconnectCount: this.reconnectCount },
        });
      }
      if (this.outputErrorOpen) {
        console.warn('Not showing error message because existing window is open.', info);
        return;
      }

      let errorText = '';

      if (info.code === obs.EOutputCode.BadPath) {
        errorText = $t('streaming.badPathError');
      } else if (info.code === obs.EOutputCode.ConnectFailed) {
        errorText = $t('streaming.connectFailedError');
      } else if (info.code === obs.EOutputCode.Disconnected) {
        errorText = $t('streaming.disconnectedError');
      } else if (info.code === obs.EOutputCode.InvalidStream) {
        errorText = $t('streaming.invalidStreamError');
      } else if (info.code === obs.EOutputCode.NoSpace) {
        errorText = $t('streaming.noSpaceError');
      } else if (info.code === obs.EOutputCode.Unsupported) {
        errorText = $t('streaming.unsupportedError');
      } else if (info.code === obs.EOutputCode.OutdatedDriver) {
        errorText = $t('streaming.outdatedDriverError');
      } else if (info.code === obs.EOutputCode.EncoderError) {
        // OBS は録画時のディスク容量不足を NoSpace ではなく EncoderError として
        // 返すことがあるが、EncoderError自体が容量不足以外の原因で発生することも
        // あるため、録画/リプレイ出力で空き容量が少ない場合は両方の可能性を案内する
        const isRecordingLike =
          info.type === EOBSOutputType.Recording || info.type === EOBSOutputType.ReplayBuffer;
        errorText =
          isRecordingLike && this.settingsService.isRecordingDiskSpaceLow()
            ? $t('streaming.encoderErrorLowDiskSpace')
            : $t('streaming.encoderError');
      } else {
        // obs.EOutputCode.Error
        // -4 is used for generic unknown messages in OBS. Both -4 and any other code
        // we don't recognize should fall into this branch and show a generic error.
        errorText = $t('streaming.error') + info.error;
      }

      const title = {
        [EOBSOutputType.Streaming]: $t('streaming.streamingError'),
        [EOBSOutputType.Recording]: $t('streaming.recordingError'),
        [EOBSOutputType.ReplayBuffer]: $t('streaming.replayBufferError'),
      }[info.type];

      this.outputErrorOpen = true;
      (async () => {
        try {
          await remote.dialog.showMessageBox(Utils.getMainWindow(), {
            buttons: ['OK'],
            title,
            type: 'error',
            message: errorText,
          });
        } finally {
          this.outputErrorOpen = false;
        }
      })();
    }
  }

  @mutation()
  private SET_PROGRAM_FETCHING(status: boolean) {
    this.state.programFetching = status;
  }

  @mutation()
  private SET_STREAMING_STATUS(status: EStreamingState, time?: string) {
    this.state.streamingStatus = status;
    if (time) this.state.streamingStatusTime = time;
  }

  @mutation()
  private SET_RECORDING_STATUS(status: ERecordingState, time: string) {
    this.state.recordingStatus = status;
    this.state.recordingStatusTime = time;
  }

  @mutation()
  private SET_REPLAY_BUFFER_STATUS(status: EReplayBufferState, time?: string) {
    this.state.replayBufferStatus = status;
    if (time) this.state.replayBufferStatusTime = time;
  }

  @mutation()
  private SET_STREAMING_TRACK_ID(id: string) {
    this.state.streamingTrackId = id;
  }
}
