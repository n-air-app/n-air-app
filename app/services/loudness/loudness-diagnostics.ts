import fs from 'fs';
import path from 'path';

import * as remote from '@electron/remote';
import { IPCWrapper } from 'services/ipc-wrapper';

/** 送る OBS ログの行数の上限。先頭 (読み込み時) と末尾 (直近の接続) を半分ずつ */
const MAX_LOG_LINES = 20;

export interface IPluginLogSummary {
  /** nair-loudness に関する行 (多すぎるときは先頭と末尾) */
  lines: string[];
  /** obs_module_load まで進んだ ([nair-loudness] plugin ... loaded) */
  pluginLoaded: boolean;
  /** OBS が DLL を読み込めなかった (LoadLibrary failed / not loaded) */
  moduleNotLoaded: boolean;
  /** LoadLibrary failed 行の理由 (OS のメッセージ。ロケール依存) */
  loadError: string | null;
  /** パイプを作れずにパイプのスレッドが終わった */
  pipeCreateFailed: boolean;
  /** プラグイン側でクライアントの接続を受け付けた回数 */
  clientConnected: number;
}

/** OBS ログから nair-loudness の読み込みと接続の様子を抜き出す */
export function summarizePluginLog(log: string | null | undefined): IPluginLogSummary {
  const all = (log ?? '')
    .split(/\r?\n/)
    .filter((line) => line.includes('nair-loudness'))
    // ロケールのテキストがない警告は全プラグインに出るので除く
    .filter((line) => !line.includes('text for module'));
  const loadErrorLine = all.find((line) => line.includes('LoadLibrary failed'));
  const loadErrorMatch = loadErrorLine?.match(/LoadLibrary failed for '.*?':\s*(.*)$/);
  const half = MAX_LOG_LINES / 2;
  const lines = all.length > MAX_LOG_LINES ? [...all.slice(0, half), '...', ...all.slice(-half)] : all;
  return {
    lines,
    pluginLoaded: all.some((line) => line.includes('[nair-loudness] plugin ')),
    moduleNotLoaded: all.some(
      (line) => line.includes('LoadLibrary failed') || line.includes("nair-loudness.dll' not loaded"),
    ),
    loadError: loadErrorMatch ? loadErrorMatch[1].trim().slice(0, 200) : null,
    pipeCreateFailed: all.some((line) => line.includes('Failed to create named pipe')),
    clientConnected: all.filter((line) => line.includes('client connected')).length,
  };
}

/** nair-loudness.dll が依存する VC++ ランタイム (System32 に無いと LoadLibrary が 126 で失敗する) */
const VC_RUNTIME_DLLS = ['VCRUNTIME140.dll', 'VCRUNTIME140_1.dll', 'MSVCP140.dll'] as const;

export interface IPluginDiagnostics {
  dll: { exists: boolean; size?: number } | { error: string };
  /** System32 にある VC++ ランタイム DLL の有無 (ファイル名 -> 有無) */
  vcRuntime: Record<string, boolean> | { error: string };
  obsLog: ({ filename: string } & IPluginLogSummary) | { error: string };
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * 接続できないときの調査用に、同梱の DLL と OBS ログの様子を集める。
 * 1回の起動で1回だけ呼ぶ (OBS ログ全体を同期 IPC で読むため)
 */
export function collectPluginDiagnostics(): IPluginDiagnostics {
  let dll: IPluginDiagnostics['dll'];
  try {
    const dllPath = path.join(
      remote.app.getAppPath().replace('app.asar', 'app.asar.unpacked'),
      'node_modules',
      'obs-studio-node',
      'obs-plugins',
      '64bit',
      'nair-loudness.dll',
    );
    const stat = fs.statSync(dllPath, { throwIfNoEntry: false });
    dll = stat ? { exists: true, size: stat.size } : { exists: false };
  } catch (e) {
    dll = { error: errorMessage(e) };
  }

  let vcRuntime: IPluginDiagnostics['vcRuntime'];
  try {
    const system32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
    vcRuntime = Object.fromEntries(VC_RUNTIME_DLLS.map((name) => [name, fs.existsSync(path.join(system32, name))]));
  } catch (e) {
    vcRuntime = { error: errorMessage(e) };
  }

  let obsLog: IPluginDiagnostics['obsLog'];
  try {
    const { filename, data } = IPCWrapper.getLatestObsLog();
    obsLog = { filename, ...summarizePluginLog(data) };
  } catch (e) {
    obsLog = { error: errorMessage(e) };
  }

  return { dll, vcRuntime, obsLog };
}
