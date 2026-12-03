import { getKeyBindingIdentity } from './key-binding-identity';

test('modifier property order and omitted false values do not change identity', () => {
  const first = { key: 'KeyA', modifiers: { alt: true, ctrl: false, shift: true, meta: false } };
  const reordered = { modifiers: { meta: false, shift: true, ctrl: false, alt: true }, key: 'KeyA' };
  const omitted = { key: 'KeyA', modifiers: { shift: true, alt: true } };
  expect(getKeyBindingIdentity(first, 'registerKeydown'))
    .toBe(getKeyBindingIdentity(reordered, 'registerKeydown'));
  expect(getKeyBindingIdentity(first, 'registerKeyup'))
    .toBe(getKeyBindingIdentity(omitted, 'registerKeyup'));
});

test('key, event type and each modifier remain distinct', () => {
  const binding = { key: 'KeyA', modifiers: { alt: false, ctrl: false, shift: false, meta: false } };
  const identity = getKeyBindingIdentity(binding, 'registerKeydown');
  expect(getKeyBindingIdentity({ ...binding, key: 'KeyB' }, 'registerKeydown')).not.toBe(identity);
  expect(getKeyBindingIdentity(binding, 'registerKeyup')).not.toBe(identity);
  for (const modifier of ['alt', 'ctrl', 'shift', 'meta']) {
    expect(getKeyBindingIdentity({
      ...binding,
      modifiers: { ...binding.modifiers, [modifier]: true },
    }, 'registerKeydown')).not.toBe(identity);
  }
});
