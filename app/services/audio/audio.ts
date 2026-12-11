import {
  IObsBitmaskInput,
  IObsInput,
  IObsListInput,
  IObsNumberInputValue,
  TObsFormData,
} from 'components/obs/inputs/ObsInput';
import { debounceTime, EMPTY, filter, merge, Observable, Subject } from 'rxjs';
import { InitAfter, Inject, mutation, ServiceHelper, StatefulService } from 'services/core';
import { $t } from 'services/i18n';
import { ScenesService } from 'services/scenes';
import { isNoAudioPropertiesManagerType, ISource, Source, SourcesService, TSourceType } from 'services/sources';
import Utils, { uuidv4 } from 'services/utils';
import { WindowsService } from 'services/windows';
import { getKeys } from 'util/getKeys';

import * as obs from '../../../obs-api';

import {
  IAudioDevice,
  IAudioServiceApi,
  IAudioSource,
  IAudioSourceApi,
  IAudioSourcesState,
  IFader,
  IVolmeter,
} from './audio-api';

export enum E_AUDIO_CHANNELS {
  OUTPUT_1 = 1,
  OUTPUT_2 = 2,
  INPUT_1 = 3,
  INPUT_2 = 4,
  INPUT_3 = 5,
}

interface IAudioSourceData {
  fader?: obs.IFader;
  volmeter?: obs.IVolmeter;
  stream?: Subject<IVolmeter>;
}

@InitAfter('SourcesService')
export class AudioService extends StatefulService<IAudioSourcesState> implements IAudioServiceApi {
  static initialState: IAudioSourcesState = {
    audioSources: {},
  };

  audioSourceUpdated = new Subject<IAudioSource>();
  audioSourcesChanged = new Subject<void>();
  muteChanged = new Subject<{ sourceId: string; muted: boolean }>();

  sourceData: Dictionary<IAudioSourceData> = {};

  @Inject() private sourcesService: SourcesService;
  @Inject() private scenesService: ScenesService;
  @Inject() private windowsService: WindowsService;

  protected init() {
    obs.NodeObs.RegisterVolmeterCallback((objs: obs.IObsVolmeterCallbackInfo[]) =>
      this.handleVolmeterCallback(objs),
    );

    (() => {
      // Debug logging: log audio devices 1 second after audio source changes
      const audioSourceAdded = this.sourcesService.sourceAdded.pipe(
        filter((sourceModel) => {
          const source = this.sourcesService.getSource(sourceModel.sourceId);
          if (!source) return false;
          return source.audio && !isNoAudioPropertiesManagerType(source.propertiesManagerType);
        }),
      );
      const audioSourceRemoved = this.sourcesService.sourceRemoved.pipe(
        filter((source) => !!source && source.audio),
      );

      merge(audioSourceAdded, this.audioSourceUpdated, audioSourceRemoved)
        .pipe(debounceTime(1000))
        .subscribe(() => {
          console.log('[AudioService] Audio devices:', this.getDevices());
        });
    })(); // DEBUG

    this.sourcesService.sourceAdded.subscribe((sourceModel) => {
      const source = this.sourcesService.getSource(sourceModel.sourceId);
      if (!source) return;
      const useAudio = source.audio && !isNoAudioPropertiesManagerType(source.propertiesManagerType);
      if (!useAudio) return;
      this.createAudioSource(source);
    });

    this.sourcesService.sourceUpdated.subscribe((source) => {
      const audioSource = this.getSource(source.sourceId);

      // reroute_audio は browser_source 専用プロパティ。従来は getPropertiesFormData() の
      // 全プロパティ走査(1操作あたり数百回のnative呼び出し)で探していたが、settings の直接読みで
      // 十分なため置き換える(#1380)。nvoice-character は reroute_audio を blacklist に
      // 入れて隠しているため、従来通りスキップする(generateAudioSourceData と同じ判定)。
      if (!isNoAudioPropertiesManagerType(source.propertiesManagerType)) {
        const obsSource = this.sourcesService.getSource(source.sourceId);
        const rerouteAudio = obsSource?.getObsInput().settings?.reroute_audio;
        // generateAudioSourceData() は null/undefined を「プロパティ未定義」として
        // isControlledViaObs: true 扱いにしている(== null で判定)ため、ここも揃える
        if (rerouteAudio != null) {
          this.UPDATE_AUDIO_SOURCE(source.sourceId, {
            isControlledViaObs: !!rerouteAudio,
          });
          this.audioSourcesChanged.next();
        }
      }

      const useAudio = source.audio && !isNoAudioPropertiesManagerType(source.propertiesManagerType);

      if (!audioSource && useAudio) {
        const sourceToCreate = this.sourcesService.getSource(source.sourceId);
        if (sourceToCreate) {
          this.createAudioSource(sourceToCreate);
        }
        return;
      }

      if (audioSource && !useAudio) {
        this.removeAudioSource(source.sourceId);
        return;
      }

      // muted の正は SourcesService の state だが、AudioService の state にも登録時の値を複製している。
      // AudioSource.getModel()(外部APIの戻り値もこれ)は複製側が優先されるため、ここで同期する
      if (audioSource && useAudio && this.state.audioSources[source.sourceId].muted !== source.muted) {
        this.UPDATE_AUDIO_SOURCE(source.sourceId, { muted: source.muted });
      }

      this.audioSourceUpdated.next(this.state.audioSources[source.sourceId]);

      if (audioSource && useAudio) {
        this.muteChanged.next({ sourceId: source.sourceId, muted: source.muted });
      }
    });

    this.sourcesService.sourceRemoved.subscribe((source) => {
      if (source.audio) this.removeAudioSource(source.sourceId);
    });
    this.scenesService.sceneSwitched.subscribe(() => {
      // 最初にシーンがアクティブになったときに音声ソースが有効になる
      this.audioSourcesChanged.next();
    });
  }

  private handleVolmeterCallback(objs: obs.IObsVolmeterCallbackInfo[]) {
    // 約50msec毎にやってくる
    objs.forEach((info) => {
      if (!info.peak.length) return; // 不要なコールバックを無視
      const source = this.getSource(info.sourceName);
      if (!source) return;
      const stream = this.sourceData[info.sourceName]?.stream;
      if (!stream) return;

      const volmeter: IVolmeter = info;
      if (source.muted) {
        // ミュート時は全ての音声レベルを最小値に設定
        const muteValue = -65535;
        volmeter.inputPeak.fill(muteValue);
        volmeter.peak.fill(muteValue);
        volmeter.magnitude.fill(muteValue);
      }
      stream.next(volmeter);
    });
  }

  static timeSpecToMs(timeSpec: obs.ITimeSpec): number {
    return timeSpec.sec * 1000 + Math.floor(timeSpec.nsec / 1000000);
  }

  /**
   * ミリ秒を POSIX の timespec と同じ形(nsec は常に 0 以上)に変換する。
   * 負の値は sec を負側に丸め(floor)、nsec で残りを補う(例: -50ms → { sec: -1, nsec: 950000000 })。
   * 小数のミリ秒は Math.floor で負の無限大方向に切り捨てる(例: 1.9ms → 1ms、-0.5ms → -1ms)。
   */
  static msToTimeSpec(ms: number): obs.ITimeSpec {
    const wholeMs = Math.floor(ms);
    const sec = Math.floor(wholeMs / 1000);
    return {
      sec,
      nsec: (wholeMs - sec * 1000) * 1000000,
    };
  }

  getSource(sourceId: string): AudioSource | undefined {
    return this.state.audioSources[sourceId] ? new AudioSource(sourceId) : undefined;
  }

  getSources(): AudioSource[] {
    return Object.keys(this.state.audioSources)
      .map((sourceId) => this.getSource(sourceId))
      .filter((source): source is AudioSource => source !== undefined);
  }

  /**
   * Get AudioSource by WASAPI device ID
   * @param deviceId WASAPI device ID (from getDevices()[].id)
   * @param isDefault If true, also matches when device_id is 'default' (user selected system default)
   * @param sourceType If specified, only matches sources of this type (e.g. 'wasapi_input_capture')
   * @returns AudioSource if found, undefined otherwise
   */
  getSourceByDeviceId(deviceId: string, isDefault = false, sourceType?: TSourceType): AudioSource | undefined {
    if (!deviceId) {
      return undefined;
    }

    // Find AudioSource with matching device_id
    const audioSources = this.getSources();
    for (const audioSource of audioSources) {
      try {
        const source = audioSource.source;
        if (!source) continue;
        if (sourceType && source.type !== sourceType) {
          continue;
        }
        const obsInput = source.getObsInput();
        const obsDeviceId = obsInput?.settings?.device_id;
        if (obsDeviceId === deviceId) {
          return audioSource;
        }
        // If isDefault is true, also match when device_id is 'default', null, or undefined
        // (OBS omits device_id from settings when using the system default device)
        if (isDefault && (obsDeviceId === 'default' || obsDeviceId == null)) {
          return audioSource;
        }
      } catch (err) {
        // Ignore errors when getting obsInput
      }
    }
    return undefined;
  }

  getSourcesForCurrentScene(): AudioSource[] {
    return this.getSourcesForScene(this.scenesService.activeSceneId);
  }

  getVisibleSourcesForCurrentScene(): AudioSource[] {
    const audioSources = this.getSourcesForCurrentScene().filter(
      (source) => !source.mixerHidden && source.isControlledViaObs,
    );
    return audioSources;
  }

  getHiddenSourcesForCurrentScene(): AudioSource[] {
    return this.getSourcesForCurrentScene().filter(
      (source) => source.mixerHidden && source.isControlledViaObs,
    );
  }

  getSourcesForScene(sceneId: string): AudioSource[] {
    const scene = this.scenesService.getScene(sceneId);
    if (!scene) {
      return [];
    }
    const sceneSources = scene
      .getNestedSources({ excludeScenes: true })
      .filter((sceneItem) => sceneItem.audio);

    const globalSources = this.sourcesService
      .getSources()
      .filter((source) => source.channel !== undefined);
    return globalSources
      .concat(sceneSources)
      .map((sceneSource: ISource) => this.getSource(sceneSource.sourceId))
      .filter((item): item is AudioSource => item !== undefined);
  }

  unhideAllSourcesForCurrentScene() {
    this.getSourcesForCurrentScene().forEach((source) => {
      source.setHidden(false);
    });
  }

  fetchFaderDetails(sourceId: string): IFader {
    const source = this.sourcesService.getSource(sourceId)!;
    const obsFader = this.sourceData[source.sourceId]!.fader!;

    return {
      db: obsFader.db || 0,
      deflection: obsFader.deflection,
      mul: obsFader.mul,
    };
  }

  generateAudioSourceData(sourceId: string): IAudioSource {
    const source = this.sourcesService.getSource(sourceId)!;
    const obsSource = source.getObsInput();

    const fader = this.fetchFaderDetails(sourceId);

    return {
      sourceId: source.sourceId,
      fader,
      audioMixers: obsSource.audioMixers,
      monitoringType: obsSource.monitoringType,
      forceMono: !!(obsSource.flags & obs.ESourceFlags.ForceMono),
      syncOffset: AudioService.timeSpecToMs(obsSource.syncOffset),
      muted: obsSource.muted,
      resourceId: 'AudioSource' + JSON.stringify([sourceId]),
      mixerHidden: false,
      isControlledViaObs:
        obsSource.settings?.reroute_audio == null ? true : obsSource.settings?.reroute_audio,
    };
  }

  getDevices(): IAudioDevice[] {
    const devices: IAudioDevice[] = [];
    const obsAudioInput = obs.InputFactory.create('wasapi_input_capture', uuidv4());
    const obsAudioOutput = obs.InputFactory.create('wasapi_output_capture', uuidv4());

    // OBS IPC切断時は properties が null になる
    const inputDeviceList = (obsAudioInput.properties?.get('device_id') as obs.IListProperty | undefined)?.details?.items;
    const outputDeviceList = (obsAudioOutput.properties?.get('device_id') as obs.IListProperty | undefined)?.details?.items;

    inputDeviceList?.forEach((item) => {
      devices.push({
        id: item.value as string,
        description: item.name,
        type: 'input',
      });
    });

    outputDeviceList?.forEach((item) => {
      devices.push({
        id: item.value as string,
        description: item.name,
        type: 'output',
      });
    });

    obsAudioInput.release();
    obsAudioOutput.release();
    return devices;
  }

  showAdvancedSettings() {
    this.windowsService.showWindow({
      componentName: 'AdvancedAudio',
      title: $t('audio.advancedAudioSettings'),
      size: {
        width: 840,
        height: 640,
      },
    });
  }

  setSettings(sourceId: string, patch: Partial<IAudioSource>) {
    const obsInput = this.sourcesService.getSourceById(sourceId)!.getObsInput();

    // Fader is ignored by this method.  Use setFader instead
    const { fader: _fader, ...newPatch } = patch;

    getKeys(newPatch).forEach((name) => {
      if (newPatch[name] === undefined) return;

      if (name === 'syncOffset') {
        const value = newPatch[name];
        obsInput.syncOffset = AudioService.msToTimeSpec(value);
      } else if (name === 'forceMono') {
        const value = newPatch[name];
        if (this.getSource(sourceId)!.forceMono !== value) {
          value
            ? (obsInput.flags = obsInput.flags | obs.ESourceFlags.ForceMono)
            : (obsInput.flags -= obs.ESourceFlags.ForceMono);
        }
      } else if (name === 'muted') {
        const value = newPatch[name];
        this.sourcesService.setMuted(sourceId, value);
      } else {
        const value = newPatch[name];
        // @ts-expect-error ts7053 obs.IInputのpropertyに宣言が無いキーを扱うため
        obsInput[name] = value;
      }
    });

    this.UPDATE_AUDIO_SOURCE(sourceId, newPatch);
    this.audioSourceUpdated.next(this.state.audioSources[sourceId]);
  }

  setFader(sourceId: string, patch: Partial<IFader>) {
    const obsFader = this.sourceData[sourceId]!.fader!;

    if (patch.deflection) obsFader.deflection = patch.deflection;
    if (patch.mul) obsFader.mul = patch.mul;
    // We never set db directly

    const fader = this.fetchFaderDetails(sourceId);
    Object.assign({}, fader, patch);

    this.UPDATE_AUDIO_SOURCE(sourceId, { fader });
    this.audioSourceUpdated.next(this.state.audioSources[sourceId]);
  }

  private createAudioSource(source: Source) {
    this.sourceData[source.sourceId] = {};
    const sourceData = this.sourceData[source.sourceId]!;

    const obsVolmeter = obs.VolmeterFactory.create(obs.EFaderType.IEC);
    obsVolmeter.attach(source.getObsInput());
    sourceData.volmeter = obsVolmeter;

    const obsFader = obs.FaderFactory.create(obs.EFaderType.IEC);
    obsFader.attach(source.getObsInput());
    sourceData.fader = obsFader;

    sourceData.stream = new Subject<IVolmeter>();
    this.ADD_AUDIO_SOURCE(this.generateAudioSourceData(source.sourceId));
    this.audioSourcesChanged.next();
  }

  private removeAudioSource(sourceId: string) {
    const sourceData = this.sourceData[sourceId];
    if (sourceData) {
      // volmeter / fader は OBS 側に残り続けて「Volmeter source not found」を出し続けるため、
      // ソース削除時に必ず detach して破棄する(#1596)
      this.releaseObsAudioObject(sourceId, 'volmeter', sourceData.volmeter);
      this.releaseObsAudioObject(sourceId, 'fader', sourceData.fader);
      delete this.sourceData[sourceId];
      this.REMOVE_AUDIO_SOURCE(sourceId);
      this.audioSourcesChanged.next();
    }
  }

  private releaseObsAudioObject(
    sourceId: string,
    kind: 'volmeter' | 'fader',
    obj: { detach(): void; destroy(): void } | undefined,
  ) {
    if (!obj) return;
    // ソースが既に OBS 側で破棄されていても destroy まで進めるため、個別に例外を握る
    try {
      obj.detach();
    } catch (e) {
      console.warn(`[AudioService] failed to detach ${kind} (${sourceId})`, e);
    }
    try {
      obj.destroy();
    } catch (e) {
      console.warn(`[AudioService] failed to destroy ${kind} (${sourceId})`, e);
    }
  }

  @mutation()
  private ADD_AUDIO_SOURCE(source: IAudioSource) {
    this.state.audioSources[source.sourceId] = source;
  }

  @mutation()
  private UPDATE_AUDIO_SOURCE(sourceId: string, patch: Partial<IAudioSource>) {
    Object.assign(this.state.audioSources[sourceId], patch);
  }

  @mutation()
  private REMOVE_AUDIO_SOURCE(sourceId: string) {
    delete this.state.audioSources[sourceId];
  }
}

@ServiceHelper()
export class AudioSource implements IAudioSourceApi {
  name: string;
  sourceId: string;
  fader: IFader;
  muted: boolean;
  forceMono: boolean;
  audioMixers: number;
  monitoringType: obs.EMonitoringType;
  syncOffset: number;
  resourceId: string;
  mixerHidden: boolean;
  isControlledViaObs: boolean;

  @Inject()
  private audioService: AudioService;

  @Inject()
  private sourcesService: SourcesService;

  private audioSourceState: IAudioSource;

  constructor(sourceId: string) {
    this.audioSourceState = this.audioService.state.audioSources[sourceId]!;
    const sourceState = this.sourcesService.state.sources[sourceId] ?? null;
    Utils.applyProxy(this, this.audioSourceState);
    Utils.applyProxy(this, sourceState);
  }

  getModel(): IAudioSource & ISource {
    return { ...this.source!.state, ...this.audioSourceState };
  }

  getSettingsForm(): TObsFormData {
    return [
      <IObsListInput<obs.EMonitoringType>>{
        value: this.monitoringType,
        name: 'monitoringType',
        description: $t('audio.audioMonitoring'),
        showDescription: false,
        type: 'OBS_PROPERTY_LIST',
        visible: true,
        enabled: true,
        options: [
          { value: obs.EMonitoringType.None, description: $t('audio.monitorOff') },
          { value: obs.EMonitoringType.MonitoringOnly, description: $t('audio.monitorOnly') },
          {
            value: obs.EMonitoringType.MonitoringAndOutput,
            description: $t('audio.monitorAndOutput'),
          },
        ],
      },

      <IObsNumberInputValue>{
        name: 'deflection',
        value: Math.round(this.fader.deflection * 100),
        description: $t('audio.volumeInPercent'),
        showDescription: false,
        visible: true,
        enabled: true,
        minVal: 0,
        maxVal: 100,
        type: 'OBS_PROPERTY_INT',
      },

      <IObsInput<number>>{
        value: this.syncOffset,
        name: 'syncOffset',
        description: $t('audio.syncOffsetInMs'),
        showDescription: false,
        type: 'OBS_PROPERTY_UINT',
        visible: true,
        enabled: true,
      },

      <IObsListInput<boolean>>{
        value: this.forceMono,
        name: 'forceMono',
        description: $t('audio.downmixToMono'),
        showDescription: false,
        type: 'OBS_PROPERTY_LIST',
        visible: true,
        enabled: true,
        options: [
          { value: true, description: $t('common.on') },
          { value: false, description: $t('common.off') },
        ],
      },

      <IObsBitmaskInput>{
        value: this.audioMixers,
        name: 'audioMixers',
        description: $t('audio.tracks'),
        showDescription: false,
        type: 'OBS_PROPERTY_BITMASK',
        visible: true,
        enabled: true,
        size: 6,
      },
    ];
  }

  get source() {
    return this.sourcesService.getSource(this.sourceId);
  }

  setSettings(patch: Partial<IAudioSource>) {
    this.audioService.setSettings(this.sourceId, patch);
  }

  setDeflection(deflection: number) {
    this.audioService.setFader(this.sourceId, { deflection });
  }

  setMul(mul: number) {
    this.audioService.setFader(this.sourceId, { mul });
  }

  setHidden(hidden: boolean) {
    this.audioService.setSettings(this.sourceId, { mixerHidden: hidden });
  }

  setMuted(muted: boolean) {
    this.sourcesService.setMuted(this.sourceId, muted);
  }

  getVolmeterStream(): Observable<IVolmeter> {
    const stream = this.audioService.sourceData[this.sourceId]?.stream;
    return stream ? stream.asObservable() : EMPTY;
  }
}
