jest.mock('@sentry/vue', () => ({}));
jest.mock('services/audio', () => ({}));
jest.mock('services/font-library', () => ({}));
jest.mock('services/i18n', () => ({ $t: (key: string) => key }));
jest.mock('services/scenes', () => ({}));
jest.mock('services/sources', () => ({}));
jest.mock('services/utils', () => ({}));
jest.mock('util/font-info', () => ({}));
jest.mock('services/core/injector', () => ({ Inject: () => () => {} }));
jest.mock('./node', () => ({ Node: class {} }));
jest.mock('./hotkeys', () => ({}));
jest.mock('./sources-util', () => ({ applyPathConvertForPreset: (_type: string, settings: object) => settings }));
jest.mock('../../../../obs-api', () => ({
  InputFactory: { create: jest.fn() },
  FilterFactory: { create: jest.fn() },
  EDeinterlaceMode: { Disable: 0 },
  EDeinterlaceFieldOrder: { Top: 0 },
}));

const node = require('./sources').SourcesNode.prototype;
const obs = require('../../../../obs-api');

beforeEach(() => jest.clearAllMocks());

function context(filters: object[] = []) {
  return {
    data: { items: [{ id: 'test', name: 'Test', type: 'image_source', settings: {}, filters: { items: filters } }] },
    clearLoadErrors: jest.fn(),
    sanitizeSources: jest.fn(),
    addLoadError: jest.fn(),
    sourcesService: { addSource: jest.fn(() => { throw new Error('configuration failure'); }) },
  };
}

test('生成がnullの場合はロードエラーを記録して登録しない', async () => {
  obs.InputFactory.create.mockReturnValue(null);
  const target = context();
  await node.load.call(target, {});
  expect(target.addLoadError).toHaveBeenCalledWith(expect.objectContaining({
    type: 'source', id: 'test', error: expect.any(Error),
  }));
  expect(target.sourcesService.addSource.mock.calls).toHaveLength(0);
});

test('フィルター追加の例外でも一時フィルターを解放する', async () => {
  const input = { audioMixers: 0, addFilter: jest.fn(() => { throw new Error('filter failure'); }) };
  const filter = { enabled: true, release: jest.fn() };
  obs.InputFactory.create.mockReturnValue(input);
  obs.FilterFactory.create.mockReturnValue(filter);
  const target = context([{ type: 'mask_filter', name: 'Mask', settings: {} }]);
  await node.load.call(target, {});
  expect(filter.release).toHaveBeenCalledTimes(1);
  expect(target.addLoadError).toHaveBeenCalledWith(expect.objectContaining({ type: 'filter', id: 'test' }));
  expect(target.sourcesService.addSource.mock.calls).toHaveLength(1);
});

test('入力の初期設定失敗時は登録せず生成参照を解放する', async () => {
  const release = jest.fn();
  obs.InputFactory.create.mockReturnValue({
    get audioMixers() { throw new Error('settings failure'); }, release,
  });
  const target = context();
  await node.load.call(target, {});
  expect(release).toHaveBeenCalledTimes(1);
  expect(target.sourcesService.addSource.mock.calls).toHaveLength(0);
  expect(target.addLoadError).toHaveBeenCalledTimes(1);
});

export {};
