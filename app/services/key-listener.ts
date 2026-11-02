// This service handles listening to keypresses
// with node-libuiohook.  This is a super simple
// service, and really just serves to ensure that
// the module is required properly and to define
// a typed interface around it.

import path from 'path';

import * as remote from '@electron/remote';
import { getWindowsNative, isWindowsNativeEnabled } from 'util/windows-native';

import { Service } from './core/service';

export type TKeyEventType = 'registerKeydown' | 'registerKeyup';

export interface IKeyBinding {
  callback?: () => void;
  eventType: TKeyEventType;
  key: string; // Is key code
  modifiers: {
    alt: boolean;
    ctrl: boolean;
    shift: boolean;
    meta: boolean;
  };
}

/**
 * Node libuiohook is a native addon for binding global hotkeys
 */
interface INodeLibuiohook {
  registerCallback(binding: IKeyBinding): boolean;
  unregisterCallback(binding: IKeyBinding): void;
  unregisterAllCallbacks(): void;
}

export class KeyListenerService extends Service {
  private libuiohook: INodeLibuiohook;
  private windowsNativeEnabled = false;

  // key -> namepsace -> function
  bindings: Dictionary<Dictionary<IKeyBinding>> = {};

  init() {
    this.windowsNativeEnabled = isWindowsNativeEnabled();
    this.libuiohook = this.windowsNativeEnabled
      ? getWindowsNative()
      : remote.require(path.join(remote.app.getAppPath(), 'node_modules', 'node-libuiohook'));
  }

  unregisterAll(namespace = 'global') {
    Object.keys(this.bindings).forEach((keystr) => {
      if (this.bindings[keystr][namespace]) {
        this.unregister(this.bindings[keystr][namespace], namespace);
      }
    });
  }

  register(binding: IKeyBinding, namespace = 'global') {
    // An empty string is not valid
    if (!binding.key) return;
    const keystr = this.getKeyString(binding);

    // If no other namespaces have bound this key, create a new key object
    // and binding it with libuiohook.
    if (!this.bindings[keystr]) {
      const namespaceBindings: Dictionary<IKeyBinding> = {};
      const success = this.libuiohook.registerCallback({
        ...binding,
        callback: () => {
          Object.keys(namespaceBindings).forEach((namespace) => {
            namespaceBindings[namespace]?.callback?.();
          });
        },
      });

      if (!success) return;

      this.bindings[keystr] = namespaceBindings;
    }

    this.bindings[keystr][namespace] = binding;

    return true;
  }

  unregister(binding: IKeyBinding, namespace = 'global') {
    const keystr = this.getKeyString(binding);
    if (!this.bindings[keystr]) return;
    delete this.bindings[keystr][namespace];

    if (this.windowsNativeEnabled && Object.keys(this.bindings[keystr]).length === 0) {
      this.libuiohook.unregisterCallback(binding);
      delete this.bindings[keystr];
    }

    // TODO: Node-libuiohook unbinding of individual keys does not work.
    // When that is fixed, this can be uncommented for efficiency.

    // if (Object.keys(this.bindings[keystr]).length === 0) {
    //   delete this.bindings[keystr];
    //   this.libuiohook.unregisterCallback(binding);
    // }
  }

  // Returns a string used for fast lookup of this keybinding
  private getKeyString(binding: IKeyBinding) {
    return (
      `${binding.key}-${binding.eventType}-${!!binding.modifiers.alt}-`
      + `${!!binding.modifiers.ctrl}-${!!binding.modifiers.shift}-${!!binding.modifiers.meta}`
    );
  }
}
