import type { ISource } from '../../../../obs-api';

jest.mock('services/i18n/index', () => ({ $t: (_key: string, options: { fallback: string }) => options.fallback }));
jest.mock('../../../../obs-api', () => ({ EPropertyType: { Button: 8 } }));

import { getPropertiesFormData, setPropertiesFormData } from './ObsInput';

test('firstがundefinedでも空フォームを返す', () => {
  const source = { id: 'test', properties: { count: () => 1, first: () => undefined } };
  expect(getPropertiesFormData(source as unknown as ISource)).toEqual([]);
});

test('nextがundefinedになるまでプロパティを変換する', () => {
  const property = { name: 'test', type: 8, value: false, description: 'Test', next: () => undefined };
  const source = { id: 'test', properties: { count: () => 1, first: () => property } };
  expect(getPropertiesFormData(source as unknown as ISource)).toEqual([
    expect.objectContaining({ name: 'test', type: 'OBS_PROPERTY_BUTTON' }),
  ]);
});

test('消えたボタンや異なる種類のプロパティは押さない', () => {
  const source = { properties: { get: jest.fn().mockReturnValueOnce(undefined).mockReturnValueOnce({ type: 1 }) } };
  expect(() => setPropertiesFormData(source as unknown as ISource, [
    { name: 'missing', description: '', type: 'OBS_PROPERTY_BUTTON', value: true },
    { name: 'changed', description: '', type: 'OBS_PROPERTY_BUTTON', value: true },
  ])).not.toThrow();
});

test('候補外の保存値をフォーム更新時に書き換えない', () => {
  const update = jest.fn();
  const source = { update, get properties() { throw new Error('read must not update'); } };
  setPropertiesFormData(source as unknown as ISource, [{
    name: 'resolution', description: '', type: 'OBS_PROPERTY_LIST', value: '1234x567',
    options: [{ value: 'None', description: 'None' }],
  }]);
  expect(update).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledWith({ resolution: '1234x567' });
});
