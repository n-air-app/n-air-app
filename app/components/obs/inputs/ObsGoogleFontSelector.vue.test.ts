jest.mock('util/font-info', () => ({ getFontInfo: jest.fn() }));
jest.mock('obs-studio-node', () => ({ EFontStyle: { Bold: 1, Italic: 2 } }));
jest.mock('components/shared/Dropdown.vue', () => ({}));
jest.mock('./ObsFontSizeSelector.vue', () => ({}));
jest.mock('services/font-library', () => ({ FontLibraryService: { instance: jest.fn() } }));

const component = require('./ObsGoogleFontSelector.vue.ts').default;
const parser = require('util/font-info');
const library = require('services/font-library').FontLibraryService;

beforeEach(() => jest.clearAllMocks());

test.each([
  [{ family_name: '検証フォント', italic: true, bold: true }, '検証フォント', 3],
  [undefined, 'Arial', 0],
])('uses replacement font info and preserves fallback (%p)', async (info, face, flags) => {
  parser.getFontInfo.mockReturnValue(info);
  const findStyle = jest.fn().mockResolvedValue({ file: 'font.ttf' });
  const downloadFont = jest.fn().mockResolvedValue('C:\\fonts\\font.ttf');
  library.instance.mockReturnValue({ findStyle, downloadFont });
  const ctx = {
    value: { face: 'Old Font', size: 42, path: '', flags: 0 },
    selectedFamily: 'Test Family',
    selectedStyle: '',
    isLoading: false,
    actualFamily: '',
    actualStyle: 0,
    emitInput: jest.fn(),
  };
  component.methods.setStyle.call(ctx, 'Bold Italic');
  await Promise.resolve();
  await Promise.resolve();
  expect(parser.getFontInfo).toHaveBeenCalledWith('C:\\fonts\\font.ttf');
  expect(ctx.emitInput).toHaveBeenCalledWith({ face, size: 42, path: 'C:\\fonts\\font.ttf', flags });
  expect(ctx.isLoading).toBe(false);
});

export {};
