import { SourcesNode } from './sources';

jest.mock('electron', () => ({}));
jest.mock('@electron/remote', () => ({}));
jest.mock('services/font-library', () => ({}));
jest.mock('util/font-info', () => ({}));
jest.mock('@sentry/vue', () => ({ captureEvent: jest.fn() }));
jest.mock('services/core/injector', () => ({ Inject: () => () => {} }));
jest.mock('services/i18n', () => ({ $t: (key: string) => key }));
jest.mock('services/audio', () => ({
  AudioService: { msToTimeSpec: jest.fn(), timeSpecToMs: jest.fn() },
  DEFAULT_AUDIO_MIXERS: 255,
}));
jest.mock('services/scenes', () => ({}));
jest.mock('services/sources', () => ({ isNoAudioPropertiesManagerType: () => false }));
jest.mock('services/utils', () => ({ __esModule: true, default: { isDevMode: () => false } }));
jest.mock('./hotkeys', () => ({
  HotkeysNode: class {
    save = async () => {};
  },
}));
jest.mock('./sources-util', () => ({
  applyPathConvertForPreset: (_type: string, settings: unknown) => settings,
  unapplyPathConvertForPreset: (_type: string, settings: unknown) => settings,
}));

const mockCreate = jest.fn();
jest.mock('obs/api', () => ({
  InputFactory: { create: (...args: unknown[]) => mockCreate(...args) },
  EDeinterlaceMode: { Disable: 0 },
  EDeinterlaceFieldOrder: { Top: 0 },
}));

const { captureEvent } = jest.requireMock('@sentry/vue') as { captureEvent: jest.Mock };

const RTVC = {
  id: 'nair-rtvc-source_1',
  name: 'ボイスチェンジャー',
  type: 'nair-rtvc-source',
  settings: { device: 'default' },
  volume: 0.8,
  muted: true,
  forceMono: true,
  syncOffset: { sec: 0, nsec: 100 },
  audioMixers: 3,
  monitoringType: 1,
  mixerHidden: true,
  filters: { items: [] as unknown[] },
  hotkeys: { load: async () => {}, data: { items: [{ actionName: 'TOGGLE_MUTE' }] } },
};

// 読み込んでから保存し、保存されるデータを返す
async function loadAndSave(rtvcAvailable: boolean, item: Record<string, unknown> = RTVC) {
  // OBS が作る代わりのソースは、設定した音量を保持しない
  const obsInput = {
    audioMixers: 255,
    get volume() {
      return 0;
    },
    set volume(_v: number) {},
    muted: false,
    settings: item.settings,
    filters: [] as unknown[],
    save: jest.fn(),
  };
  mockCreate.mockReturnValue(obsInput);
  const source = {
    sourceId: item.id,
    name: item.name,
    type: item.type,
    getObsInput: () => obsInput,
    getPropertiesManagerType: () => 'default',
    getPropertiesManagerSettings: () => ({}),
  };
  const services = {
    sourcesService: {
      isRtvcAvailable: () => rtvcAvailable,
      addSource: jest.fn(),
      getSource: () => source,
      sources: [source],
    },
    scenesService: { getSceneItems: () => [{ sourceId: item.id }] },
    audioService: { getSource: (): undefined => undefined, state: { audioSources: {} } },
  };

  const loader = Object.assign(new SourcesNode(), services) as any;
  loader.data = { items: [item] };
  await loader.load({});

  // 保存は別のノードで行われる
  const saver = Object.assign(new SourcesNode(), services) as any;
  await saver.save({});
  return saver.data.items[0];
}

describe('ボイスチェンジャーのソースの音声の設定', () => {
  beforeEach(() => {
    mockCreate.mockReset();
    captureEvent.mockReset();
  });

  test('使えない環境で読み込んで保存しても、元の値が残る', async () => {
    expect(await loadAndSave(false)).toMatchObject({
      volume: 0.8,
      muted: true,
      hotkeys: { data: { items: [{ actionName: 'TOGGLE_MUTE' }] } },
      forceMono: true,
      syncOffset: { sec: 0, nsec: 100 },
      audioMixers: 3,
      monitoringType: 1,
      mixerHidden: true,
    });
    expect(captureEvent).not.toHaveBeenCalled();
  });

  test('使える環境では、OBS の値を保存する', async () => {
    // 前の読み込みで覚えた値が残っていても使わない
    await loadAndSave(false);
    expect((await loadAndSave(true)).volume).toBe(0);
  });

  test('ほかの種類のソースには影響しない', async () => {
    const saved = await loadAndSave(false, { ...RTVC, id: 'ndi_source_1', type: 'ndi_source' });
    expect(saved.volume).toBe(0);
  });
});
