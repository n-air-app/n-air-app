const assert = require('node:assert/strict');
const { test } = require('node:test');
const { installFakeMessageBox } = require('./fake-message-box');

function setup() {
  const handlers = new Map();
  const electron = {
    dialog: {},
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
  };
  installFakeMessageBox(electron);
  return {
    show: (...args) => electron.dialog.showMessageBox(...args),
    pending: () => handlers.get('__WEBDRIVER_MESSAGE_BOX_PENDING')(),
    dismiss: (id, label) => handlers.get('__WEBDRIVER_FAKE_MESSAGE_BOX')(null, id, label),
  };
}

test('Message box response is acknowledged and cannot resolve a stale dialog', async () => {
  const box = setup();
  assert.equal(box.pending(), null);
  const result = box.show({ buttons: ['Cancel', 'OK'] });
  const { id } = box.pending();
  assert.deepEqual(box.dismiss(id, 'OK'), { id, response: 1 });
  assert.deepEqual(await result, { response: 1 });
  assert.equal(box.pending(), null);
  assert.throws(() => box.dismiss(id, 'OK'), /no longer pending/);
});

test('Queued message boxes retain their own buttons and response callbacks', async () => {
  const box = setup();
  const first = box.show({}, { buttons: ['OK'] });
  const second = box.show({ buttons: ['Cancel', 'Delete'] });
  const id = box.pending().id;
  assert.throws(() => box.dismiss(id, 'Delete'), /requested button/);
  box.dismiss(id, 'OK');
  assert.deepEqual(await first, { response: 0 });
  const next = box.pending().id;
  assert.notEqual(next, id);
  assert.throws(() => box.dismiss(id, 'OK'), /no longer pending/);
  box.dismiss(next, 'Delete');
  assert.deepEqual(await second, { response: 1 });
  assert.equal(box.pending(), null);
});
