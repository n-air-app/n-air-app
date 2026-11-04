const { parseArguments } = require('./test-e2e');

test('no selectors means all E2E/API files', () => {
  expect(parseArguments(['bridge'])).toEqual({ backend: 'bridge', pattern: undefined, files: [] });
});

test.each(['--test-name-pattern', '--test-name-pattern=^Duplicate scene$'])('accepts focused selection with %s', option => {
  const selector = option.includes('=') ? [option] : [option, '^Duplicate scene$'];
  expect(parseArguments(['bridge', '--', ...selector, 'scenes.js']))
    .toEqual({ backend: 'bridge', pattern: '^Duplicate scene$', files: ['scenes.js'] });
});

test.each([
  ['unknown'], ['bridge', '--unknown'], ['bridge', '--test-name-pattern'],
  ['bridge', '--test-name-pattern=['],
  ['bridge', '--test-name-pattern=a', '--test-name-pattern=b'],
])('rejects invalid arguments: %j', (...args) => {
  expect(() => parseArguments(args)).toThrow();
});
