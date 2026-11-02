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

export interface IEyeDropper {
  open(options: { signal: AbortSignal }): Promise<{ sRGBHex: string }>;
}

export function getEyeDropper(): (new () => IEyeDropper) | undefined {
  return (globalThis as typeof globalThis & { EyeDropper?: new () => IEyeDropper }).EyeDropper;
}
