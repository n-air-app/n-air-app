// @ts-check

const sh = require('shelljs');
const { log, error } = require('./log');

/**
 * コマンドを実行し、失敗したらリトライするかを聞く。
 * コミットの署名(1Password の承認待ちのタイムアウトなど)のように、ユーザーが戻ってくれば
 * 通るはずの失敗で、リリースを途中で止めないために使う。
 *
 * @param {string} cmd
 * @param {object} options
 * @param {(message: string) => Promise<boolean>} options.ask リトライするかを聞く(true ならリトライ)
 * @param {(cmd: string) => { code: number }} [options.exec] テスト用
 * @returns {Promise<boolean>} 成功したら true、リトライしないことを選んだら false
 */
async function executeCmdWithRetry(cmd, { ask, exec = (c) => sh.exec(c) }) {
  for (;;) {
    log(`Executing: ${cmd}`);
    if (exec(cmd).code === 0) return true;
    error(`Command Failed >>> ${cmd}`);
    if (!(await ask(`"${cmd}" failed. Retry? (e.g. after approving the signing request)`))) {
      return false;
    }
  }
}

module.exports = {
  executeCmdWithRetry,
};
