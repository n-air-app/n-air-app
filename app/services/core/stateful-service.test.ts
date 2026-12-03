import { BridgeSession } from 'obs/bridge-session';
import { createCompatibilityFacade } from 'obs/compatibility-facade';
import { installBridgeReferenceCodec, MainBridgeReferenceRpc } from 'obs/reference-rpc';
import { VideoContext } from 'obs/video-facade';
import { reactive } from 'vue';

import { deepToRaw, mutation, StatefulService } from './stateful-service';

afterEach(() => installBridgeReferenceCodec());

test('mutation arguments preserve bridge wrapper identity before Vuex IPC serialization', () => {
  const session = new BridgeSession('mutation-test', {
    request: jest.fn(), subscribe: () => () => {}, close: jest.fn(),
  }, jest.fn());
  const facade = createCompatibilityFacade(session);
  const codec = new MainBridgeReferenceRpc(() => facade);
  installBridgeReferenceCodec(codec);
  const video = new VideoContext(session, session.createHandle('video', 'video-1'));
  const commit = jest.fn();
  StatefulService.setupVuexStore({ commit } as any);
  class Target {
    setVideo(_value: unknown) {}
  }
  mutation()(Target.prototype, 'setVideo', Object.getOwnPropertyDescriptor(Target.prototype, 'setVideo')!);
  new Target().setVideo(reactive({ output: video, items: ['a'] }));
  const payload = commit.mock.calls[0][1];
  expect(payload.args[0].output).toBe(video);
  expect(payload.args[0].items).toEqual(['a']);
  expect(() => structuredClone(codec.encode(payload))).not.toThrow();
});

describe('deepToRaw', () => {
  it('プリミティブ・nullはそのまま返す', () => {
    expect(deepToRaw(1)).toBe(1);
    expect(deepToRaw('a')).toBe('a');
    expect(deepToRaw(null)).toBeNull();
    expect(deepToRaw(undefined)).toBeUndefined();
  });

  it('非reactiveな配列・オブジェクトはそのまま構造化クローン可能', () => {
    const plain = { itemsToGroup: ['a', 'b'], parentId: 'p' };
    expect(structuredClone(deepToRaw(plain))).toEqual(plain);
  });

  // N-AIR-APP-GDJ: SelectionService.getIds() は Vuex(reactive)の state 配下の
  // 配列をそのまま返すため、Proxy化された配列が ipcRenderer.send に渡ると
  // structuredClone (V8 ValueSerializer) が「An object could not be cloned.」で失敗する。
  it('reactiveなstate直下の配列はProxyのままだとstructuredCloneに失敗し、deepToRaw後は成功する', () => {
    const state = reactive({ selectedIds: ['a', 'b'] });
    const proxiedArray = state.selectedIds;

    expect(() => structuredClone(proxiedArray)).toThrow();
    expect(structuredClone(deepToRaw(proxiedArray))).toEqual(['a', 'b']);
  });

  it('queryParamsにネストしたreactive配列を含む形でもstructuredClone可能になる', () => {
    const state = reactive({ selectedIds: ['a', 'b'] });
    const options = {
      componentName: 'NameFolder',
      queryParams: { itemsToGroup: state.selectedIds, parentId: 'p' },
    };

    expect(() => structuredClone(options)).toThrow();
    expect(structuredClone(deepToRaw(options))).toEqual({
      componentName: 'NameFolder',
      queryParams: { itemsToGroup: ['a', 'b'], parentId: 'p' },
    });
  });
});
