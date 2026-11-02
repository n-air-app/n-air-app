jest.mock('util/font-info', () => ({ getFontInfo: jest.fn() }));
jest.mock('obs-studio-node', () => ({ EFontStyle: { Bold: 1, Italic: 2 } }));
jest.mock('services/core/injector', () => ({ Inject: () => () => {} }));
jest.mock('services/customization', () => ({}));
jest.mock('services/font-library', () => ({}));
jest.mock('services/i18n', () => ({ $t: (s: string) => s }));
jest.mock('services/user', () => ({}));
jest.mock('./properties-manager', () => ({ PropertiesManager: class {} }));

const manager = require('./default-manager').DefaultManager.prototype;
const parser = require('util/font-info');

beforeEach(() => jest.clearAllMocks());

test.each([
  [{ family_name: '検証フォント', italic: true, bold: true }, { face: '検証フォント', size: 36, flags: 3 }],
  [undefined, { face: 'Arial', flags: 0 }],
])('restores downloaded font metadata through replacement (%p)', async (info, font) => {
  parser.getFontInfo.mockReturnValue(info);
  const update = jest.fn();
  const ctx = {
    destroyed: false,
    obsSource: {
      id: 'text_gdiplus',
      settings: { custom_font: 'C:\\missing-font.ttf', font: { face: 'Old Font', size: 36, flags: 0 } },
      update,
    },
    fontLibraryService: { downloadFont: jest.fn().mockResolvedValue('C:\\downloaded-font.ttf') },
  };
  await manager.downloadGoogleFont.call(ctx);
  expect(parser.getFontInfo).toHaveBeenCalledWith('C:\\downloaded-font.ttf');
  expect(update).toHaveBeenCalledWith({ custom_font: info ? 'C:\\downloaded-font.ttf' : null, font });
});

test('does not parse or update a source destroyed during font download', async () => {
  const ctx = {
    destroyed: true,
    obsSource: { id: 'text_gdiplus', settings: { custom_font: 'C:\\missing-font.ttf' }, update: jest.fn() },
    fontLibraryService: { downloadFont: jest.fn().mockResolvedValue('C:\\downloaded-font.ttf') },
  };
  await manager.downloadGoogleFont.call(ctx);
  expect(parser.getFontInfo).not.toHaveBeenCalled();
  expect(ctx.obsSource.update).not.toHaveBeenCalled();
});

export {};
