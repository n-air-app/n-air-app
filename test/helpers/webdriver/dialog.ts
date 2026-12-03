import { getClient } from '../modules/core';

export async function dialogDismiss(buttonLabel: string) {
  const client = getClient();
  const state: { pending: { id: number; buttons: string[]; type?: string } | null } = { pending: null };
  await client.waitUntil(async () => {
    state.pending = await client.execute(() =>
      require('electron').ipcRenderer.invoke('__WEBDRIVER_MESSAGE_BOX_PENDING'));
    return state.pending !== null;
  }, { timeout: 5000, timeoutMsg: 'No pending test message box' });
  const pending = state.pending;
  if (!pending || !pending.buttons.includes(buttonLabel)) {
    throw new Error(`Pending test message box does not contain button: ${buttonLabel}; type=${pending?.type}; buttons=${JSON.stringify(pending?.buttons)}`);
  }
  await client.execute(
    `return require('electron').ipcRenderer.invoke('__WEBDRIVER_FAKE_MESSAGE_BOX', ${pending.id}, ${JSON.stringify(buttonLabel)});`,
  );
}

export async function dialogSelectPath(filePath: string) {
  const encodedFilePath = filePath.replace(/\\/g, '\\\\');
  await getClient().execute(
    `(() => { var _elec = require('electron'); _elec.ipcRenderer.send('__WEBDRIVER_FAKE_SAVE_DIALOG', '${encodedFilePath}'); })();`,
  );
}
