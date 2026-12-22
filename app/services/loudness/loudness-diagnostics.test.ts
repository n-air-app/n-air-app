jest.mock('@electron/remote', () => ({}));
jest.mock('services/ipc-wrapper', () => ({}));

import { summarizePluginLog } from './loudness-diagnostics';

const DLL = 'C:/Program Files/N Air/resources/app.asar.unpacked/node_modules/obs-studio-node/obs-plugins/64bit/nair-loudness.dll';

test('読み込めて接続を受け付けたログ', () => {
  const log = [
    "[000:00:00:00.931][42324][Warning] Failed to load 'en-US' text for module: 'nair-loudness.dll'",
    '[000:00:00:00.931][42324][Info] [nair-loudness] plugin 0.1.0 loaded (built for libobs 30.2.4sl41)',
    '[000:00:00:05.558][42324][Info]     nair-substream.dll',
    '[000:00:00:05.558][42324][Info]     nair-loudness.dll',
    '[000:00:00:08.059][6980][Info] [nair-loudness] client connected',
  ].join('\r\n');

  expect(summarizePluginLog(log)).toEqual({
    lines: [
      '[000:00:00:00.931][42324][Info] [nair-loudness] plugin 0.1.0 loaded (built for libobs 30.2.4sl41)',
      '[000:00:00:05.558][42324][Info]     nair-loudness.dll',
      '[000:00:00:08.059][6980][Info] [nair-loudness] client connected',
    ],
    pluginLoaded: true,
    moduleNotLoaded: false,
    loadError: null,
    pipeCreateFailed: false,
    clientConnected: 1,
  });
});

test('DLL を読み込めなかったログ', () => {
  const log = [
    `[][1][Info] LoadLibrary failed for '${DLL}': The specified module could not be found.`,
    `[][1][Warning] Module '${DLL}' not loaded`,
  ].join('\n');

  const summary = summarizePluginLog(log);
  expect(summary.pluginLoaded).toBe(false);
  expect(summary.moduleNotLoaded).toBe(true);
  expect(summary.loadError).toBe('The specified module could not be found.');
  expect(summary.lines).toHaveLength(2);
});

test('パイプを作れなかったログ', () => {
  const log = '[][1][Error] [nair-loudness] Failed to create named pipe: 231';
  expect(summarizePluginLog(log).pipeCreateFailed).toBe(true);
});

test('行が多すぎるときは先頭と末尾だけ残す', () => {
  const log = Array.from({ length: 30 }, (_, i) => `[nair-loudness] client connected ${i}`).join('\n');
  const summary = summarizePluginLog(log);
  expect(summary.lines).toHaveLength(21);
  expect(summary.lines[0]).toBe('[nair-loudness] client connected 0');
  expect(summary.lines[10]).toBe('...');
  expect(summary.lines.at(-1)).toBe('[nair-loudness] client connected 29');
  expect(summary.clientConnected).toBe(30);
});

test('ログがなければ何もない', () => {
  expect(summarizePluginLog(null)).toEqual({
    lines: [],
    pluginLoaded: false,
    moduleNotLoaded: false,
    loadError: null,
    pipeCreateFailed: false,
    clientConnected: 0,
  });
});
