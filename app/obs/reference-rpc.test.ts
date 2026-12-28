import { isReactive, reactive, watch } from 'vue';

import { Fader } from './audio-facade';
import { BridgeSession, BridgeTransport } from './bridge-session';
import { createCompatibilityFacade } from './compatibility-facade';
import { ChildBridgeReferenceRpc, decodeBridgeReferences, encodeBridgeReferences, installBridgeReferenceCodec, MainBridgeReferenceRpc } from './reference-rpc';
import { FilterSource, InputSource, openInputAudioCapture } from './source-facade';
import { SourceProperties } from './source-properties';

function setup() {
  const calls: { operation: string; args: any[] }[] = [];
  const transport: BridgeTransport = {
    request(request) {
      calls.push(request);
      let value: any = null;
      switch (request.operation) {
        case 'source.fromName': value = { kind: 'input', id: 'source-1' }; break;
        case 'source.get': value = request.args[1] === 'settings' ? { text: 'original' } : 'source-name'; break;
        case 'scene.fromName': value = { kind: 'scene', id: 'scene-1' }; break;
        case 'scene.add': value = { kind: 'sceneItem', id: 'item-1' }; break;
        case 'item.get': value = request.args[1] === 'video' ? { kind: 'video', id: 'video-1' } : 123; break;
        case 'video.create': value = { kind: 'video', id: 'video-1' }; break;
        case 'fader.get': value = '-Infinity'; break;
        case 'global.get': value = 'ja-JP'; break;
      }
      return { version: 1, session: request.session, sequence: request.sequence, ok: true, value };
    },
    subscribe: () => () => {}, close: jest.fn(),
  };
  const session = new BridgeSession('test-owner', transport, () => {});
  let facade = createCompatibilityFacade(session);
  const owner = new MainBridgeReferenceRpc(() => facade);
  const child = new ChildBridgeReferenceRpc(request => structuredClone(owner.execute(structuredClone(request))));
  return { owner, child, session, calls, transport, restart: () => { facade = createCompatibilityFacade(session); } };
}

afterEach(() => installBridgeReferenceCodec());

test('service-returned inputs survive structured clone and synchronously execute getters, setters and methods', () => {
  const { owner, child, session, calls } = setup();
  const source = new InputSource(session, session.createHandle('input', 'source-1'));
  const payload = owner.encode({ array: [source], missing: undefined });
  expect(JSON.stringify(payload)).not.toContain('test-owner');
  const decoded = child.decode(structuredClone(payload));
  expect(decoded.array[0].name).toBe('source-name');
  decoded.array[0].muted = true;
  decoded.array[0].update({ text: 'changed' });
  expect(calls.slice(-2)).toEqual([
    expect.objectContaining({ operation: 'source.set', args: ['source-1', 'muted', true] }),
    expect.objectContaining({ operation: 'source.update', args: ['source-1', { text: 'changed' }] }),
  ]);
  expect(owner.decode(child.encode([decoded.array[0]]))[0]).toBe(source);
  expect(child.decode(payload).array[0]).toBe(decoded.array[0]);
  expect(decoded.array[0].session).toBeUndefined();
  expect(decoded.array[0].handle).toBeUndefined();
  expect(decoded.array[0].uid).toBeUndefined();
});

test('child input references do not expose capture or qualify as local OBS inputs', () => {
  const { owner, child, session, calls } = setup();
  const source = new InputSource(session, session.createHandle('input', '12'));
  const reference = owner.encode(source);
  const proxy = child.decode(reference);
  expect(() => openInputAudioCapture(proxy)).toThrow('requires a local OBS input');
  expect(owner.execute({ operation: 'call', epoch: reference.epoch, id: reference.id, member: 'openInputAudioCapture' })).toEqual(
    expect.objectContaining({ ok: false, error: expect.objectContaining({ code: 'invalid_request' }) }),
  );
  expect(calls).toHaveLength(0);
});

test('deep Vue watchers skip child RPC references after the owner disconnects', () => {
  const { owner, session, calls } = setup();
  let connected = true;
  const send = jest.fn(request => connected
    ? owner.execute(request)
    : { ok: false as const, error: { code: 'session_closed', message: 'Backend owner is not connected' } });
  const child = new ChildBridgeReferenceRpc(send);
  const input = new InputSource(session, session.createHandle('input', 'source-1'));
  const reference = child.decode(owner.encode(input));
  const state = reactive({ sources: [reference], revision: 0 });
  const changed = jest.fn();
  connected = false;
  const stop = watch(state, changed, { deep: true, flush: 'sync' });
  try {
    expect(isReactive(state.sources[0])).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    expect(state.sources[0]).toBe(reference);
    connected = true;
    expect(reference.name).toBe('source-name');
    send.mockClear();
    connected = false;
    expect(() => { state.revision++; }).not.toThrow();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(() => reference.name).toThrow('Backend owner is not connected');
    expect(child.decode(owner.encode(input))).toBe(reference);
    expect(owner.decode(child.encode(reference))).toBe(input);
  } finally {
    stop();
  }
});

test('released RPC wrappers free registry capacity and cannot be encoded again', () => {
  const { owner, child, session } = setup();
  child.root();
  for (let index = 0; index < 10020; index++) {
    const input = new InputSource(session, session.createHandle('input', `source-${index}`));
    const reference = owner.encode(input);
    const proxy = child.decode(reference);
    proxy.release();
    expect(owner.execute({ operation: 'get', epoch: reference.epoch, id: reference.id, member: 'name' })).toEqual(
      expect.objectContaining({ ok: false, error: expect.objectContaining({ code: 'invalid_handle' }) }),
    );
    expect(() => owner.encode(input)).toThrow('Stale bridge wrapper');
  }
});

test('direct owner releases reclaim registry capacity and reject stale descriptors', () => {
  const { owner, session } = setup();
  for (let index = 0; index < 10020; index++) {
    const input = new InputSource(session, session.createHandle('input', `direct-${index}`));
    const reference = owner.encode(input);
    input.release();
    expect(() => owner.encode(input)).toThrow('Stale bridge wrapper');
    if (index === 0) expect(() => owner.decode(reference)).toThrow('Foreign or stale');
  }
  const input = new InputSource(session, session.createHandle('input', 'never-registered'));
  input.release();
  expect(() => owner.encode(input)).toThrow('Stale bridge wrapper');
});

test('failed releases retain references and release-compatible filters retain identity', () => {
  const { owner, child, session, transport } = setup();
  const input = new InputSource(session, session.createHandle('input', 'failure'));
  const descriptor = owner.encode(input);
  const proxy = child.decode(descriptor);
  const request = transport.request;
  transport.request = call => call.operation === 'source.release'
    ? { version: 1, session: call.session, sequence: call.sequence, ok: false,
      error: { code: 'operation_failed', message: 'release failed' } }
    : request(call);
  expect(() => proxy.release()).toThrow('release failed');
  expect(owner.encode(input)).toBe(descriptor);
  expect(proxy.name).toBe('source-name');
  expect(child.decode(descriptor)).toBe(proxy);
  transport.request = request;
  const filter = new FilterSource(session, session.createHandle('filter', 'retained'));
  const filterDescriptor = owner.encode(filter);
  const filterProxy = child.decode(filterDescriptor);
  filterProxy.release();
  expect(filterProxy.name).toBe('source-name');
  expect(owner.encode(filter)).toBe(filterDescriptor);
  expect(child.decode(filterDescriptor)).toBe(filterProxy);
  filterProxy.remove();
  expect(() => owner.encode(filter)).toThrow('Stale bridge wrapper');
});

test('live registry capacity is bounded without discarding active references', () => {
  const { owner, session } = setup();
  owner.execute({ operation: 'root' });
  let count = 0;
  let first: any;
  expect(() => {
    for (; count < 10000; count++) {
      const reference = owner.encode(new InputSource(session, session.createHandle('input', `source-${count}`)));
      first ??= reference;
    }
  }).toThrow('Bridge reference registry is full');
  expect(count).toBeGreaterThan(9900);
  expect(owner.execute({ operation: 'get', epoch: first.epoch, id: first.id, member: 'name' })).toEqual(
    { ok: true, value: 'source-name' },
  );
});

test('child facade factories and nested scene/video wrappers share the main registry', () => {
  const { child, owner, calls } = setup();
  const facade = child.root();
  const input = facade.InputFactory.fromName('source-name');
  const scene = facade.SceneFactory.fromName('scene-name');
  const item = scene.add(input);
  expect(item.id).toBe(123);
  const video = facade.VideoFactory.create();
  item.video = video;
  expect(calls.at(-1)).toEqual(expect.objectContaining({ operation: 'item.set', args: ['item-1', 'video', 'video-1'] }));
  expect(owner.decode(child.encode(video))).toBeDefined();
  expect(facade.InputFactory.session).toBeUndefined();
  expect(facade.Global.locale).toBeDefined();
});

test('stale references, private members and forged references fail without OSN fallback', () => {
  const { owner, child, session, restart, transport } = setup();
  const input = new InputSource(session, session.createHandle('input', 'source-1'));
  const reference = owner.encode(input);
  expect(owner.execute({ operation: 'get', epoch: reference.epoch, id: reference.id, member: 'session' })).toEqual(
    expect.objectContaining({ ok: false, error: expect.objectContaining({ code: 'invalid_request' }) }),
  );
  const proxy = child.decode(reference);
  restart();
  expect(() => proxy.name).toThrow('Foreign or stale');
  expect(() => owner.encode(input)).toThrow('Stale bridge wrapper');
  expect(() => owner.decode({ ...reference, epoch: 'foreign' })).toThrow('Foreign or stale');
  session.close();
  expect(() => child.root().InputFactory.fromName('x')).toThrow('Backend session is closed');
  expect(transport.close).toHaveBeenCalledTimes(1);
});

test('fader special numeric values, callback rejection and disabled codec preserve contracts', () => {
  const { child, owner, session, calls } = setup();
  const fader = new Fader(session, session.createHandle('fader', 'fader-1'));
  const proxy = child.decode(owner.encode(fader));
  expect(proxy.db).toBe(-Infinity);
  proxy.db = -Infinity;
  expect(calls.at(-1)).toEqual(expect.objectContaining({ args: ['fader-1', 'db', '-Infinity'] }));
  expect(() => child.root().NodeObs.RegisterSourceCallback(() => {})).toThrow('Callbacks cannot cross');
  const native = { arbitrary: () => 42 };
  expect(encodeBridgeReferences(native)).toBe(native);
  expect(decodeBridgeReferences(native)).toBe(native);
});

test('properties and filter wrappers preserve public APIs without exposing private internals', () => {
  const { owner, child, session, calls } = setup();
  const properties = new SourceProperties(session, session.createHandle('input', 'source-1'), [{
    name: 'text', description: 'Text', longDescription: '', enabled: true, visible: true,
    type: 4, value: 'original', details: { type: 0, infoType: 0 },
  }]);
  const proxy = child.decode(structuredClone(owner.encode(properties)));
  expect(proxy.count()).toBe(1);
  expect(proxy.get('text').value).toBe('original');
  expect(proxy.first().next()).toBeUndefined();
  expect(proxy.first().modify).toBeUndefined();
  const filter = child.decode(owner.encode(new FilterSource(session, session.createHandle('filter', 'filter-1'))));
  filter.update({ text: 'changed' });
  expect(calls.at(-1)).toEqual(expect.objectContaining({ operation: 'source.update', args: ['filter-1', { text: 'changed' }] }));
  const factory = child.root().InputFactory;
  expect(factory.wrap).toBeUndefined();
  expect(() => child.root().NodeObs.OBS_API_destroyOBS_API()).toThrow('Only the main renderer');
  expect(() => filter.update({ text: 'still-active' })).not.toThrow();
});

test('plain codec payloads do not start a lazy owner and preserve cloned binary/date data', () => {
  const getFacade = jest.fn(() => { throw new Error('Owner is not ready'); });
  const owner = new MainBridgeReferenceRpc(getFacade);
  const payload = { when: new Date(100), bytes: new Uint8Array([1, 2]), state: { ready: true } };
  expect(structuredClone(owner.encode(payload))).toEqual(payload);
  expect(owner.decode(payload)).toEqual(payload);
  expect(getFacade.mock.calls.length).toBe(0);
});

test('codec preserves service helpers until the existing service RPC serializer handles them', () => {
  const { owner, child, session } = setup();
  const helper = { _isHelper: true, _resourceId: 'SourcesService[source-1]', dependency: () => {} };
  const input = new InputSource(session, session.createHandle('input', 'source-1'));
  const encoded = owner.encode([helper, input]);
  expect(encoded[0]).toBe(helper);
  installBridgeReferenceCodec(child);
  const proxy = decodeBridgeReferences(encoded[1]);
  expect(owner.decode(encodeBridgeReferences({ output: proxy })).output).toBe(input);
});
