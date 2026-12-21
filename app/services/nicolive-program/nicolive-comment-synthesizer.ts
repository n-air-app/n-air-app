import { join } from 'node:path';

import * as remote from '@electron/remote';
import { debounceTime, Subject, Subscription } from 'rxjs';
import { InitAfter, Inject } from 'services/core';
import { mutation, StatefulService } from 'services/core/stateful-service';
import { NVoiceCharacterService } from 'services/nvoice-character';
import { SoundDetectorService } from 'services/sound-detector';
import { UserService } from 'services/user';
import { QueueRunner, QueueRunnerState } from 'util/QueueRunner';

import { AddComponent } from './ChatMessage/ChatComponentType';
import { getDisplayText } from './ChatMessage/displaytext';
import { NVoiceClientService } from './n-voice-client';
import { NicoliveProgramService } from './nicolive-program';
import { ParaphraseDictionary } from './ParaphraseDictionary';
import { PhonemeServer } from './PhonemeServer';
import { defaultIrodoriSettings, IrodoriSettings, IrodoriSynthesizer } from './speech/IrodoriSynthesizer';
import { IRODORI_MODELS, type IrodoriModelId, IrodoriModels } from './speech/IrodoriWorker';
import { ISpeechSynthesizer } from './speech/ISpeechSynthesizer';
import { NVoiceSynthesizer } from './speech/NVoiceSynthesizer';
import { VoicevoxSynthesizer } from './speech/VoicevoxSynthesizer';
import { WebSpeechSynthesizer } from './speech/WebSpeechSynthesizer';
import { NicoliveProgramStateService, SynthesizerId, SynthesizerSelector } from './state';
import { WrappedChat, WrappedMessage } from './WrappedChat';

export interface VoicevoxParam {
  id: string;
  name: string;
}

export type Speech = {
  text: string;
  synthesizer: SynthesizerId;
  rate: number; // 速度
  webSpeech?: {
    pitch?: number; // 声の高さ
  };
  volume?: number;
  nVoice?: {
    maxTime: number;
  };
  voicevox?: VoicevoxParam;
  irodori?: IrodoriSettings;
};

export interface ICommentSynthesizerState {
  enabled: boolean;
  soundDetectorEnabled: boolean;
  queueRunnerState: QueueRunnerState | null;
  pitch: number; // SpeechSynthesisUtterance.pitch; 0.1(lowest) to 2(highest) (default: 1), only for web speech
  rate: number; // SpeechSynthesisUtterence.rate; 0.1(lowest) to 10(highest); default:1
  volume: number; // SpeechSynthesisUtterance.volume; 0.1(lowest) to 1(highest)
  maxTime: number; // nVoice max time in seconds
  selector: {
    normal: SynthesizerSelector;
    operator: SynthesizerSelector;
    system: SynthesizerSelector;
  };
  voicevox: { normal: VoicevoxParam; operator: VoicevoxParam; system: VoicevoxParam };
  irodori: IrodoriSettings;
  irodoriModel: {
    status: 'checking' | 'missing' | 'downloading' | 'ready' | 'removing' | 'removeError' | 'error';
    progress: number;
    downloaded: IrodoriModelId[];
    version?: string | null;
  };
  irodoriError: boolean;
}

@InitAfter('NicoliveProgramStateService')
export class NicoliveCommentSynthesizerService extends StatefulService<ICommentSynthesizerState> {
  @Inject('NicoliveProgramStateService') stateService: NicoliveProgramStateService;
  @Inject() private nicoliveProgramService: NicoliveProgramService;
  @Inject() nVoiceClientService: NVoiceClientService;
  @Inject() nVoiceCharacterService: NVoiceCharacterService;
  @Inject() private userService: UserService;
  @Inject() soundDetectorService: SoundDetectorService;

  static initialState: ICommentSynthesizerState = {
    enabled: true,
    soundDetectorEnabled: false,
    queueRunnerState: null,
    pitch: 1,
    rate: 1,
    volume: 1,
    maxTime: 4,
    selector: {
      normal: 'nVoice',
      operator: 'nVoice',
      system: 'webSpeech',
    },
    voicevox: {
      normal: { id: '', name: '' },
      operator: { id: '', name: '' },
      system: { id: '', name: '' },
    },
    irodori: defaultIrodoriSettings,
    irodoriModel: { status: 'missing', progress: 0, downloaded: [] },
    irodoriError: false,
  };

  // この数すでにキューに溜まっている場合は破棄してから追加する
  NUM_COMMENTS_TO_SKIP = 5 as const;

  // delegate synth
  webSpeech = new WebSpeechSynthesizer();
  nVoice: NVoiceSynthesizer;
  voicevox = new VoicevoxSynthesizer();
  private irodori?: IrodoriSynthesizer;
  private irodoriModels?: IrodoriModels;
  private irodoriModelPath?: string;
  private irodoriCheck?: Promise<void>;
  private irodoriDownload?: AbortController;

  getSynthesizer(id: SynthesizerId): ISpeechSynthesizer | null {
    switch (id) {
      case 'webSpeech':
        return this.webSpeech;
      case 'nVoice':
        return this.nVoice;
      case 'voicevox':
        return this.voicevox;
      case 'irodori':
        this.initIrodori();
        return this.irodori ?? null;
      default:
        return null;
    }
  }

  queue = new QueueRunner();
  get queueLength(): number {
    return this.state.queueRunnerState!.length;
  }
  get queueState(): QueueRunnerState['state'] {
    return this.state.queueRunnerState!.state;
  }
  get queueDisabled(): boolean {
    return this.state.queueRunnerState!.disabled;
  }

  phonemeServer: PhonemeServer;
  private queueStateSubscription: Subscription;

  // キューが完全にアイドル状態（実行中・準備中・待機中すべてなし）になったときに emit する
  // 遷移の瞬間の一時的な偽アイドル状態を避けるため debounceTime(0) を使用している
  private queueBecameIdleSubject = new Subject<void>();
  queueBecameIdle = this.queueBecameIdleSubject.asObservable();

  init(): void {
    const saved = this.stateService.state.speechSynthesizerSettings;
    this.setState({
      ...NicoliveCommentSynthesizerService.initialState,
      ...saved,
      irodori: { ...defaultIrodoriSettings, ...saved?.irodori },
      soundDetectorEnabled: false, // 起動時には毎回false
      queueRunnerState: null, // 起動時にはnull
    });

    // setState() は SET_STATE() も呼ぶため this.state が即時更新される。
    // stateService.updated は外部からの設定変更(例: 別プロセスからの同期)を反映するために subscribe する。
    this.stateService.updated.subscribe({
      next: (persistentState) => {
        const newState = {
          ...NicoliveCommentSynthesizerService.initialState,
          ...persistentState.speechSynthesizerSettings,
          irodori: { ...defaultIrodoriSettings, ...persistentState.speechSynthesizerSettings?.irodori },
          irodoriModel: this.state.irodoriModel,
          irodoriError: this.state.irodoriError,
        };
        this.SET_STATE(newState);
        this.syncSoundDetectorSubscription();
        if (!newState.enabled || !Object.values(newState.selector).includes('irodori')) {
          this.irodori?.close();
        } else if (!this.irodoriModels) {
          void this.refreshIrodoriModel();
        }
      },
    });

    this.queueStateSubscription = this.queue.state$.subscribe((queueRunnerState) => {
      this.setState({ queueRunnerState });
    });

    this.queue.state$.pipe(debounceTime(0)).subscribe(() => {
      if (!this.queue.isRunning) {
        this.queueBecameIdleSubject.next();
      }
    });
    this.nVoice = new NVoiceSynthesizer(this.nVoiceClientService);

    this.phonemeServer = new PhonemeServer({
      onPortAssigned: (port) => {
        this.nVoiceCharacterService.updateSocketIoPort(port);
      },
    });
  }

  private initIrodori() {
    if (this.irodoriModels) return this.irodoriModels;
    const appRoot = remote.app.getAppPath();
    const packaged = remote.app.isPackaged;
    const runtime = packaged ? process.resourcesPath : join(appRoot, '.local');
    const near = packaged ? join(runtime, 'speech-voices', 'near.voice.gguf')
      : join(appRoot, 'assets', 'speech', 'near.voice.gguf');
    const models = new IrodoriModels(join(runtime, 'speech', 'speech.exe'), join(remote.app.getPath('userData'), 'speech-models'));
    this.irodoriModels = models;
    this.irodori = new IrodoriSynthesizer(models, near, (id) => {
      return id === this.state.irodori.model ? this.irodoriModelPath : undefined;
    }, (error) => {
      if (error !== this.state.irodoriError) this.SET_STATE({ ...this.state, irodoriError: error });
    });
    window.addEventListener('unload', () => {
      this.irodoriDownload?.abort();
      this.irodori?.close();
    }, { once: true });
    return models;
  }

  private setIrodoriModel(
    status: ICommentSynthesizerState['irodoriModel']['status'],
    progress = 0,
    downloaded = this.state.irodoriModel.downloaded,
    version = this.state.irodoriModel.version,
  ) {
    this.SET_STATE({ ...this.state, irodoriModel: { status, progress, downloaded, version } });
  }

  private updateIrodoriCatalog(
    { paths, version }: Awaited<ReturnType<IrodoriModels['readCatalog']>>,
    missing: 'missing' | 'error',
  ) {
    this.irodoriModelPath = paths[this.state.irodori.model];
    const downloaded = IRODORI_MODELS.filter((id) => !!paths[id]);
    this.setIrodoriModel(this.irodoriModelPath ? 'ready' : missing, this.irodoriModelPath ? 100 : 0, downloaded, version);
  }

  setIrodoriSettings(settings: Partial<IrodoriSettings>): void {
    if (settings.voice !== undefined || settings.voicePath !== undefined) {
      this.irodori?.close();
    }
    this.setState({ irodori: { ...this.state.irodori, ...settings, model: this.state.irodori.model }, irodoriError: false });
  }

  async selectIrodoriModel(model: IrodoriModelId): Promise<void> {
    if ((model !== 'pdd2' && model !== 'pdd4')
      || this.irodoriCheck || this.irodoriDownload || this.state.irodoriModel.status === 'removing'
      || model === this.state.irodori.model) return;
    this.irodoriModelPath = undefined;
    this.irodori?.close();
    this.setState({ irodori: { ...this.state.irodori, model }, irodoriError: false });
    await this.refreshIrodoriModel();
  }

  refreshIrodoriModel(): Promise<void> {
    if (this.irodoriDownload || this.state.irodoriModel.status === 'removing') return Promise.resolve();
    if (this.irodoriCheck) return this.irodoriCheck;
    this.setIrodoriModel('checking');
    this.irodoriCheck = this.initIrodori().readCatalog().then((catalog) => {
      this.updateIrodoriCatalog(catalog, 'missing');
    }).catch(() => {
      this.irodoriModelPath = undefined;
      this.setIrodoriModel('error', 0, [], null);
    }).finally(() => { this.irodoriCheck = undefined; });
    return this.irodoriCheck;
  }

  async downloadIrodoriModel(): Promise<void> {
    await this.irodoriCheck;
    if (this.irodoriDownload || this.irodoriModelPath || this.state.irodoriModel.status === 'removing') return;
    const id = this.state.irodori.model;
    const abort = new AbortController();
    this.irodoriDownload = abort;
    this.setIrodoriModel('downloading');
    try {
      const models = this.initIrodori();
      await models.download(id, abort.signal, (progress) => this.setIrodoriModel('downloading', progress));
      this.updateIrodoriCatalog(await models.readCatalog(), 'error');
    } catch {
      if (!abort.signal.aborted) this.setIrodoriModel('error');
    } finally {
      this.irodoriDownload = undefined;
    }
  }

  async removeIrodoriModel(): Promise<void> {
    if (this.irodoriCheck || this.irodoriDownload || !this.irodoriModelPath
      || this.state.irodoriModel.status === 'removing') return;
    const id = this.state.irodori.model;
    const path = this.irodoriModelPath;
    this.irodoriModelPath = undefined;
    this.setIrodoriModel('removing');
    try {
      await this.irodori?.close();
      await this.initIrodori().remove(id);
      this.setIrodoriModel('missing', 0, this.state.irodoriModel.downloaded.filter((model) => model !== id));
    } catch {
      this.irodoriModelPath = path;
      this.setIrodoriModel('removeError');
    }
  }

  private soundDetectorSubscription: Subscription | null = null;

  private subscribeSoundDetector() {
    if (this.soundDetectorSubscription) {
      return;
    }
    this.soundDetectorSubscription = this.soundDetectorService.speechActionObservable.subscribe({
      next: (action) => {
        switch (action) {
          case 'pause':
            this.queue.disable({ interruptAction: 'pause' });
            break;
          case 'cancel':
            this.queue.disable({ interruptAction: 'cancel' });
            break;
          case 'graceful':
            this.queue.disable({ interruptAction: 'graceful' });
            break;

          case 'resume':
            this.queue.enable();
            break;

          default:
            console.warn(`Unknown sound detector action: ${action}`);
        }
      },
    });
  }

  private unsubscribeSoundDetector() {
    if (this.soundDetectorSubscription) {
      this.soundDetectorSubscription.unsubscribe();
      this.soundDetectorSubscription = null;
    }
    this.queue.enable();
  }

  syncSoundDetectorSubscription(): void {
    if (this.state.enabled && this.soundDetectorService.isEnabled()) {
      this.subscribeSoundDetector();
    } else {
      this.unsubscribeSoundDetector();
    }
  }

  // 音声検出の有効/無効化(ネスト対応)
  enableSoundDetector(enable: boolean) {
    if (enable) {
      this.soundDetectorService.enable();
    } else {
      this.soundDetectorService.disable();
    }
    this.setState({ soundDetectorEnabled: this.soundDetectorService.isEnabled() });
  }
  private dictionary = new ParaphraseDictionary();

  makeSpeechText(chat: WrappedMessage, engine: SynthesizerId): string {
    if (!chat.value) {
      return '';
    }
    const text = getDisplayText(AddComponent(chat));
    if (!text) {
      return '';
    }

    const converted = this.dictionary.process(text, engine);

    return converted;
  }

  private selectSpeechSynthesizer(chat: WrappedMessage): SynthesizerSelector {
    switch (chat.type) {
      case 'normal':
        // 放送者からの通常コメントは読み上げない
        if (chat.value.user_id === this.userService.platform?.id) {
          return 'ignore';
        }
        return this.state.selector.normal;
      case 'operator':
        return this.state.selector.operator;
      default:
        return this.state.selector.system;
    }
  }

  makeSpeech(chat: WrappedMessage, synthId?: SynthesizerSelector): Speech | null {
    const synthesizer = synthId || this.selectSpeechSynthesizer(chat);
    if (synthesizer === 'ignore') {
      return null;
    }

    const r = this.makeSpeechText(chat, synthesizer);
    if (r === '') {
      return null;
    }
    const speech: Speech = {
      rate: this.state.rate,
      synthesizer,
      volume: this.state.volume,
      webSpeech: {
        pitch: this.state.pitch,
      },
      nVoice: {
        maxTime: this.state.maxTime,
      },
      text: r,
    };

    if (synthesizer === 'voicevox') {
      switch (chat.type) {
        case 'normal':
          speech.voicevox = this.state.voicevox.normal;
          break;
        case 'operator':
          speech.voicevox = this.state.voicevox.operator;
          break;
        default:
          speech.voicevox = this.state.voicevox.system;
          break;
      }
    }

    if (synthesizer === 'irodori') speech.irodori = { ...this.state.irodori };
    return speech;
  }

  makeSimpleTextSpeech(
    text: string,
    synthId: SynthesizerId,
    type: WrappedChat['type'],
  ): Speech | null {
    return this.makeSpeech(
      {
        type,
        value: {
          content: text,
        },
        seqId: 1,
      },
      synthId,
    );
  }

  private speakingSubject = new Subject<boolean>();
  speaking = this.speakingSubject.asObservable();

  startSpeakingSimple(speech: Speech, cancelBeforeSpeaking = true) {
    const onstart = () => {
      this.speakingSubject.next(true);
    };
    const onend = () => {
      this.speakingSubject.next(false);
    };
    this.queueToSpeech(speech, onstart, onend, cancelBeforeSpeaking);
  }

  startTestSpeech(
    text: string,
    synthId: SynthesizerId,
    type: WrappedChat['type'],
    cancelBeforeSpeaking = true,
  ) {
    const speech = this.makeSimpleTextSpeech(text, synthId, type);
    if (!speech) return;
    this.startSpeakingSimple(speech, cancelBeforeSpeaking);
  }

  /**
   * テスト音声を再生する（UIコンポーネントから使用）
   * @param synthId 音声合成エンジンID
   * @param type チャットタイプ ('normal', 'operator', 'system')
   * @param cancelBeforeSpeaking 再生前にキューをキャンセルするか
   */
  testSpeechPlay(
    synthId: SynthesizerSelector,
    type: WrappedChat['type'],
    cancelBeforeSpeaking = true,
  ): void {
    if (synthId === 'ignore') return;

    this.startTestSpeech(
      'これは読み上げ設定のテスト音声です',
      synthId,
      type,
      cancelBeforeSpeaking,
    );
  }

  queueToSpeech(
    speech: Speech,
    onstart: () => void,
    onend: () => void,
    cancelBeforeSpeaking = false,
    label?: string,
  ) {
    if (!this.enabled) {
      return;
    }

    const toPlay = speech.synthesizer;
    const toPlaySynth = this.getSynthesizer(toPlay);
    if (toPlaySynth === null) return;

    if (cancelBeforeSpeaking) {
      this.queue.cancel();
    } else if (this.queue.length >= this.NUM_COMMENTS_TO_SKIP) {
      // コメント溜まりすぎスキップ
      // TODO 飛ばした発言
      this.queue.cancelQueue();
    }

    this.queue.add(
      toPlaySynth.speakText(
        speech,
        () => {
          onstart();
        },
        () => {
          onend();
        },
        (phoneme) => {
          this.phonemeServer?.emitPhoneme(phoneme);
        },
      ),
      label ?? speech.text,
    );
    this.queue.runNext();
  }

  private isNVoiceConfigured(): boolean {
    const { selector } = this.state;
    return selector.normal === 'nVoice' || selector.operator === 'nVoice' || selector.system === 'nVoice';
  }

  prefetchNVoice(): void {
    if (!this.state.enabled || !this.isNVoiceConfigured()) {
      return;
    }
    this.nVoiceClientService.prefetch().catch(() => {
      // already logged inside prefetch()
    });
  }

  private setEnabled(enabled: boolean) {
    this.setState({ enabled });
    if (!enabled) {
      this.queue.cancel();
    } else if (this.nicoliveProgramService.state.viewUri) {
      this.prefetchNVoice();
    }
  }
  get enabled(): boolean {
    return this.state.enabled;
  }
  set enabled(e: boolean) {
    this.setEnabled(e);
  }

  private setPitch(pitch: number) {
    this.setState({ pitch });
  }
  get pitch(): number {
    return this.state.pitch;
  }
  set pitch(p: number) {
    this.setPitch(p);
  }

  private setRate(rate: number) {
    this.setState({ rate });
  }
  get rate(): number {
    return this.state.rate;
  }
  set rate(r: number) {
    this.setRate(r);
  }

  private setVolume(volume: number) {
    this.setState({ volume });
  }
  get volume(): number {
    return this.state.volume;
  }
  set volume(r: number) {
    this.setVolume(r);
  }

  private setMaxTime(maxTime: number) {
    this.setState({ maxTime });
  }
  get maxTime(): number {
    return this.state.maxTime || NicoliveCommentSynthesizerService.initialState.maxTime;
  }
  set maxTime(m: number) {
    this.setMaxTime(m);
  }

  // selector accessor
  get normal(): SynthesizerSelector {
    return this.state.selector.normal;
  }
  set normal(s: SynthesizerSelector) {
    this.setState({ selector: { ...this.state.selector, normal: s } });
  }
  get operator(): SynthesizerSelector {
    return this.state.selector.operator;
  }
  set operator(s: SynthesizerSelector) {
    this.setState({ selector: { ...this.state.selector, operator: s } });
  }
  get system(): SynthesizerSelector {
    return this.state.selector.system;
  }
  set system(s: SynthesizerSelector) {
    this.setState({ selector: { ...this.state.selector, system: s } });
  }

  get voicevoxNormal(): VoicevoxParam {
    return this.state.voicevox.normal;
  }
  set voicevoxNormal(param: Partial<VoicevoxParam>) {
    const normal = { ...this.state.voicevox.normal, ...param };
    this.setState({ voicevox: { ...this.state.voicevox, normal } });
  }
  get voicevoxOperator(): VoicevoxParam {
    return this.state.voicevox.operator;
  }
  set voicevoxOperator(param: Partial<VoicevoxParam>) {
    const operator = { ...this.state.voicevox.operator, ...param };
    this.setState({ voicevox: { ...this.state.voicevox, operator } });
  }
  get voicevoxSystem(): VoicevoxParam {
    return this.state.voicevox.system;
  }
  set voicevoxSystem(param: Partial<VoicevoxParam>) {
    const system = { ...this.state.voicevox.system, ...param };
    this.setState({ voicevox: { ...this.state.voicevox, system } });
  }

  private setState(partialState: Partial<ICommentSynthesizerState>) {
    const nextState = { ...this.state, ...partialState };
    this.SET_STATE(nextState);
    const { irodoriModel: _model, irodoriError: _error, ...persistent } = nextState;
    this.stateService.updateSpeechSynthesizerSettings(persistent);
  }

  @mutation()
  private SET_STATE(nextState: ICommentSynthesizerState): void {
    this.state = nextState;
  }
}
