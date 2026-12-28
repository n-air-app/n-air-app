import { promises as fs } from 'node:fs';
import { join } from 'node:path';

import * as remote from '@electron/remote';
import * as Sentry from '@sentry/vue';
import { openInputAudioCapture } from 'obs/source-facade';
import {
  BehaviorSubject,
  filter,
  map,
  merge,
  scan,
  Subject,
  Subscription,
  tap,
  timer,
} from 'rxjs';
import type { AppService } from 'services/app';
import { $t } from 'services/i18n';
import { sendLogGif } from 'services/nicolive-program/nicolive-logger';
import { NicoliveProgramService } from 'services/nicolive-program/nicolive-program';
import type { Source, SourcesService } from 'services/sources';
import { TranscriptionLog } from 'services/usage-statistics';
import Utils from 'services/utils';
import { SentryReport } from 'util/sentry-report';

import { Inject, mutation, PersistentStatefulService } from '../core';

import { CommentColor, CommentFont, CommentPosition, CommentSize } from './CommentModifier';
import { filterNoiseText } from './filterNoiseText';
import { SpeechClient } from './SpeechClient';
import { DEFAULT_SPEECH_MODEL, ModelStatus, SpeechModels } from './SpeechModels';
import { TranscriptionSourceService } from './transcription-source';
import { TranscriptionSourceUsageService } from './transcription-source-usage';

export { DEFAULT_SPEECH_MODEL, ModelStatus };

export const DEFAULT_TRANSCRIPTION_AUDIO_SOURCE = 'speech-default';

export interface ITranscriptionServiceState {
  enabled?: boolean;
  speechModelName: string;
  preferGpu: boolean;
  audioSourceId: string | null;
  /** Read only for migration from the old Windows endpoint setting. */
  audioDeviceId: string | null;
  commentEnabled: boolean;
  commentPosition: CommentPosition;
  commentSize: CommentSize;
  commentFont: CommentFont;
  commentColor: CommentColor;
  commentPostDelay: number; // in milliseconds
  commentVposOffset: number; // in milliseconds
  textFileEnabled?: boolean;
  textFilePath?: string;
  textFileMaxLine: number;
  textFileLineTimeToLive: number; // in milliseconds
}

export type TimestampedText = {
  text: string;
  timestamp: number;
};

export interface TranscriptionAudioSource {
  id: string;
  name: string;
}

export function modelStatusToString(status: ModelStatus): string {
  switch (status.state) {
    case 'downloading':
      return `${status.progress ?? 0}%`;
    case 'download_error':
      return `${$t('settings.transcription.modelStatus.download_error')}: ${
        status.error_message ?? ''
      }`;
    default:
      return $t(`settings.transcription.modelStatus.${status.state}`);
  }
}

export function defaultTextFilePath() {
  const tempDir = remote.app.getPath('temp');
  return join(tempDir, 'transcription.txt');
}

export type ActiveStatus =
  | 'active'
  | 'disabled'
  | 'engineLaunchError'
  | 'engineError'
  | 'microphoneCaptureError'
  | 'noAudioDevice'
  | 'noModelDownloaded'
  | 'noSpeechModel'
  | 'modelLoadError'
  | 'muted';

export class TranscriptionService extends PersistentStatefulService<ITranscriptionServiceState> {
  @Inject() transcriptionSourceUsageService: TranscriptionSourceUsageService;
  @Inject() transcriptionSourceService: TranscriptionSourceService;
  @Inject() appService: AppService;
  @Inject() sourcesService: SourcesService;
  @Inject() nicoliveProgramService: NicoliveProgramService;

  static defaultState: ITranscriptionServiceState = {
    speechModelName: DEFAULT_SPEECH_MODEL,
    preferGpu: false,
    audioSourceId: DEFAULT_TRANSCRIPTION_AUDIO_SOURCE,
    audioDeviceId: null,
    commentEnabled: false,
    commentPosition: 'shita',
    commentFont: 'gothic',
    commentSize: 'medium',
    commentColor: 'white',
    commentPostDelay: 0,
    commentVposOffset: 0,
    textFileEnabled: true,
    textFileMaxLine: 2,
    textFileLineTimeToLive: 5 * 1000, // 5 seconds
  };

  private speechCliPath: string;
  private modelBasePath: string;
  private modelsManager: SpeechModels;
  private activeSourceId?: string;
  private shuttingDown = false;
  private sourceSubscriptions = new Subscription();
  private downloadControllers: Map<string, AbortController> = new Map();
  private rawTextSubject$ = new Subject<string>();
  private textSubject$ = new Subject<TimestampedText>();
  private partialSubject$ = new Subject<string>();
  private removeLineSubject$ = new Subject<void>();
  private initializeTextSubject$ = new Subject<void>();
  private linesSubject$ = new BehaviorSubject<{ texts: string[]; partial: string }>({
    texts: [],
    partial: '',
  });
  private modelsStatusSubject$ = new BehaviorSubject<Dictionary<ModelStatus>>({});
  private activeStatusSubject$ = new BehaviorSubject<ActiveStatus>('disabled');
  private engineError$ = new BehaviorSubject<'launchError' | 'error' | 'microphone' | null>(null);
  private updateActiveness$ = new Subject<void>();
  private audioSourceList$ = new BehaviorSubject<TranscriptionAudioSource[]>([]);
  audioSources$ = this.audioSourceList$.asObservable();

  getSpeechModels() {
    return this.modelsManager?.models ?? [];
  }

  getSpeechVersion(): string | null {
    return this.modelsManager?.version ?? null;
  }

  text$ = this.textSubject$.asObservable();
  partial$ = this.partialSubject$.asObservable();
  lines$ = this.linesSubject$.asObservable();
  modelsStatus$ = this.modelsStatusSubject$.asObservable();
  modelsStatus() {
    return this.modelsStatusSubject$.value;
  }
  activeStatus$ = this.activeStatusSubject$.asObservable();
  activeStatus(): ActiveStatus {
    return this.activeStatusSubject$.value;
  }

  hasAnyDownloadedModel(): boolean {
    return this.getSpeechModels().some((model) => !model.blocked && model.status.state === 'downloaded');
  }

  init() {
    if (!Utils.isMainWindow()) return;
    super.init();

    this.speechCliPath = join(remote.app.isPackaged ? process.resourcesPath : join(remote.app.getAppPath(), '.local'), 'speech', 'speech.exe');
    this.modelBasePath = join(remote.app.getPath('userData'), 'speech-models');
    this.modelsManager = new SpeechModels(this.speechCliPath, this.modelBasePath);
    void this.modelsManager.load().then(() => {
      const models = this.getSpeechModels();
      this.modelsStatusSubject$.next(Object.fromEntries(models.map((model) => [model.name, model.status])));
      this.engineError$.next(models.length ? null : 'launchError');
      this.updateActiveness$.next();
    }).catch(() => this.engineError$.next('launchError'));

    // partial または text が飛んできた時刻を記憶し、text が飛んできたタイミングで { text, timestamp } を textSubject$ に流す
    // partial が連続している場合は、最初の partial の時刻を記憶する
    // text が連続している場合は、それぞれ個別の text として扱う
    merge(
      this.rawTextSubject$.pipe(map((text) => ({ type: 'text' as const, payload: text }))),
      this.partialSubject$.pipe(map((partial) => ({ type: 'partial' as const, payload: partial }))),
    )
      .pipe(
        scan(
          (
            acc: { partialTimestamp: number | null; text: TimestampedText | null },
            action,
          ): { partialTimestamp: number | null; text: TimestampedText | null } => {
            const now = Date.now();
            if (action.type === 'text') {
              const timestamp = (acc.partialTimestamp ?? now) + this.state.commentVposOffset;
              return { partialTimestamp: null, text: action.payload ? { text: action.payload, timestamp } : null };
            } else {
              // partial
              if (!action.payload) return { partialTimestamp: null, text: null };
              if (acc.partialTimestamp) {
                return { ...acc, text: null };
              } else {
                return { ...acc, partialTimestamp: now, text: null };
              }
            }
          },
          { partialTimestamp: null, text: null },
        ),
        filter((acc): acc is { partialTimestamp: number | null; text: TimestampedText } => acc.text !== null),
        map((acc) => acc.text),
      )
      .subscribe(this.textSubject$);

    // テキストファイルのパスを固定する
    this.setTextFilePath(defaultTextFilePath());

    // enable 状態を監視して、状態が変わったら activate する
    merge(
      this.updateActiveness$,
      this.engineError$,
    ).pipe(
      map((): ActiveStatus => {
        if (this.shuttingDown || !this.state.enabled) return 'disabled';

        const source = this.selectedAudioSource;
        if (!source && !this.usesDefaultMicrophone) return 'noAudioDevice';

        const engineError = this.engineError$.value;
        if (engineError === 'launchError') return 'engineLaunchError';
        if (engineError === 'error') return 'engineError';

        if (engineError === 'microphone') return 'microphoneCaptureError';

        const model = this.getSpeechModels().find((item) => item.name === this.state.speechModelName);
        if (model?.blocked) return 'noSpeechModel';
        const modelStatus = this.modelsManager.status(this.state.speechModelName);
        if (modelStatus.state === 'load_error') return 'modelLoadError';
        if (modelStatus.state !== 'downloaded') {
          // 選択中のモデルがダウンロードされていない場合のみ、他のモデルの存在をチェック
          if (!this.hasAnyDownloadedModel()) return 'noModelDownloaded';
          return 'noSpeechModel';
        }

        if (source?.muted) return 'muted';

        return 'active';
      }),
      tap((status) => {
        console.log('TranscriptionService activeStatus:', status);
      }),
    )
      .subscribe(this.activeStatusSubject$);

    this.activeStatusSubject$
      .pipe(
        map((status) => {
          if (status === 'active' && this.subscription && this.activeSourceId !== this.state.audioSourceId) {
            this.deactivate();
          }
          const actual = !!this.subscription;
          const next = status === 'active';
          return actual !== next ? next : null;
        }),
        filter((next) => next !== null),
      )
      .subscribe((enabled) => {
        Sentry.addBreadcrumb({
          category: 'transcription',
          message: `TranscriptionService ${
            enabled ? 'activating' : 'deactivating'
          } due to activeStatus change`,
        });
        if (enabled) {
          this.activate();
        } else {
          this.deactivate();
        }
      });

    this.initTextFileWriter();

    // Do not migrate or start on a partially loaded scene collection.
    this.sourceSubscriptions.add(this.store.watch(
      () => this.appService.state.loading,
      () => this.refreshAudioSources(),
    ));
    this.sourceSubscriptions.add(merge(
      this.sourcesService.sourceAdded,
      this.sourcesService.sourceUpdated,
      this.sourcesService.sourceRemoved,
    ).pipe(filter((source) => isMicrophoneSource(source)))
      .subscribe(() => this.refreshAudioSources()));
    this.refreshAudioSources();
  }

  getActionLog(): TranscriptionLog {
    const state = this.state;
    return {
      enabled: true,
      speechModelName: state.speechModelName,
      commentEnabled: state.commentEnabled,
      commentColor: state.commentColor,
      commentSize: state.commentSize,
      commentPosition: state.commentPosition,
      commentFont: state.commentFont,
      commentPostDelay: state.commentPostDelay,
      commentVposOffset: state.commentVposOffset,
      textFileMaxLine: state.textFileMaxLine,
      textFileLineTimeToLive: state.textFileLineTimeToLive,
      transcriptionSourceUsed:
        this.transcriptionSourceUsageService?.state.existsInActiveScene || false,
    };
  }

  initializeText() {
    this.initializeTextSubject$.next();
  }

  startStreaming() {
    this.transcriptionSourceUsageService?.startStreaming();
  }

  stopStreaming() {
    this.transcriptionSourceUsageService?.stopStreaming();
  }

  /**
   * テキスト行削除用のタイマーを開始し、subscriptions配列に追加する
   */
  private startRemoveLineTimer() {
    const ttl = this.state.textFileLineTimeToLive;
    if (ttl > 0) {
      const sub = timer(ttl).subscribe(() => {
        this.removeLineSubject$.next();
        // 完了したsubscriptionを配列から削除
        const index = this.timerSubscriptions.indexOf(sub);
        if (index !== -1) {
          this.timerSubscriptions.splice(index, 1);
        }
      });
      this.timerSubscriptions.push(sub);
    }
  }

  /**
   * 最も古いタイマーをキャンセルする（行数上限で押し出される場合に使用）
   */
  private cancelOldestTimer() {
    const oldestTimer = this.timerSubscriptions.shift();
    if (oldestTimer && !oldestTimer.closed) {
      oldestTimer.unsubscribe();
    }
  }

  /**
   * すべてのタイマーをクリーンアップする
   */
  private clearAllTimers() {
    this.timerSubscriptions.forEach((sub) => {
      if (!sub.closed) {
        sub.unsubscribe();
      }
    });
    this.timerSubscriptions = [];
  }

  initTextFileWriter() {
    // 確定テキストが追加されるたびに、一定時間後に先頭行を削除するタイマーを開始する
    this.textSubject$.subscribe(() => {
      this.startRemoveLineTimer();
    });

    // linesSubject$ を更新するストリーム
    merge(
      this.partialSubject$.pipe(map((partial) => ({ type: 'partial' as const, payload: partial }))),
      this.textSubject$.pipe(map((text) => ({ type: 'text' as const, payload: text.text }))),
      this.removeLineSubject$.pipe(map(() => ({ type: 'remove_line' as const }))),
      this.initializeTextSubject$.pipe(map(() => ({ type: 'initialize' as const }))),
    )
      .pipe(
        scan((acc, action) => {
          switch (action.type) {
            case 'partial':
              if (action.payload === '') {
                return { ...acc, partial: '' }; // Clear partial if empty
              }
              return { ...acc, partial: `${action.payload}...` };
            case 'text': {
              const newTexts = [...acc.texts, action.payload];
              if (newTexts.length > this.state.textFileMaxLine) {
                newTexts.shift();
                // 行数上限で押し出される行に対応するタイマーをキャンセル
                this.cancelOldestTimer();
              }
              return { texts: newTexts, partial: '' };
            }
            case 'remove_line': {
              const newTexts = [...acc.texts];
              if (!newTexts.length) {
                return acc; // No lines to remove
              }
              newTexts.shift();
              return { ...acc, texts: newTexts };
            }
            case 'initialize': {
              return { texts: [$t('settings.transcription.placeholder')], partial: '' };
            }
          }
        }, this.linesSubject$.getValue()),
        tap((lines) => {
          if (this.state.textFileEnabled && this.getTextFilePath()) {
            const allLines = [...lines.texts];
            if (lines.partial) {
              allLines.push(lines.partial);
            }
            const content = allLines.slice(-this.state.textFileMaxLine).join('\n');
            fs.writeFile(this.getTextFilePath(), content, 'utf-8').catch((err) => {
              console.error('Failed to write transcription file:', err);
              this.setTextFileEnabled(false);
            });
          }
        }),
      )
      .subscribe(this.linesSubject$);

    // ストリームが閉じたとき（非アクティブになったとき）にテキストファイルを空にする
    this.activeStatus$
      .pipe(
        filter((isActive) => !isActive), // 非アクティブになったときのみ
      )
      .subscribe(async () => {
        if (this.getTextFilePath()) {
          try {
            const stats = await fs.stat(this.getTextFilePath());
            if (stats.size > 0) {
              await fs.writeFile(this.getTextFilePath(), '', 'utf-8');
            }
          } catch (err) {
            if (err instanceof Error && 'code' in err && err.code !== 'ENOENT') {
              console.error('Failed to clear transcription file:', err);
            }
          }
        }
        // linesSubject$ もクリアする
        this.linesSubject$.next({ texts: [], partial: '' });
      });
  }

  shutdown() {
    this.shuttingDown = true;
    this.sourceSubscriptions.unsubscribe();
    for (const controller of this.downloadControllers.values()) controller.abort();
    this.deactivate();
    this.updateActiveness$.next();
  }

  private subscription: Subscription | null = null;
  private timerSubscriptions: Subscription[] = [];

  private get usesDefaultMicrophone(): boolean {
    const { audioSourceId, audioDeviceId } = this.state;
    return audioSourceId === DEFAULT_TRANSCRIPTION_AUDIO_SOURCE && (!audioDeviceId || audioDeviceId === 'default');
  }

  private get selectedAudioSource(): Source | undefined {
    const { audioSourceId } = this.state;
    if (this.shuttingDown || !audioSourceId || audioSourceId === DEFAULT_TRANSCRIPTION_AUDIO_SOURCE || this.appService.state.loading) return;
    const source = this.sourcesService.getSource(audioSourceId);
    if (source?.audio && isMicrophoneSource(source)) return source;
  }

  private activate() {
    if (!Utils.isMainWindow() || this.subscription || this.activeStatus() !== 'active') return;
    const source = this.selectedAudioSource;
    if ((!source && !this.usesDefaultMicrophone) || source?.muted) return;
    this.activeSourceId = source?.sourceId ?? DEFAULT_TRANSCRIPTION_AUDIO_SOURCE;
    const device = this.state.preferGpu ? 'auto' : 'cpu';
    const client = new SpeechClient(this.speechCliPath, this.state.speechModelName, this.modelBasePath, source ? () => {
      // spawn is asynchronous; revalidate the selection before opening anything.
      const selected = this.selectedAudioSource;
      if (selected?.sourceId !== source.sourceId || selected.muted) throw new Error('OBS microphone selection is no longer available');
      return openInputAudioCapture(selected.getObsInput());
    } : undefined, device);
    const subscription = new Subscription();
    this.subscription = subscription;
    subscription.add(client.startTranscription().subscribe({
      next: (message) => {
        if ('text' in message) {
          const text = filterNoiseText(message.text);
          this.rawTextSubject$.next(text);
          if (!text) this.partialSubject$.next('');
        } else if ('partial' in message) {
          this.partialSubject$.next(filterNoiseText(message.partial));
        } else if ('microphoneError' in message) {
          this.engineError$.next('microphone');
        } else {
          this.engineError$.next(message.processExited.startsWith('Launch error:') ? 'launchError' : 'error');
        }
      },
      error: (err) => {
        SentryReport.error('TranscriptionService', 'startTranscription', err, {
          tags: { speechModelName: this.state.speechModelName },
        });
        this.engineError$.next('error');
      },
    }));
  }

  private deactivate() {
    this.activeSourceId = undefined;
    if (this.subscription) {
      this.subscription.unsubscribe();
      this.subscription = null;
    }
    this.partialSubject$.next('');
    // タイマーのクリーンアップ
    this.clearAllTimers();
  }

  setEnabled(enabled: boolean) {
    if (this.state.enabled === enabled) {
      return;
    }
    Sentry.addBreadcrumb({
      category: 'transcription',
      message: `TranscriptionService ${enabled ? 'enabled' : 'disabled'}`,
    });
    if (enabled) {
      this.engineError$.next(this.getSpeechModels().length ? null : 'launchError');
    }
    this.setState({ enabled });
  }

  private refreshAudioSources() {
    if (this.shuttingDown) return;
    const loading = this.appService.state.loading;
    const sources = loading ? [] : this.sourcesService.getSources().filter(isMicrophoneSource);
    const list = sources.filter(({ audio }) => audio).map(({ sourceId, name }) => ({ id: sourceId, name }));
    const previous = this.audioSourceList$.value;
    if (list.length !== previous.length || list.some(({ id, name }, i) => id !== previous[i].id || name !== previous[i].name)) {
      this.audioSourceList$.next(list);
    }

    const legacyId = this.state.audioDeviceId;
    if (!loading && legacyId != null) {
      let audioSourceId = this.state.audioSourceId;
      if (audioSourceId == null || audioSourceId === DEFAULT_TRANSCRIPTION_AUDIO_SOURCE) {
        audioSourceId = DEFAULT_TRANSCRIPTION_AUDIO_SOURCE;
        if (legacyId && legacyId !== 'default') {
          audioSourceId = null; // Never substitute a different microphone for an explicit device.
          try {
            const matches = sources.filter((source) => source.type === 'wasapi_input_capture'
              && source.getSettings().device_id === legacyId);
            if (matches.length === 1 && matches[0].audio) audioSourceId = matches[0].sourceId;
          } catch {
            // If any endpoint could not be checked, uniqueness is not established.
          }
        }
      }
      // Consume even an unresolved legacy value; future source changes must not auto-select it.
      this.setState({ audioSourceId, audioDeviceId: null });
    } else {
      this.updateActiveness$.next();
    }
  }

  getAudioSourceList(): TranscriptionAudioSource[] {
    return this.audioSourceList$.value;
  }

  setAudioSourceId(audioSourceId: string) {
    if (audioSourceId !== DEFAULT_TRANSCRIPTION_AUDIO_SOURCE && !this.audioSourceList$.value.some(({ id }) => id === audioSourceId)) return;
    if (audioSourceId === this.state.audioSourceId && this.state.audioDeviceId == null) return;
    const retry = this.engineError$.value != null && this.getSpeechModels().length > 0;
    this.setState({ audioSourceId, audioDeviceId: null });
    if (retry) this.engineError$.next(null);
  }

  setTextFileEnabled(textFileEnabled: boolean) {
    textFileEnabled = textFileEnabled ?? false;
    if (!!this.state.textFileEnabled === textFileEnabled) {
      return;
    }
    this.setState({ textFileEnabled });
  }
  getTextFilePath(): string {
    return this.state.textFilePath ?? '';
  }
  setTextFilePath(textFilePath: string) {
    this.setState({ textFilePath });
  }
  setTextFileMaxLine(textFileMaxLine: number) {
    this.setState({ textFileMaxLine });
    this.transcriptionSourceService.updateTranscriptionLines();
  }
  setTextFileLineTimeToLive(textFileLineTimeToLive: number) {
    if (textFileLineTimeToLive < 0) {
      textFileLineTimeToLive = 0;
    }
    this.setState({ textFileLineTimeToLive });
  }

  async startDownloadModel(modelName: string) {
    if (this.downloadControllers.size || !this.getSpeechModels().some((model) => model.name === modelName && !model.blocked)) return;
    const controller = new AbortController();
    this.downloadControllers.set(modelName, controller);
    this.setModelStatus(modelName, { state: 'downloading' });
    try {
      await this.modelsManager.pull(modelName, controller.signal, (progress) => {
        this.setModelStatus(modelName, { state: 'downloading', progress });
      });
      this.setModelStatus(modelName, { state: 'downloaded' });
    } catch (error) {
      this.setModelStatus(modelName, controller.signal.aborted
        ? { state: 'cancelled' }
        : { state: 'download_error', error_message: String(error) });
    } finally {
      this.downloadControllers.delete(modelName);
    }
  }

  async deleteModel(modelName: string): Promise<boolean> {
    const previous = this.modelsManager.status(modelName);
    if (previous.state !== 'downloaded' && previous.state !== 'load_error') return false;
    this.setModelStatus(modelName, { state: 'not_downloaded' });
    try {
      await this.modelsManager.remove(modelName);
      return true;
    } catch {
      this.setModelStatus(modelName, previous);
      return false;
    }
  }

  cancelDownloadModel(modelName: string): boolean {
    const controller = this.downloadControllers.get(modelName);
    controller?.abort();
    return !!controller;
  }

  private setModelStatus(modelName: string, status: ModelStatus) {
    this.modelsManager.setStatus(modelName, status);
    this.modelsStatusSubject$.next({
      ...this.modelsStatusSubject$.getValue(),
      [modelName]: status,
    });
    this.updateActiveness$.next();
  }

  setModelName(modelName: string | null) {
    const name = modelName || DEFAULT_SPEECH_MODEL;
    if (this.state.speechModelName === name || !this.getSpeechModels().some((model) => model.name === name)) return;
    this.deactivate();
    this.setState({ speechModelName: name });
    this.engineError$.next(null);
  }

  setPreferGpu(preferGpu: boolean) {
    if (this.state.preferGpu === preferGpu) return;
    this.deactivate();
    this.setState({ preferGpu });
    this.engineError$.next(null);
  }

  setCommentEnabled(commentEnabled: boolean) {
    this.setState({ commentEnabled });
    const programID = this.nicoliveProgramService.state.programID;
    if (programID) {
      sendLogGif('transcription_setting', programID, { commentEnabled });
    }
  }

  setCommentPostDelay(commentPostDelay: number) {
    this.setState({ commentPostDelay });
  }

  setCommentVposOffset(commentVposOffset: number) {
    this.setState({ commentVposOffset });
  }

  setCommentPosition(commentPosition: CommentPosition) {
    this.setState({ commentPosition });
  }

  setCommentSize(commentSize: CommentSize) {
    this.setState({ commentSize });
  }

  setCommentFont(commentFont: CommentFont) {
    this.setState({ commentFont });
  }

  setCommentColor(commentColor: CommentColor) {
    this.setState({ commentColor });
  }

  private setState(newState: Partial<ITranscriptionServiceState>) {
    newState = Object.assign({}, this.state, newState);
    this.SET_SETTINGS(newState);
    this.updateActiveness$.next();
  }

  @mutation()
  private SET_SETTINGS(settingsPatch: Partial<ITranscriptionServiceState>) {
    this.state = Object.assign({}, this.state, settingsPatch);
  }
}

function isMicrophoneSource(source: { type: string }): boolean {
  return source.type === 'wasapi_input_capture' || source.type === 'nair-rtvc-source';
}
