jest.mock('services/core/service', () => ({ Service: class {} }));
jest.mock('services/core/injector', () => ({ Inject: () => () => {} }));
jest.mock('services/settings', () => ({ SettingsService: class {} }));
jest.mock('services/settings-v2/video', () => ({ VideoSettingsService: class {} }));

import { EEncoderFamily, obsEncoderToEncoderFamily, OutputSettingsService } from './output-settings';

function setup(mode: string, encoder: string, fields: Record<string, any>) {
  const service: any = Object.create(OutputSettingsService.prototype);
  const values: Record<string, any> = { Mode: mode, [mode === 'Simple' ? 'StreamEncoder' : 'Encoder']: encoder, ...fields };
  service.settingsService = {
    getSettingsFormData: jest.fn(() => []),
    findSettingValue: jest.fn((_form, _category, key) => values[key]),
    findValidListValue: jest.fn((_form, _category, key) => values[key]),
    findSetting: jest.fn((_form, _category, key) => key === 'Output'
      ? { options: [{ value: '1920x1080' }] } : key in values ? {
        value: values[key],
        options: (key === 'NVENCPreset2' || key === 'preset2'
          ? ['', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'] : [values[key]])
          .map(value => ({ value })),
      } : undefined),
    setSettingValue: jest.fn(),
  };
  return { service, settings: service.settingsService, values };
}

describe('OutputSettingsService encoder presets', () => {
  test.each([
    ['Advanced', 'jim_nvenc', { preset2: 'p7', preset: 'hq' }, 'preset2', 'p7'],
    ['Advanced', 'ffmpeg_nvenc', { preset: 'mq' }, 'preset', 'mq'],
    ['Simple', 'nvenc', { NVENCPreset2: 'p6', NVENCPreset: 'hp', Preset: 'veryfast' }, 'NVENCPreset2', 'p6'],
    ['Simple', 'nvenc', { NVENCPreset: 'hq' }, 'NVENCPreset', 'hq'],
    ['Simple', 'nvenc', { NVENCPreset2: '', NVENCPreset: 'mq' }, 'NVENCPreset', 'mq'],
    ['Advanced', 'obs_qsv11', { target_usage: 'TU1', preset: 'wrong' }, 'target_usage', 'TU1'],
    ['Advanced', 'obs_qsv11_v2', { target_usage: 'TU7', preset: 'wrong' }, 'target_usage', 'TU7'],
    ['Simple', 'qsv', { QSVPreset: 'quality' }, 'QSVPreset', 'quality'],
    ['Simple', 'obs_qsv11_v2', { QSVPreset: 'speed' }, 'QSVPreset', 'speed'],
    ['Advanced', 'amd_amf_h264', { QualityPreset: 'speed', Preset: 'wrong' }, 'QualityPreset', 'speed'],
    ['Advanced', 'h264_texture_amf', { preset: 'balanced', Preset: 'wrong' }, 'preset', 'balanced'],
    ['Simple', 'amd', { AMDPreset: 'quality', Preset: 'wrong' }, 'AMDPreset', 'quality'],
    ['Advanced', 'obs_x264', { preset: 'veryfast' }, 'preset', 'veryfast'],
    ['Simple', 'x264', { Preset: 'fast' }, 'Preset', 'fast'],
  ])('reads/writes %s %s registered field', (mode, encoder, fields, key, value) => {
    const { service, settings } = setup(mode as string, encoder as string, fields as Record<string, any>);
    const current = service.getStreamingEncoderSettings([], []);
    expect(current.preset).toBe(value);
    service.setStreamingEncoderSettings({ mode, streaming: current }, { preset: value });
    expect(settings.setSettingValue).toHaveBeenCalledWith('Output', key, value);
  });

  test('does not override unknown properties', () => {
    const { service, settings } = setup('Advanced', 'jim_nvenc', {});
    service.setStreamingEncoderSettings({ mode: 'Advanced', streaming: { encoder: EEncoderFamily.jim_nvenc } }, { preset: 'p5' });
    expect(settings.setSettingValue).not.toHaveBeenCalled();
  });

  test('selects a modern NVENC preset while retaining the legacy field', () => {
    const { service, settings } = setup('Simple', 'nvenc', { NVENCPreset2: '', NVENCPreset: 'mq' });
    service.setStreamingEncoderSettings({ mode: 'Simple', streaming: { encoder: EEncoderFamily.nvenc } }, { preset: 'p3' });
    expect(settings.setSettingValue).toHaveBeenCalledWith('Output', 'NVENCPreset2', 'p3');
    expect(settings.setSettingValue).not.toHaveBeenCalledWith('Output', 'NVENCPreset', 'p3');
  });

  test('refreshes the registered schema after changing encoder', () => {
    const { service, settings, values } = setup('Advanced', 'obs_x264', { preset: 'fast' });
    settings.setSettingValue.mockImplementation((_category: string, key: string) => {
      if (key === 'Encoder') { delete values.preset; values.preset2 = 'p5'; }
    });
    service.setStreamingEncoderSettings({ mode: 'Advanced', streaming: { encoder: EEncoderFamily.x264 } },
      { encoder: EEncoderFamily.jim_nvenc, preset: 'p6' });
    expect(settings.setSettingValue).toHaveBeenCalledWith('Output', 'preset2', 'p6');
  });

  test('keeps simple encoder aliases and x264 option key', () => {
    const { service, settings } = setup('Simple', 'x264', { Preset: 'fast' });
    service.setStreamingEncoderSettings({ mode: 'Simple', streaming: { encoder: EEncoderFamily.x264 } },
      { encoder: EEncoderFamily.nvenc });
    expect(settings.setSettingValue).toHaveBeenCalledWith('Output', 'StreamEncoder', 'nvenc');
    service.setStreamingEncoderSettings({ mode: 'Simple', streaming: { encoder: EEncoderFamily.x264 } },
      { encoderOptions: 'keyint=60' });
    expect(settings.setSettingValue).toHaveBeenCalledWith('Output', 'x264Settings', 'keyint=60');
    service.setRecordingEncoderSettings({ mode: 'Simple' }, { encoder: EEncoderFamily.nvenc });
    expect(settings.setSettingValue).toHaveBeenCalledWith('Output', 'RecEncoder', 'nvenc');
  });

  test.each([
    ['jim_hevc_nvenc', EEncoderFamily.jim_nvenc], ['jim_av1_nvenc', EEncoderFamily.jim_nvenc],
    ['h265_texture_amf', EEncoderFamily.amd], ['av1_texture_amf', EEncoderFamily.amd],
    ['obs_qsv11_av1', EEncoderFamily.qsv],
    ['obs_qsv11_v2', EEncoderFamily.qsv],
  ])('recognizes %s without treating it as x264', (id, family) => {
    expect(obsEncoderToEncoderFamily(id)).toBe(family);
  });
});
