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
