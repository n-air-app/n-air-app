jest.mock('util/windows-native', () => ({
  pickScreenColor: jest.fn(),
}));
jest.mock('@electron/remote', () => ({ dialog: { showErrorBox: jest.fn() } }));
jest.mock('services/utils', () => ({ __esModule: true, default: {} }));
jest.mock('./ColorPicker.vue', () => ({}));

const util = require('util/windows-native');
const loadComponent = () => require('./ObsColorInput.vue.ts').default;
function context(component: any) {
  return {
    hexToRGB: component.methods.hexToRGB,
    setValue: jest.fn(),
    closePicker: jest.fn(),
    pickerVisible: true,
    onDocumentMouseDown: jest.fn(),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

test('accepts native screen color with opaque alpha', async () => {
  const component = loadComponent();
  const ctx = context(component);
  const open = jest.fn().mockResolvedValue('#123456');
  util.pickScreenColor.mockImplementation(open);
  const pending = component.methods.startEyedropper.call(ctx);
  expect(open).toHaveBeenCalledWith(expect.any(AbortSignal));
  await pending;
  expect(ctx.setValue).toHaveBeenCalledWith({ r: 18, g: 52, b: 86, a: 1 });
  expect(ctx.closePicker).toHaveBeenCalledTimes(1);
});

test('cancelled selection is ignored and permits another selection', async () => {
  const component = loadComponent();
  const ctx = context(component);
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  const open = jest.fn().mockRejectedValue({ name: 'AbortError' });
  util.pickScreenColor.mockImplementation(open);
  await component.methods.startEyedropper.call(ctx);
  await component.methods.startEyedropper.call(ctx);
  expect(open).toHaveBeenCalledTimes(2);
  expect(ctx.setValue).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
  error.mockRestore();
});

test('failed native requests report errors without legacy fallback', async () => {
  const component = loadComponent();
  const ctx = context(component);
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  util.pickScreenColor.mockRejectedValue(new Error('picker failure'));
  await component.methods.startEyedropper.call(ctx);
  expect(error).toHaveBeenCalledTimes(1);
  expect(require('@electron/remote').dialog.showErrorBox).toHaveBeenCalledWith(
    '画面の色を取得できません', expect.stringContaining('カラーパレット'),
  );
  expect(ctx.setValue).not.toHaveBeenCalled();
  error.mockRestore();
});

test('unmount aborts selection and a late result cannot update a destroyed component', async () => {
  const component = loadComponent();
  const ctx = context(component);
  let resolve!: (value: string) => void;
  const open = jest.fn((_signal: AbortSignal) => new Promise<string>(done => { resolve = done; }));
  util.pickScreenColor.mockImplementation(open);
  const pending = component.methods.startEyedropper.call(ctx);
  await component.methods.startEyedropper.call(ctx);
  expect(open).toHaveBeenCalledTimes(1);
  const removeEventListener = jest.fn();
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { removeEventListener } });
  component.beforeUnmount.call(ctx);
  expect(open.mock.calls[0][0].aborted).toBe(true);
  resolve('#123456');
  await pending;
  expect(ctx.setValue).not.toHaveBeenCalled();
  Reflect.deleteProperty(globalThis, 'document');
});

test('unmount aborts selection and ignores a late failure without reporting an error', async () => {
  const component = loadComponent();
  const ctx = context(component);
  let reject!: (error: Error) => void;
  util.pickScreenColor.mockImplementation(() => new Promise((_resolve, fail) => { reject = fail; }));
  const pending = component.methods.startEyedropper.call(ctx);
  const removeEventListener = jest.fn();
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { removeEventListener } });
  component.beforeUnmount.call(ctx);
  reject(new Error('late failure'));
  await pending;
  expect(require('@electron/remote').dialog.showErrorBox).not.toHaveBeenCalled();
  expect(ctx.setValue).not.toHaveBeenCalled();
  Reflect.deleteProperty(globalThis, 'document');
});
