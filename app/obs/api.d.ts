import type { IVideo } from './compatibility-contract';
import type { EOutputCode, EVideoCodes } from './compatibility-values';
import type { DisplayFacade } from './display-facade';
import type { createLoudnessFacade } from './loudness-facade';
import type { createOutputFacade } from './output-facade';
import type { PerformanceSnapshot, PerformanceStatistics } from './performance-facade';
import type { SceneVector } from './scene-facade';
import type { createSubstreamFacade } from './substream-facade';

export * from './compatibility-contract';
export * from './compatibility-values';

export interface IGetSettingsData {
  nameSubCategory: string;
  parameters: {
    name: string;
    type: string; // 'OBS_PROPERTY_EDIT_TEXT', ...
    description: string;
    subType: string; // 'OBS_COMBO_FORMAT_INT', ...
    currentValue: number | string | boolean;
    minVal?: number;
    maxVal?: number;
    stepVal?: number;

    values: { [name: string]: number | string }[];
    visible: boolean;
    enabled: boolean;
    masked: boolean;
  }[];
}

export interface ISaveSettingsData {
  nameSubCategory: string;
  parameters: {
    name: string;
    type: string;
    subType: string;
    currentValue: number | string | boolean;
  }[];
}

export interface IObsVolmeterCallbackInfo {
  sourceName: string;
  magnitude: number[];
  peak: number[];
  inputPeak: number[];
}

export const NodeObs: ReturnType<typeof createSubstreamFacade>
  & ReturnType<typeof createLoudnessFacade>
  & Pick<ReturnType<typeof createOutputFacade>, 'OBS_service_getLastRecording' | 'OBS_service_splitFile'>
  & Pick<DisplayFacade, 'OBS_content_setDayTheme' | 'OBS_content_setCropOutlineColor' | 'OBS_content_setDrawRotationHandle'> & {
    OBS_API_initAPI(
      locale: string,
      directory: string,
      version: string,
      sentryUrl: string,
    ): EVideoCodes;
    OBS_API_getPerformanceStatistics(): PerformanceStatistics;
    OBS_API_getPerformanceSnapshot(context?: IVideo): PerformanceSnapshot;
    SetWorkingDirectory(path: string): void;
    InitShutdownSequence(): void;

    RegisterSourceCallback(
      callback: (
        objs: {
          name: string;
          width: number;
          height: number;
          flags: number;
        }[],
      ) => void,
    ): void;
    RemoveSourceCallback(): void;

    OBS_service_resetAudioContext(): void;
    OBS_service_resetVideoContext(): void;

    OBS_service_startStreaming(): void;
    OBS_service_startRecording(): void;
    OBS_service_startReplayBuffer(): void;
    OBS_service_stopStreaming(forceStop: boolean): void;
    OBS_service_stopRecording(): void;
    OBS_service_stopReplayBuffer(forceStop: boolean): void;
    OBS_service_setVideoInfo(video: IVideo, display: string): void;

    OBS_service_connectOutputSignals(
      callback: (info: {
        type: any; // 'streaming' | 'recording' | 'replay-buffer';
        signal: any; // 'starting' | 'start' | 'stopping' | 'stop' | 'reconnect' | 'reconnect_success' | 'wrote' | 'writing_error';
        code: EOutputCode;
        error: string;
      }) => void,
    ): boolean;
    OBS_service_removeCallback(): void;
    OBS_service_processReplayBufferHotkey(): void;
    OBS_service_getLastReplay(): string;

    OBS_content_createDisplay(
      window: Buffer,
      key: string,
      mode: number,
      renderAtBottom: boolean,
      context: IVideo,
    ): void;
    OBS_content_destroyDisplay(key: string): void;
    OBS_content_getDisplayPreviewOffset(key: string): SceneVector;
    OBS_content_getDisplayPreviewSize(key: string): { width: number; height: number };
    OBS_content_createSourcePreviewDisplay(
      window: Buffer,
      sourceName: string,
      key: string,
      renderAtBottom: boolean,
      context: IVideo,
    ): void;
    OBS_content_resizeDisplay(key: string, width: number, height: number): void;
    OBS_content_moveDisplay(key: string, x: number, y: number): void;
    OBS_content_setPaddingSize(key: string, paddingSize: number): void;
    OBS_content_setPaddingColor(key: string, r: number, g: number, b: number, a?: number): void;
    OBS_content_setShouldDrawUI(key: string, drawUI: boolean): void;
    OBS_content_setDrawGuideLines(key: string, drawGuideLines: boolean): void;

    OBS_settings_getSettings(category: string): {
      data: IGetSettingsData[];
      type: number;
    };
    OBS_settings_saveSettings(category: string, settings: ISaveSettingsData[]): void;
    OBS_settings_getListCategories(): string[];
    OBS_settings_getVideoDevices(): { description: string; id: string }[];

    RegisterVolmeterCallback(callback: (objs: IObsVolmeterCallbackInfo[]) => void): void;
    RemoveVolmeterCallback(): void;
  };
