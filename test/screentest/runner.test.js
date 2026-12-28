const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { screenshotCommand, runScreenshots } = require('./runner');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nair screentest 日本語 & '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, 'test-dist', 'test', 'screentest', 'tests');
  fs.mkdirSync(directory, { recursive: true });
  return { root, directory };
}

test('enumerates only compiled files in sorted order through the official E2E wrapper', t => {
  const { root, directory } = fixture(t);
  for (const file of ['windows.js', 'editor.js.map', 'source props & 日本語.js', 'editor.js']) {
    fs.writeFileSync(path.join(directory, file), '');
  }
  fs.mkdirSync(path.join(directory, 'nested.js'));
  assert.deepEqual(screenshotCommand(root), {
    executable: process.execPath,
    args: [
      path.join(root, 'bin', 'test-e2e.js'), 'bridge',
      ...['editor.js', 'source props & 日本語.js', 'windows.js'].map(file => path.join(directory, file)),
    ],
    options: { cwd: root, stdio: 'inherit' },
  });
});

test('empty compiled selection fails closed instead of running default E2E/API tests', t => {
  const { root, directory } = fixture(t);
  fs.writeFileSync(path.join(directory, 'editor.js.map'), '');
  fs.mkdirSync(path.join(directory, 'nested.js'));
  assert.throws(() => runScreenshots(root, () => assert.fail('must not spawn')), /No compiled screentests/);
});

test('missing compiled directory fails before spawning', t => {
  const { root, directory } = fixture(t);
  fs.rmSync(directory, { recursive: true });
  assert.throws(() => runScreenshots(root, () => assert.fail('must not spawn')), { code: 'ENOENT' });
});

for (const status of [0, 7, null]) {
  test(`synchronous wrapper execution preserves status ${status}`, t => {
    const { root, directory } = fixture(t);
    fs.writeFileSync(path.join(directory, 'editor.js'), '');
    let calls = 0;
    const result = runScreenshots(root, (executable, args, options) => {
      calls++;
      const command = screenshotCommand(root);
      assert.equal(executable, command.executable);
      assert.deepEqual(args, command.args);
      assert.deepEqual(options, command.options);
      assert.equal(options.shell, undefined);
      return { status };
    });
    assert.equal(calls, 1);
    assert.equal(result, status ?? 1);
  });
}

test('wrapper spawn errors propagate without fallback', t => {
  const { root, directory } = fixture(t);
  fs.writeFileSync(path.join(directory, 'editor.js'), '');
  const error = new Error('cannot start wrapper');
  assert.throws(() => runScreenshots(root, () => ({ error, status: null })), error);
});
