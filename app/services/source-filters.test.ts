jest.mock('components/obs/inputs/ObsInput', () => ({}));
jest.mock('services/i18n', () => ({ $t: (key: string) => key }));
jest.mock('services/core', () => ({ InitAfter: () => (target: unknown) => target }));
jest.mock('services/core/injector', () => ({ Inject: () => () => {} }));
jest.mock('services/core/service', () => ({ Service: class {} }));
jest.mock('services/sources', () => ({}));
jest.mock('services/windows', () => ({}));
jest.mock('util/sentry-obs-breadcrumb', () => ({}));
jest.mock('util/sentry-report', () => ({}));
jest.mock('obs/api', () => ({
  FilterFactory: { types: jest.fn(), create: jest.fn() },
  Global: { getOutputFlagsFromId: jest.fn() },
  ESourceOutputFlags: { Audio: 2, Video: 1, Async: 4 },
}));

const service = require('./source-filters').SourceFiltersService.prototype;
const obs = require('obs/api');
const versioned = ['mask_filter', 'color_filter', 'color_key_filter', 'sharpness_filter', 'chroma_key_filter', 'noise_suppress_filter'];

beforeEach(() => jest.clearAllMocks());

test('追加候補は現行IDだけを選び、登録済みの対象外filterは警告しない', () => {
  obs.FilterFactory.types.mockReturnValue([
    ...versioned, ...versioned.map((id) => `${id}_v2`), 'crop_filter', 'hdr_tonemap_filter',
  ]);
  obs.Global.getOutputFlagsFromId.mockReturnValue(1);
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const types = service.getTypes();
    expect(types.map((item: { type: string }) => item.type)).toEqual([
      'mask_filter_v2', 'crop_filter', 'color_filter_v2', 'color_key_filter_v2',
      'sharpness_filter_v2', 'chroma_key_filter_v2', 'noise_suppress_filter_v2',
    ]);
    expect(types[2].description).toBe('filters.color');
    expect(obs.FilterFactory.types).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
  }
});

test('音声と非同期映像の適用条件を維持する', () => {
  const target = {
    sourcesService: { getSource: () => ({ audio: false, video: true, async: false }) },
    getTypes: () => [
      { type: 'color_filter_v2', video: true, audio: false, async: false },
      { type: 'async_delay_filter', video: true, audio: false, async: true },
      { type: 'gain_filter', video: false, audio: true, async: false },
    ],
  };
  expect(service.getTypesForSource.call(target, 'source')).toEqual([target.getTypes()[0]]);
  target.sourcesService.getSource = () => ({ audio: true, video: false, async: false });
  expect(service.getTypesForSource.call(target, 'source')).toEqual([target.getTypes()[2]]);
});

test.each(['color_filter', 'color_filter_v2'])('保存済みfilter %s はIDを変換せず生成する', (id) => {
  const filter = { update: jest.fn(), release: jest.fn() };
  const input = { addFilter: jest.fn(), findFilter: jest.fn(() => filter) };
  obs.FilterFactory.create.mockReturnValue(filter);
  const filtersChanged = { next: jest.fn(() => expect(filter.release).toHaveBeenCalledTimes(1)) };
  const target = { sourcesService: { getSource: () => ({ getObsInput: () => input }) }, filtersChanged };
  const settings = { opacity: 50 };
  expect(service.add.call(target, 'source', id, 'Saved', settings)).toBe(filter);
  expect(obs.FilterFactory.create).toHaveBeenCalledWith(id, 'Saved', settings);
  expect(filter.release).toHaveBeenCalledTimes(1);
  expect(filter.update).not.toHaveBeenCalled();
  expect(filtersChanged.next).toHaveBeenCalledWith('source');
});

export {};

test('filter追加が拒否されても生成参照を解放する', () => {
  const filter = { release: jest.fn() };
  const filtersChanged = { next: jest.fn() };
  obs.FilterFactory.create.mockReturnValue(filter);
  expect(() => service.add.call({
    sourcesService: { getSource: () => ({ getObsInput: () => ({ addFilter: () => { throw new Error('rejected'); } }) }) },
    filtersChanged,
  }, 'source', 'color_filter', 'Saved', {})).toThrow('rejected');
  expect(filter.release).toHaveBeenCalledTimes(1);
  expect(filtersChanged.next).not.toHaveBeenCalled();
});

test('保存snapshotはsave hook後の設定を取得する', () => {
  const filter = { id: 'vst_filter', name: 'VST', enabled: false, settings: { chunk_data: 'old' }, save: jest.fn() };
  filter.save.mockImplementation(() => { filter.settings = { chunk_data: 'edited' }; });
  const result = service.getFilterSnapshots.call({
    sourcesService: { getSource: () => ({ getObsInput: () => ({ filters: [filter] }) }) },
  }, 'source');
  expect(result).toEqual([{ type: 'vst_filter', name: 'VST', visible: false, settings: { chunk_data: 'edited' } }]);
});

test('貼付はdisabled・重複名回避・sidechainのID対応を保持する', () => {
  const add = jest.fn();
  const settings = { sidechain_source: 'old-mic' };
  service.pasteFilters.call({ add, suggestName: () => 'Compressor (2)' }, 'source', [
    { type: 'compressor_filter', name: 'Compressor', visible: false, settings },
  ], { 'old-mic': 'new-mic' });
  expect(add).toHaveBeenCalledWith('source', 'compressor_filter', 'Compressor (2)', { sidechain_source: 'new-mic' }, false);
  expect(settings.sidechain_source).toBe('old-mic');
});

test.each([false, true])('ゲインフィルターの貼付は有効状態 %s を反映してから一度だけ通知する', (visible) => {
  const filter = { enabled: true, id: 'gain_filter', name: 'Gain', settings: { db: 6 }, release: jest.fn() };
  const attached: Array<typeof filter> = [];
  const input = {
    filters: attached,
    addFilter: jest.fn((added: typeof filter) => {
      expect(added.enabled).toBe(visible);
      attached.push(added);
    }),
    findFilter: (name: string) => attached.find(added => added.name === name),
  };
  obs.FilterFactory.create.mockReturnValue(filter);
  const sourcesService = { getSource: () => ({ getObsInput: () => input }) };
  const filtersChanged = { next: jest.fn((sourceId: string) => {
    expect(service.getFilters.call({ sourcesService }, sourceId)).toEqual([
      { type: 'gain_filter', name: 'Gain', visible, settings: { db: 6 } },
    ]);
  }) };

  service.pasteFilters.call({ sourcesService, filtersChanged, add: service.add, suggestName: () => 'Gain' }, 'source', [
    { type: 'gain_filter', name: 'Gain', visible, settings: { db: 6 } },
  ]);

  expect(filtersChanged.next).toHaveBeenCalledTimes(1);
  expect(filtersChanged.next).toHaveBeenCalledWith('source');
});

test('復元用IDには旧版と現行版を両方含める', () => {
  obs.FilterFactory.types.mockReturnValue([...versioned, ...versioned.map((id) => `${id}_v2`)]);
  expect(service.getRestorableTypes()).toEqual(expect.arrayContaining([...versioned, ...versioned.map((id) => `${id}_v2`)]));
});

test('追加候補が空でもフォーム取得は失敗しない', () => {
  expect(service.getAddNewFormData.call({ getTypesForSource: () => [] }, 'source').type)
    .toEqual(expect.objectContaining({ value: undefined, enabled: false, options: [] }));
});

test.each([['S1', 2, ['A1', 'S2', 'S1', 'S3']], ['S3', -2, ['S1', 'S3', 'A1', 'S2']]])(
  '混在filter %s の移動はAsync種別を飛び越えても指定位置を維持する',
  (name, delta, expected) => {
    const filters = ['S1', 'A1', 'S2', 'S3'].map((filterName) => ({ name: filterName }));
    const liveOrder = filters.slice();
    const input = {
      filters,
      setFilterOrder: jest.fn((filter, movement) => {
        expect(movement).toBe(2); // Top, unlike Up/Down, does not skip Async classes.
        liveOrder.splice(liveOrder.indexOf(filter), 1);
        liveOrder.unshift(filter);
      }),
    };
    const filtersChanged = { next: jest.fn() };
    service.setOrder.call({ sourcesService: { getSource: () => ({ getObsInput: () => input }) }, filtersChanged }, 'source', name, delta);
    expect(liveOrder.map((filter) => filter.name)).toEqual(expected);
    expect(filtersChanged.next).toHaveBeenCalledWith('source');
  },
);

test.each([Infinity, NaN, 0.5])('無効な移動距離 %s を拒否する', (delta) => {
  expect(() => service.setOrder.call({}, 'source', 'Filter', delta)).toThrow('finite integer');
});

test('存在しないfilterと範囲外移動を拒否し、同じ位置では変更しない', () => {
  const input = { filters: [{ name: 'Filter' }], setFilterOrder: jest.fn() };
  const target = { sourcesService: { getSource: () => ({ getObsInput: () => input }) } };
  expect(() => service.setOrder.call(target, 'source', 'Missing', 0)).toThrow('Filter not found');
  expect(() => service.setOrder.call(target, 'source', 'Filter', 1)).toThrow('out of range');
  service.setOrder.call(target, 'source', 'Filter', 0);
  expect(input.setFilterOrder).not.toHaveBeenCalled();
});
