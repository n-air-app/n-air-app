jest.mock('util/system-fonts', () => ({ getAvailableFontsSync: jest.fn() }));
jest.mock('obs-studio-node', () => ({ EFontStyle: { Bold: 1, Italic: 2 } }));
jest.mock('components/shared/Dropdown.vue', () => ({}));
jest.mock('./ObsFontSizeSelector.vue', () => ({}));

const component = require('./ObsSystemFontSelector.vue.ts').default;
const fonts = require('util/system-fonts');
const regular = { family: 'メイリオ', style: 'Regular', weight: 400, italic: false, oblique: false };
const boldItalic = { ...regular, style: 'Bold Italic', weight: 700, italic: true };

beforeEach(() => jest.clearAllMocks());

test('loads replacement descriptors without changing stored font selection', () => {
  fonts.getAvailableFontsSync.mockReturnValue([regular, boldItalic]);
  const value = { name: 'font', value: { face: 'メイリオ', size: 36, flags: 3 } };
  const state = component.data.call({ value });
  expect(state.fonts).toEqual([regular, boldItalic]);
  const ctx = {
    value,
    selectedFamily: { family: 'メイリオ', fonts: state.fonts },
    getFlagsFromFont: component.methods.getFlagsFromFont,
  };
  expect(component.computed.selectedFont.call(ctx)).toBe(boldItalic);
  expect(value.value).toEqual({ face: 'メイリオ', size: 36, flags: 3 });
});

test('preserves font family, size and OBS style flags when changing style', () => {
  const emitInput = jest.fn();
  component.methods.setFont.call({
    value: { name: 'font', value: { face: 'メイリオ', size: 36, flags: 0 } },
    $refs: { font: { value: regular } },
    getFlagsFromFont: component.methods.getFlagsFromFont,
    emitInput,
  }, { flags: component.methods.getFlagsFromFont(boldItalic) });
  expect(emitInput).toHaveBeenCalledWith({
    name: 'font', value: { face: 'メイリオ', path: '', size: 36, flags: 3 },
  });
});

test('missing saved family does not overwrite settings', () => {
  const value = { value: { face: 'Not Installed', flags: 0 } };
  const ctx = { value, fontsByFamily: {}, fontsToFamily: component.methods.fontsToFamily };
  const selectedFamily = component.computed.selectedFamily.call(ctx);
  expect(selectedFamily).toEqual({ family: '', fonts: [] });
  expect(component.computed.selectedFont.call({ ...ctx, selectedFamily })).toBeUndefined();
  expect(value.value.face).toBe('Not Installed');
});

export {};
