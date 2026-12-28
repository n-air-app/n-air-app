import { decodeBridgeReferences, encodeBridgeReferences } from 'obs/reference-rpc';
import { toRaw } from 'vue';
import { Module, Store } from 'vuex';

import Utils from '../utils';

import { Service } from './service';

export function deepToRaw(val: any): any {
  const raw = toRaw(val);
  if (raw === null || typeof raw !== 'object') return raw;
  if (Array.isArray(raw)) return raw.map(deepToRaw);
  const result: any = {};
  for (const key of Object.keys(raw)) {
    result[key] = deepToRaw(raw[key]);
  }
  return result;
}

export function mutation(options = { unsafe: false }) {
  return function (target: any, methodName: string, descriptor: PropertyDescriptor) {
    return registerMutation(target, methodName, descriptor, options);
  };
}

function registerMutation(
  target: any,
  methodName: string,
  descriptor: PropertyDescriptor,
  options = { unsafe: false },
) {
  const serviceName = target.constructor.name;
  const mutationName = `${serviceName}.${methodName}`;

  target.originalMethods = target.originalMethods || {};
  target.originalMethods[methodName] = target[methodName];
  target.mutationOptions = target.mutationOptions || {};
  target.mutationOptions[methodName] = options;
  target.mutations = target.mutations || {};
  target.mutations[mutationName] = function (
    localState: any,
    payload: { args: any; constructorArgs: any },
  ) {
    const targetIsSingleton = typeof target.constructor.instance === 'function';
    let context: any;

    if (targetIsSingleton) {
      context = target.constructor.instance();
    } else {
      context = new target.constructor(...payload.constructorArgs);
    }

    let contextProxy = context;

    if (Utils.isDevMode() && !options.unsafe) {
      const errorMsg = (key: string) =>
        `Mutation ${mutationName} attempted to access this.${key}. `
        + 'To ensure mutations can safely execute in any context, mutations are restricted '
        + 'to only accessing this.state and their arguments.';

      contextProxy = new Proxy(
        {},
        {
          get(_, key) {
            if (key === 'state') {
              return context.state;
            }

            throw new Error(errorMsg(key.toString()));
          },
          set(_, key, val) {
            if (key === 'state') {
              context.state = val;
              return true;
            }

            throw new Error(errorMsg(key.toString()));
          },
        },
      );
    }

    descriptor.value.call(contextProxy, ...payload.args);
  };

  Object.defineProperty(target, methodName, {
    ...descriptor,

    value(...args: any[]) {
      const constructorArgs = this['_constructorArgs'];
      const store = StatefulService.getStore();
      const rawArgs = decodeBridgeReferences(deepToRaw(encodeBridgeReferences(args)));
      store.commit(mutationName, {
        args: rawArgs,
        constructorArgs,
      });
    },
  });

  return Object.getOwnPropertyDescriptor(target, methodName);
}

export function inheritMutations(target: any) {
  const baseClassProto = Object.getPrototypeOf(target.prototype).constructor.prototype;
  if (baseClassProto.originalMethods) {
    Object.keys(baseClassProto.originalMethods).forEach((methodName) => {
      if (Object.getOwnPropertyDescriptor(target.prototype, methodName)) return; // mutation is overridden
      target.prototype[methodName] = baseClassProto.originalMethods[methodName];
      registerMutation(
        target.prototype,
        methodName,
        Object.getOwnPropertyDescriptor(target.prototype, methodName)!,
        baseClassProto.mutationOptions[methodName],
      );
    });
  }
}

/**
 * helps to integrate services with Vuex store
 */
export abstract class StatefulService<TState extends object> extends Service {
  private static store: Store<any>;

  static setupVuexStore(store: Store<any>) {
    this.store = store;
  }

  static getStore() {
    if (!this.store) throw Error('vuex store is not set');
    return this.store;
  }

  get store(): Store<any> {
    return StatefulService.store;
  }

  get state(): TState {
    return this.store.state[this.serviceName];
  }

  set state(newState: TState) {
    this.store.state[this.serviceName] = newState;
  }
}

/**
 * Returns an injectable Vuex module
 */
export function getModule(ModuleContainer: any): Module<any, any> {
  const prototypeMutations = ModuleContainer.prototype.mutations;
  const mutations: Dictionary<any> = {};

  // filter inherited mutations
  for (const mutationName in prototypeMutations) {
    const serviceName = mutationName.split('.')[0];
    if (serviceName !== ModuleContainer.name) continue;
    mutations[mutationName] = prototypeMutations[mutationName];
  }

  return {
    mutations,
    state: ModuleContainer.initialState
      ? JSON.parse(JSON.stringify(ModuleContainer.initialState))
      : {},
  };
}
