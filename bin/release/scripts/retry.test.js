const { executeCmdWithRetry } = require('./retry');

jest.mock('./log', () => ({ log: jest.fn(), error: jest.fn() }));

/** 結果コードを順に返す exec を作る */
function execReturning(...codes) {
  return jest.fn(() => ({ code: codes.shift() ?? 0 }));
}

test('成功したら聞かずに true を返す', async () => {
  const exec = execReturning(0);
  const ask = jest.fn();

  await expect(executeCmdWithRetry('git commit -m "1.0.0"', { ask, exec })).resolves.toBe(true);
  expect(exec).toHaveBeenCalledTimes(1);
  expect(ask).not.toHaveBeenCalled();
});

test('失敗したら聞いて、リトライで成功したら true を返す', async () => {
  const exec = execReturning(128, 128, 0);
  const ask = jest.fn().mockResolvedValue(true);

  await expect(executeCmdWithRetry('git commit -m "1.0.0"', { ask, exec })).resolves.toBe(true);
  expect(exec).toHaveBeenCalledTimes(3);
  expect(exec).toHaveBeenCalledWith('git commit -m "1.0.0"');
  expect(ask).toHaveBeenCalledTimes(2);
});

test('リトライしないことを選んだら、もう実行せず false を返す', async () => {
  const exec = execReturning(128, 0);
  const ask = jest.fn().mockResolvedValue(false);

  await expect(executeCmdWithRetry('git tag v1.0.0', { ask, exec })).resolves.toBe(false);
  expect(exec).toHaveBeenCalledTimes(1);
  expect(ask).toHaveBeenCalledTimes(1);
});
