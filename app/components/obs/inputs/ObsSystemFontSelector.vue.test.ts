jest.mock('util/system-fonts', () => ({ getAvailableFonts: jest.fn() }));
jest.mock('util/sentry-report', () => ({ SentryReport: { error: jest.fn() } }));
jest.mock('components/shared/Dropdown.vue', () => ({}));
jest.mock('./ObsFontSizeSelector.vue', () => ({}));

const component = require('./ObsSystemFontSelector.vue.ts').default;
const fonts = require('util/system-fonts');
const { SentryReport } = require('util/sentry-report');
const regular = { family: 'メイリオ', style: 'Regular', weight: 400, italic: false, oblique: false };
const boldItalic = { ...regular, style: 'Bold Italic', weight: 700, italic: true };

beforeEach(() => jest.clearAllMocks());

test('loads replacement descriptors without changing stored font selection', async () => {
  fonts.getAvailableFonts.mockResolvedValue([regular, boldItalic]);
  const value = { name: 'font', value: { face: 'メイリオ', size: 36, flags: 3 } };
  const state = component.data.call({ value });
  expect(state).toMatchObject({ fonts: [], fontsLoading: true });
  await component.methods.loadFonts.call(state);
  expect(state.fontsLoading).toBe(false);
  expect(state.fonts).toEqual([regular, boldItalic]);
  const ctx = {
    value,
    selectedFamily: { family: 'メイリオ', fonts: state.fonts },
    getFlagsFromFont: component.methods.getFlagsFromFont,
  };
  expect(component.computed.selectedFont.call(ctx)).toBe(boldItalic);
  expect(value.value).toEqual({ face: 'メイリオ', size: 36, flags: 3 });
});

test('a failed enumeration is reported without breaking the form', async () => {
  const error = new Error('ETIMEDOUT');
  fonts.getAvailableFonts.mockRejectedValue(error);
  const state = component.data.call({ value: { name: 'font' } });
  await component.methods.loadFonts.call(state);
  expect(state).toMatchObject({ fonts: [], fontsLoading: false });
  expect(SentryReport.error).toHaveBeenCalledWith('ObsSystemFontSelector', 'loadFonts', error);
});

test('changing the size keeps the saved font while the list is unavailable', () => {
  const emitInput = jest.fn();
  component.methods.setFont.call({
    value: { name: 'font', value: { face: 'Not Installed', size: 36, flags: 3 } },
    $refs: { font: { value: undefined } },
    getFlagsFromFont: component.methods.getFlagsFromFont,
    emitInput,
  }, { size: 48 });
  expect(emitInput).toHaveBeenCalledWith({
    name: 'font', value: { face: 'Not Installed', path: '', size: 48, flags: 3 },
  });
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
