import { Fader } from './audio-facade';
import { BridgeSession, BridgeTransport } from './bridge-session';
import { createCompatibilityFacade } from './compatibility-facade';
import { ChildBridgeReferenceRpc, decodeBridgeReferences, encodeBridgeReferences, installBridgeReferenceCodec, MainBridgeReferenceRpc } from './reference-rpc';
import { FilterSource, InputSource } from './source-facade';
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
