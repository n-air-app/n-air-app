import path from 'path';

import * as remote from '@electron/remote';
import type { IKeyBinding } from 'services/key-listener';

export interface IWindowsKeyHook {
  registerCallback(binding: IKeyBinding): boolean;
  unregisterCallback(binding: IKeyBinding): void;
  unregisterAllCallbacks(): void;
}

export interface IWindowsNative extends IWindowsKeyHook {
  startHook(): void;
  stopHook(): void;
  getScreenPixel(x: number, y: number): { hex: string };
  getCursorScreenPoint(): { x: number; y: number };
}

export function isWindowsNativeEnabled(): boolean {
  return remote.process.env.NAIR_WINDOWS_ADDON !== undefined;
}

export function getWindowsNative(): IWindowsNative {
  return remote.require(path.join(remote.app.getAppPath(), 'main-process', 'windows-native.js')).getKeyHook();
}

interface IScreenColorResult {
  event: 'mouseClick' | 'cancel' | 'error';
  hex?: string;
  error?: string;
}

export function pickScreenColor(signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const abortError = () => Object.assign(new Error('Screen color selection cancelled'), { name: 'AbortError' });
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const picker = remote.require(path.join(remote.app.getAppPath(), 'main-process', 'windows-native.js'));
    let id: number | undefined;
    let settled = false;
    const finish = (error?: Error, hex?: string) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve(hex!);
    };
    const abort = () => {
      try {
        if (id !== undefined) picker.stopColorPicker(id);
      } catch (error) {
        finish(error as Error);
        return;
      }
      finish(abortError());
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
      id = picker.startColorPicker((result: IScreenColorResult) => {
        if (result.event === 'cancel') finish(abortError());
        else if (result.event === 'mouseClick' && /^#[0-9a-f]{6}$/i.test(result.hex ?? '')) {
          finish(undefined, result.hex);
        } else finish(new Error(result.error || 'Screen color picker returned an invalid result'));
      }, remote.getCurrentWebContents().id);
      if (signal.aborted) abort();
    } catch (error) {
      finish(error as Error);
    }
  });
}
