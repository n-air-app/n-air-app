// Global key bindings use the Windows addon owned by the main process.
import { getKeyBindingIdentity } from 'util/key-binding-identity';
import { getWindowsNative, IWindowsKeyHook } from 'util/windows-native';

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

export class KeyListenerService extends Service {
  private keyHook: IWindowsKeyHook;

  // key -> namepsace -> function
  bindings: Dictionary<Dictionary<IKeyBinding>> = {};

  init() {
    this.keyHook = getWindowsNative();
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
    const keystr = getKeyBindingIdentity(binding, binding.eventType);

    // If no other namespaces have bound this key, create a new key object
    // and bind it with the main-owned Windows addon.
    if (!this.bindings[keystr]) {
      const namespaceBindings: Dictionary<IKeyBinding> = {};
      const success = this.keyHook.registerCallback({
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
    const keystr = getKeyBindingIdentity(binding, binding.eventType);
    if (!this.bindings[keystr]) return;
    delete this.bindings[keystr][namespace];

    if (Object.keys(this.bindings[keystr]).length === 0) {
      this.keyHook.unregisterCallback(binding);
      delete this.bindings[keystr];
    }
  }
}
