jest.mock('services/scenes', () => ({}));
jest.mock('services/utils', () => ({}));
jest.mock('util/sentry-obs-breadcrumb', () => ({}));
jest.mock('../core', () => ({
  Inject: () => () => {}, mutation: () => () => {}, ServiceHelper: () => () => {},
}));
jest.mock('./index', () => ({}));
jest.mock('../../../obs-api', () => ({ EPropertyType: { Button: 8 } }));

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
