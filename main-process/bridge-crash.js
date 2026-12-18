const fs = require('node:fs');
const path = require('node:path');

function getBackendLogForReport() {
  // SourcesService attaches the IPC response to Sentry. Never expose raw logs.
  return { filename: 'local-only OBS bridge log', data: null };
}

function configureBackendLog(userData, env = process.env) {
  delete env.NAIR_OBS_BRIDGE_STDERR_PATH;
  const directory = path.join(userData, 'Logs', 'obs-backend');
  fs.mkdirSync(directory, { recursive: true });
  // The native transport creates this unique file using CREATE_NEW. Do not pre-create it.
  env.NAIR_OBS_BRIDGE_STDERR_PATH = path.join(directory, `${Date.now()}-${process.pid}-${require('node:crypto').randomUUID()}.log`);
  return env.NAIR_OBS_BRIDGE_STDERR_PATH;
}

function configureBackendCrashDirectory(userData, env = process.env) {
  const directory = path.join(userData, 'CrashDumps', 'obs-backend');
  delete env.NAIR_OBS_BRIDGE_CRASH_DIR;
  try {
    fs.mkdirSync(directory, { recursive: true });
    env.NAIR_OBS_BRIDGE_CRASH_DIR = directory;
  } catch (error) {
    console.error('[OBS bridge] Cannot prepare local crash dump directory:', error);
  }
}

function watchRenderer(window, { app, dialog, isClosing, report, state = { handling: false } }) {
  const onGone = async (_event, details) => {
    if (state.handling || isClosing() || details.reason === 'clean-exit') return;
    state.handling = true;
    try {
      report(details);
    } catch (error) {
      console.error('[OBS bridge] Cannot report renderer failure:', error);
    }
    try {
      const choice = await dialog.showMessageBox({
        type: 'error',
        title: '予期せぬエラー',
        message: '画面の処理が異常終了しました。N Airを再起動しますか？',
        detail: '再起動または終了すると配信・録画も終了します。保存されていない変更は失われる場合があります。',
        buttons: ['再起動', '終了'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (choice.response === 0) app.relaunch();
    } catch (error) {
      console.error('[OBS bridge] Cannot show renderer failure dialog:', error);
    } finally {
      app.exit(1);
    }
  };
  window.webContents.on('render-process-gone', onGone);
  return onGone;
}

module.exports = { getBackendLogForReport, configureBackendLog, configureBackendCrashDirectory, watchRenderer };
