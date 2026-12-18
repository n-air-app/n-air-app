import { IObsListInput } from 'components/obs/inputs/ObsInput';
import { Inject } from 'services/core/injector';
import { Service } from 'services/core/service';
import { ISettingsSubCategory, SettingsService } from 'services/settings';
import { VideoSettingsService } from 'services/settings-v2/video';

type Dictionary<T> = { [key: string]: T };

/**
 * list of encoders for simple mode
 */
enum EObsSimpleEncoder {
  x264 = 'x264',
  x264_lowcpu = 'x264_lowcpu',
  nvenc = 'nvenc',
  amd = 'amd',
  qsv = 'qsv',
  jim_nvenc = 'jim_nvenc',
}

/**
 * list of encoders for advanced mode
 */
enum EObsAdvancedEncoder {
  ffmpeg_nvenc = 'ffmpeg_nvenc',
  obs_x264 = 'obs_x264',
  amd_amf_h264 = 'amd_amf_h264',
  obs_qsv11 = 'obs_qsv11',
  jim_nvenc = 'jim_nvenc',
  obs_nvenc_h264_tex = 'obs_nvenc_h264_tex',
}

/**
 * We nee EEncoderFamily for searching optimized profiles
 * @see VideoEncodingOptimizationService
 */
export enum EEncoderFamily {
  x264 = 'x264',
  qsv = 'qsv',
  nvenc = 'nvenc',
  jim_nvenc = 'jim_nvenc',
  obs_nvenc_h264_tex = 'obs_nvenc_h264_tex',
  amd = 'amd',
}

enum EFileFormat {
  flv = 'flv',
  mp4 = 'mp4',
  mov = 'mov',
  mkv = 'mkv',
  ts = 'ts',
  m3u8 = 'm3u8',
}

export const QUALITY_ORDER = [
  // x264
  'ultrafast',
  'superfast',
  'veryfast',
  'faster',
  'fast',
  'medium',
  'slow',
  'slower',

  // NVENC
  'hp',
  'fast',
  'bd',
  'llhp',
  'default',
  'll',
  'llhq',
  'hq',
  'medium',
  'slow',
  'losslesshp',
  'lossless',

  // QSV
  'speed',
  'balanced',
  'quality',
];

export interface IOutputSettings {
  mode: TOutputSettingsMode;
  inputResolution: string;
  streaming: IStreamingEncoderSettings;
  recording: IRecordingEncoderSettings;
  replayBuffer: IReplayBufferSettings;
}

interface IOutputSettingsPatch {
  mode?: TOutputSettingsMode;
  inputResolution: string;
  streaming?: Partial<IStreamingEncoderSettings>;
  recording?: Partial<IRecordingEncoderSettings>;
  replayBuffer?: Partial<IReplayBufferSettings>;
}

export interface IEncoderSettings {
  encoder: EEncoderFamily;
  outputResolution: string;
  bitrate: number;
}

export interface IReplayBufferSettings {
  enabled: boolean;
  time: number;
}

export interface IRecordingEncoderSettings extends IEncoderSettings {
  path: string;
  format: EFileFormat;
}

export interface IStreamingEncoderSettings extends IEncoderSettings {
  preset: string;
  rescaleOutput: boolean;
  hasCustomResolution: boolean;
  encoderOptions: string;
}

type TOutputSettingsMode = 'Simple' | 'Advanced';

const simpleEncoderToAnvancedEncoderMap: Dictionary<EObsAdvancedEncoder> = {
  [EObsSimpleEncoder.x264]: EObsAdvancedEncoder.obs_x264,
  [EObsSimpleEncoder.x264_lowcpu]: EObsAdvancedEncoder.obs_x264,
  [EObsSimpleEncoder.qsv]: EObsAdvancedEncoder.obs_qsv11,
  [EObsSimpleEncoder.nvenc]: EObsAdvancedEncoder.ffmpeg_nvenc,
  [EObsSimpleEncoder.jim_nvenc]: EObsAdvancedEncoder.jim_nvenc,
  [EObsSimpleEncoder.amd]: EObsAdvancedEncoder.amd_amf_h264,
  [EEncoderFamily.obs_nvenc_h264_tex]: EObsAdvancedEncoder.obs_nvenc_h264_tex,
};

/**
 * each encoder have different names for setting fields
 */
export const encoderFieldsMap = {
  [EEncoderFamily.x264]: { preset: 'preset', encoderOptions: 'x264opts' },
  [EEncoderFamily.nvenc]: { preset: 'preset' },
  [EEncoderFamily.jim_nvenc]: { preset: 'preset' },
  [EEncoderFamily.obs_nvenc_h264_tex]: { preset: 'preset' },
  [EEncoderFamily.qsv]: { preset: 'target_usage' },
  [EEncoderFamily.amd]: { preset: 'QualityPreset' },
};

function simpleEncoderToAdvancedEncoder(encoder: EEncoderFamily) {
  return simpleEncoderToAnvancedEncoderMap[encoder];
}

export function obsEncoderToEncoderFamily(
  obsEncoder: string,
): EEncoderFamily {
  switch (obsEncoder) {
    case EObsAdvancedEncoder.obs_x264:
    case EObsSimpleEncoder.x264:
    case EObsSimpleEncoder.x264_lowcpu:
      return EEncoderFamily.x264;
    case EObsSimpleEncoder.qsv:
    case EObsAdvancedEncoder.obs_qsv11:
    case 'obs_qsv11_v2':
    case 'obs_qsv11_av1':
    case 'obs_qsv11_hevc':
    case 'qsv_av1':
      return EEncoderFamily.qsv;
    case EObsSimpleEncoder.nvenc:
    case EObsAdvancedEncoder.ffmpeg_nvenc:
    case 'ffmpeg_hevc_nvenc':
      return EEncoderFamily.nvenc;
    case EObsAdvancedEncoder.jim_nvenc:
    case 'jim_hevc_nvenc':
    case 'jim_av1_nvenc':
    case 'nvenc_hevc':
    case 'nvenc_av1':
      return EEncoderFamily.jim_nvenc;
    case EObsAdvancedEncoder.obs_nvenc_h264_tex:
      return EEncoderFamily.obs_nvenc_h264_tex;
    case EObsSimpleEncoder.amd:
    case EObsAdvancedEncoder.amd_amf_h264:
    case 'h264_texture_amf':
    case 'h265_texture_amf':
    case 'av1_texture_amf':
    case 'amd_hevc':
    case 'amd_av1':
      return EEncoderFamily.amd;
    default:
      return EEncoderFamily.x264;
  }
}

function presetFields(encoder: EEncoderFamily, simple: boolean): string[] {
  switch (encoder) {
    case EEncoderFamily.amd:
      return simple ? ['AMDPreset'] : ['QualityPreset', 'preset'];
    case EEncoderFamily.qsv:
      return simple ? ['QSVPreset'] : ['target_usage'];
    case EEncoderFamily.nvenc:
    case EEncoderFamily.jim_nvenc:
    case EEncoderFamily.obs_nvenc_h264_tex:
      return simple ? ['NVENCPreset2', 'NVENCPreset'] : ['preset2', 'preset'];
    default:
      return simple ? ['Preset'] : ['preset'];
  }
}

export class OutputSettingsService extends Service {
  @Inject() private settingsService: SettingsService;
  @Inject() private videoSettingsService: VideoSettingsService;
  /**
   * returns unified settings for the Streaming and Recording encoder
   * independently of selected mode
   */
  getSettings(): IOutputSettings {
    const output = this.settingsService.getSettingsFormData('Output');
    const video = this.settingsService.getSettingsFormData('Video');
    const mode: TOutputSettingsMode = this.settingsService.findSettingValue(
      output,
      'Untitled',
      'Mode',
    ) as TOutputSettingsMode;

    const inputResolution: string = this.settingsService.findSettingValue(
      video,
      'Untitled',
      'Base',
    ) as string;

    const streaming = this.getStreamingEncoderSettings(output, video);
    const recording = this.getRecordingEncoderSettings(output, video, mode, streaming);
    const replayBuffer = {
      enabled: this.settingsService.findSettingValue(output, 'Replay Buffer', 'RecRB') as boolean,
      time: this.settingsService.findSettingValue(output, 'Replay Buffer', 'RecRBTime') as number,
    };

    return {
      mode,
      inputResolution,
      streaming,
      recording,
      replayBuffer,
    };
  }

  private getStreamingEncoderSettings(
    output: ISettingsSubCategory[],
    video: ISettingsSubCategory[],
  ): IStreamingEncoderSettings {
    /**
     * Returns some information about the user's streaming settings.
     * This is used in aggregate to improve our optimized video encoding.
     *
     * P.S. Settings needs a refactor... badly
     */
    const encoder = obsEncoderToEncoderFamily(
      (this.settingsService.findSettingValue(
        output,
        'Streaming',
        'Encoder',
      ) as EObsSimpleEncoder)
        || (this.settingsService.findSettingValue(
          output,
          'Streaming',
          'StreamEncoder',
        ) as EObsAdvancedEncoder),
    ) as EEncoderFamily;
    const simple = this.settingsService.findSettingValue(output, 'Untitled', 'Mode') === 'Simple';
    const preset = presetFields(encoder, simple)
      .map(key => this.settingsService.findValidListValue(output, 'Streaming', key))
      .find(item => item !== undefined && item !== '') ?? '';

    const bitrate: number = (this.settingsService.findSettingValue(output, 'Streaming', 'bitrate') as number)
      || (this.settingsService.findSettingValue(output, 'Streaming', 'VBitrate') as number);
    const outputResolution: string = (this.settingsService.findSettingValue(output, 'Streaming', 'RescaleRes') as string)
      || (this.settingsService.findSettingValue(video, 'Untitled', 'Output') as string);
    const encoderOptions = (this.settingsService.findSettingValue(output, 'Streaming', 'x264Settings') as string)
      || (this.settingsService.findSettingValue(output, 'Streaming', 'x264opts') as string);
    const rescaleOutput = this.settingsService.findSettingValue(
      output,
      'Streaming',
      'Rescale',
    ) as boolean;

    const resolutions = (
      this.settingsService.findSetting(video, 'Untitled', 'Output') as unknown as {
        options: { value: string }[];
      }
    ).options.map((option) => option.value);

    const hasCustomResolution = !resolutions.includes(outputResolution);

    return {
      encoder,
      preset,
      bitrate,
      outputResolution,
      encoderOptions,
      rescaleOutput,
      hasCustomResolution,
    };
  }

  private getRecordingEncoderSettings(
    output: ISettingsSubCategory[],
    video: ISettingsSubCategory[],
    mode: TOutputSettingsMode,
    streamingSettings: IStreamingEncoderSettings,
  ): IRecordingEncoderSettings {
    const path = mode === 'Simple'
      ? (this.settingsService.findSettingValue(output, 'Recording', 'FilePath') as string)
      : (this.settingsService.findSettingValue(output, 'Recording', 'RecFilePath') as string);

    const format = this.settingsService.findValidListValue(
      output,
      'Recording',
      'RecFormat',
    ) as EFileFormat;

    let encoder = obsEncoderToEncoderFamily(
      this.settingsService.findSettingValue(output, 'Recording', 'RecEncoder') as EObsSimpleEncoder,
    ) as EEncoderFamily;

    const outputResolution: string = (this.settingsService.findSettingValue(output, 'Recording', 'RecRescaleRes') as string)
      || (this.settingsService.findSettingValue(video, 'Untitled', 'Output') as string);

    const quality = this.settingsService.findValidListValue(output, 'Recording', 'RecQuality');

    let bitrate = 15000;

    if (mode === 'Simple') {
      // convert Quality to Bitrate in the Simple mode
      switch (quality) {
        case 'Small':
          bitrate = 15000;
          break;
        case 'HQ':
          bitrate = 30000;
          break;
        case 'Lossless':
          bitrate = 80000;
          break;
        case 'Stream':
          bitrate = streamingSettings.bitrate;
          encoder = streamingSettings.encoder;
          break;
      }
    } else {
      bitrate = (this.settingsService.findSettingValue(
        output,
        'Recording',
        'Recbitrate',
      ) as number | undefined) ?? 15000;
    }

    return {
      path,
      format,
      encoder,
      outputResolution,
      bitrate,
    };
  }

  /**
   * This method helps to simplify tuning the encoder's settings
   * This method can patch ONLY Advanced settings
   */
  setSettings(settingsPatch: IOutputSettingsPatch) {
    if (settingsPatch.mode) {
      this.settingsService.setSettingValue('Output', 'Mode', settingsPatch.mode);
    }
    const currentSettings = this.getSettings();

    if (settingsPatch.inputResolution) {
      const [width, height] = settingsPatch.inputResolution.split('x');
      this.videoSettingsService.setVideoSetting('baseWidth', Number(width));
      this.videoSettingsService.setVideoSetting('baseHeight', Number(height));
    }

    if (settingsPatch.streaming) {
      this.setStreamingEncoderSettings(currentSettings, settingsPatch.streaming);
    }

    if (settingsPatch.recording) {
      this.setRecordingEncoderSettings(currentSettings, settingsPatch.recording);
    }

    if (settingsPatch.replayBuffer) this.setReplayBufferSettings(settingsPatch.replayBuffer);
  }

  private setReplayBufferSettings(replayBufferSettings: Partial<IReplayBufferSettings>) {
    if (replayBufferSettings.enabled != null) {
      this.settingsService.setSettingValue('Output', 'RecRB', replayBufferSettings.enabled);
    }
    if (replayBufferSettings.time != null) {
      this.settingsService.setSettingValue('Output', 'RecRBTime', replayBufferSettings.time);
    }
  }

  private setStreamingEncoderSettings(
    currentSettings: IOutputSettings,
    settingsPatch: Partial<IStreamingEncoderSettings>,
  ) {
    if (settingsPatch.encoder) {
      if (currentSettings.mode === 'Advanced') {
        this.settingsService.setSettingValue(
          'Output',
          'Encoder',
          simpleEncoderToAdvancedEncoder(settingsPatch.encoder),
        );
      } else {
        this.settingsService.setSettingValue(
          'Output',
          'StreamEncoder',
          settingsPatch.encoder,
        );
      }
    }

    const encoder = settingsPatch.encoder || currentSettings.streaming.encoder;

    if (settingsPatch.outputResolution) {
      this.settingsService.setSettingValue('Video', 'Output', settingsPatch.outputResolution);
    }

    if (settingsPatch.preset) {
      // Refresh after changing Encoder: the new schema may expose preset2 or
      // the legacy supplier field. Never create a key absent from the form.
      const output = this.settingsService.getSettingsFormData('Output');
      const key = presetFields(encoder, currentSettings.mode === 'Simple')
        .find(field => {
          const setting = this.settingsService.findSetting(output, 'Streaming', field) as IObsListInput<string> | undefined;
          return setting?.options?.some(option => option.value === settingsPatch.preset);
        });
      if (key) this.settingsService.setSettingValue('Output', key, settingsPatch.preset);
    }

    if (settingsPatch.encoderOptions !== undefined && encoder === 'x264') {
      this.settingsService.setSettingValue(
        'Output',
        currentSettings.mode === 'Simple' ? 'x264Settings' : encoderFieldsMap[encoder].encoderOptions,
        settingsPatch.encoderOptions,
      );
    }

    if (settingsPatch.rescaleOutput !== undefined) {
      this.settingsService.setSettingValue('Output', 'Rescale', settingsPatch.rescaleOutput);
    }

    if (settingsPatch.bitrate !== undefined) {
      if (currentSettings.mode === 'Advanced') {
        this.settingsService.setSettingValue('Output', 'bitrate', settingsPatch.bitrate);
      } else {
        this.settingsService.setSettingValue('Output', 'VBitrate', settingsPatch.bitrate);
      }
    }
  }

  private setRecordingEncoderSettings(
    currentSettings: IOutputSettings,
    settingsPatch: Partial<IRecordingEncoderSettings>,
  ) {
    const mode = currentSettings.mode;
    if (settingsPatch.format) {
      this.settingsService.setSettingValue('Output', 'RecFormat', settingsPatch.format);
    }

    if (settingsPatch.path) {
      this.settingsService.setSettingValue(
        'Output',
        mode === 'Simple' ? 'FilePath' : 'RecFilePath',
        settingsPatch.path,
      );
    }

    if (settingsPatch.encoder) {
      this.settingsService.setSettingValue(
        'Output',
        'RecEncoder',
        mode === 'Simple' ? settingsPatch.encoder : simpleEncoderToAdvancedEncoder(settingsPatch.encoder),
      );
    }

    if (settingsPatch.bitrate) {
      this.settingsService.setSettingValue('Output', 'Recbitrate', settingsPatch.bitrate);
    }
  }
}
