jest.mock('services/scenes', () => ({}));
jest.mock('services/utils', () => ({}));
jest.mock('util/sentry-obs-breadcrumb', () => ({}));
jest.mock('../core', () => ({
  Inject: () => () => {}, mutation: () => () => {}, ServiceHelper: () => () => {},
}));
jest.mock('./index', () => ({}));
jest.mock('../../../obs-api', () => ({
  EPropertyType: { Button: 8 },
}));

const source = require('./source').Source.prototype;

test.each([undefined, { get: () => undefined }, { get: () => ({ type: 1 }) }])(
  'refreshは更新ボタンを持たないソースで何もしない (%p)', (properties) => {
    expect(() => source.refresh.call({ getObsInput: () => ({ properties }) })).not.toThrow();
  },
);

test('refreshは更新ボタンに現在の入力を渡す', () => {
  const buttonClicked = jest.fn();
  const input = { properties: { get: () => ({ type: 8, buttonClicked }) } };
  source.refresh.call({ getObsInput: () => input });
  expect(buttonClicked).toHaveBeenCalledWith(input);
});

export {};

function setupDuplicate() {
  const duplicate = { sourceId: 'copy' };
  const settings = { nested: { file: 'source.mp4' } };
  const managerSettings = { nested: { replay: true } };
  const context = {
    name: 'Source', type: 'ffmpeg_source', doNotDuplicate: false,
    getSettings: jest.fn(() => settings),
    getPropertiesManagerType: () => 'replay',
    getPropertiesManagerSettings: () => managerSettings,
    sourcesService: { createSource: jest.fn(() => duplicate) },
    getObsInput: jest.fn(),
    sourceFiltersService: { getFilterSnapshots: jest.fn(), pasteFilters: jest.fn() },
    audioService: { setSettings: jest.fn(), setFader: jest.fn() },
  };
  return { context, duplicate, settings, managerSettings };
}

test.each(['copy', undefined])('複製は元の設定とproperties managerだけを作成先に渡す (id=%p)', (id) => {
  const { context, duplicate, settings, managerSettings } = setupDuplicate();
  expect(source.duplicate.call(context, id)).toBe(duplicate);
  expect(context.sourcesService.createSource).toHaveBeenCalledTimes(1);
  expect(context.sourcesService.createSource).toHaveBeenCalledWith('Source', 'ffmpeg_source', settings, {
    sourceId: id, propertiesManager: 'replay', propertiesManagerSettings: managerSettings,
  });
  expect(context.getObsInput).not.toHaveBeenCalled();
  expect(context.sourceFiltersService.getFilterSnapshots).not.toHaveBeenCalled();
  expect(context.sourceFiltersService.pasteFilters).not.toHaveBeenCalled();
  expect(context.audioService.setSettings).not.toHaveBeenCalled();
  expect(context.audioService.setFader).not.toHaveBeenCalled();
});

test('複製禁止ソースは設定取得や作成を行わない', () => {
  const { context } = setupDuplicate();
  context.doNotDuplicate = true;
  expect(source.duplicate.call(context)).toBeNull();
  expect(context.getSettings).not.toHaveBeenCalled();
  expect(context.sourcesService.createSource).not.toHaveBeenCalled();
});
