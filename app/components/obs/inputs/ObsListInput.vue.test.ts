jest.mock('components/shared/Dropdown.vue', () => ({}));

const component = require('./ObsListInput.vue.ts').default;
const options = [
  { value: 0, description: 'Auto', enabled: true },
  { value: 1, description: 'DXGI' },
  { value: 2, description: 'WGC', enabled: false },
];

test('非対応の方式を選択候補から除外する', () => {
  expect(component.computed.selectableOptions.call({ value: { options } })).toEqual(options.slice(0, 2));
});

test('保存済みの方式は自動に変更せず保持する', () => {
  expect(component.computed.currentValue.call({ value: { options, value: 2 } })).toEqual(options[2]);
});

test('方式の数値を保持し非対応候補からの入力を無視する', () => {
  const ctx = { value: { options, value: 0 }, emitInput: jest.fn() };
  component.methods.onInputHandler.call(ctx, options[1]);
  expect(ctx.emitInput).toHaveBeenCalledWith({ ...ctx.value, value: 1 });
  component.methods.onInputHandler.call(ctx, options[2]);
  expect(ctx.emitInput).toHaveBeenCalledTimes(1);
});
