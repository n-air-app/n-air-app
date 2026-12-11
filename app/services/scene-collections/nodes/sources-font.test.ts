jest.mock('util/font-info', () => ({ getFontInfo: jest.fn() }));
jest.mock('@sentry/vue', () => ({}));
jest.mock('services/audio', () => ({}));
jest.mock('services/font-library', () => ({}));
jest.mock('services/i18n', () => ({ $t: (s: string) => s }));
jest.mock('services/scenes', () => ({}));
jest.mock('services/sources', () => ({}));
jest.mock('services/utils', () => ({}));
jest.mock('services/core/injector', () => ({ Inject: () => () => {} }));
jest.mock('../../../../obs-api', () => ({ EFontStyle: { Bold: 1, Italic: 2 } }));
jest.mock('./node', () => ({ Node: class {} }));
jest.mock('./hotkeys', () => ({}));

const node = require('./sources').SourcesNode.prototype;
const parser = require('util/font-info');

beforeEach(() => jest.clearAllMocks());

test.each([
  [{ family_name: '検証フォント', italic: true, bold: true }, '検証フォント', 3],
  [undefined, 'Arial', 0],
])('repairs missing scene font metadata with replacement (%p)', (info, face, flags) => {
  parser.getFontInfo.mockReturnValue(info);
  const updateSettings = jest.fn();
  const item = { id: 'test', type: 'text_gdiplus', settings: { font: { size: 48 }, custom_font: 'C:\\font.ttf' } };
  node.checkTextSourceValidity.call({ sourcesService: { getSource: () => ({ updateSettings }) } }, item);
  expect(parser.getFontInfo).toHaveBeenCalledWith('C:\\font.ttf');
  expect(updateSettings).toHaveBeenCalledWith({ font: { size: 48, face, flags } });
});

test('preserves valid saved font settings without reparsing', () => {
  const getSource = jest.fn();
  const font = { face: 'Saved Family', flags: 3, size: 48 };
  const item = { id: 'test', type: 'text_gdiplus', settings: { font, custom_font: 'C:\\font.ttf' } };
  node.checkTextSourceValidity.call({ sourcesService: { getSource } }, item);
  expect(parser.getFontInfo).not.toHaveBeenCalled();
  expect(getSource).not.toHaveBeenCalled();
  expect(item.settings.font).toEqual(font);
});

export {};
