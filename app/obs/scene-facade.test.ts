import { BridgeError, BridgeRequest, BridgeSession, BridgeValue } from './bridge-session';
import { createSceneFacade, Scene, SceneItem, SceneItemInfo, SceneTransform } from './scene-facade';
import { createSourceFacade, InputSource, resolveInputSource } from './source-facade';
import { resolveVideoContext, VideoContext } from './video-facade';

const videoDescriptor = { kind: 'video', id: '9007199254740999' };
const initial: SceneItemInfo = {
  name: 'Ignored', scaleX: -1, scaleY: 2, visible: false, x: 10, y: -20, rotation: 30,
  crop: { left: 1, top: 2, right: 3, bottom: 4 }, streamVisible: true, recordingVisible: false,
  scaleFilter: 2, blendingMode: 3, blendingMethod: 1,
};

const sceneDescriptor = { kind: 'scene', id: '9007199254740993' };
const itemDescriptor = { kind: 'sceneItem', id: '9007199254740995' };
const sourceDescriptor = { kind: 'input', id: '9007199254740997' };
const transform: SceneTransform = {
  pos: { x: 10, y: -20 }, rot: 30, scale: { x: -1, y: 2 },
  alignment: 5, boundsType: 2, boundsAlignment: 0, bounds: { x: 640, y: 480 },
};

function setup() {
  const respond = jest.fn((_message: BridgeRequest): BridgeValue => null);
  const request = jest.fn((message: BridgeRequest) => ({ ...message, ok: true, value: respond(message) }));
  const close = jest.fn();
  let disconnected = () => {};
  const session = new BridgeSession('scene-session', {
    request, close,
    subscribe: (_listener, onDisconnect) => {
      disconnected = onDisconnect;
      return () => {};
    },
  }, jest.fn());
  const facade = createSceneFacade(session);
  function scene() {
    respond.mockReturnValueOnce(sceneDescriptor);
    return facade.SceneFactory.create('Scene')!;
  }
  function source() {
    respond.mockReturnValueOnce(sourceDescriptor);
    return createSourceFacade(session).InputFactory.create('test_input', 'Source')!;
  }
  function item() {
    const parent = scene();
    const input = source();
    respond.mockReturnValueOnce(itemDescriptor);
    return parent.add(input)!;
  }
  const calls = () => request.mock.calls.map(([message]) => [message.operation, message.args]);
  return { ...facade, session, respond, request, close, scene, source, item, calls, disconnect: () => disconnected() };
}

function expectCode(action: () => unknown, code: string) {
  try {
    action();
    throw new Error('Expected BridgeError');
  } catch (error) {
    expect(error).toBeInstanceOf(BridgeError);
    expect((error as BridgeError).code).toBe(code);
  }
}

test('findItem distinguishes source names from item IDs and wraps synchronous replies', () => {
  const { scene, respond, calls } = setup();
  const parent = scene();
  respond.mockReturnValueOnce(itemDescriptor).mockReturnValueOnce(itemDescriptor);
  expect(parent.findItem('Source')).toBeInstanceOf(SceneItem);
  expect(parent.findItem(42.9)).toBeInstanceOf(SceneItem);
  expect(calls().slice(-2)).toEqual([
    ['scene.findItem', [sceneDescriptor.id, 'Source']],
    ['scene.findItem', [sceneDescriptor.id, 42]],
  ]);
});

test('malformed findItem replies close the session', () => {
  const { scene, respond, close } = setup();
  const parent = scene();
  respond.mockReturnValueOnce({ id: '1', kind: 'input' });
  expectCode(() => parent.findItem(1), 'invalid_reply');
  expect(close).toHaveBeenCalledTimes(1);
});

test('create/fromName/scenes use opaque descriptors and return distinct synchronous wrappers', () => {
  const { SceneFactory, scenes, respond, calls } = setup();
  respond.mockReturnValueOnce(sceneDescriptor).mockReturnValueOnce(sceneDescriptor)
    .mockReturnValueOnce([sceneDescriptor]);
  const first = SceneFactory.create('Scene')!;
  const second = SceneFactory.fromName('Scene')!;
  const listed = scenes();
  expect(first).toBeInstanceOf(Scene);
  expect(second).not.toBe(first);
  expect(listed[0]).not.toBe(second);
  expect(calls()).toEqual([
    ['scene.create', ['Scene']], ['scene.fromName', ['Scene']], ['scene.list', []],
  ]);
});

test('missing scenes and failed additions return null; empty enumeration returns an empty array', () => {
  const { SceneFactory, scenes, scene, source, respond } = setup();
  expect(SceneFactory.create('Absent')).toBeNull();
  expect(SceneFactory.fromName('Absent')).toBeNull();
  respond.mockReturnValueOnce([]);
  expect(scenes()).toEqual([]);
  const parent = scene();
  const input = source();
  expect(parent.add(input)).toBeNull();
  respond.mockReturnValueOnce([]);
  expect(parent.getItems()).toEqual([]);
});

test('add and getItems preserve native item identity separately from public OBS item ID', () => {
  const { scene, source, respond, calls } = setup();
  const parent = scene();
  const input = source();
  respond.mockReturnValueOnce(itemDescriptor);
  const added = parent.add(input)!;
  respond.mockReturnValueOnce([itemDescriptor, { kind: 'sceneItem', id: 'other-item' }]);
  const items = parent.getItems();
  expect(added).toBeInstanceOf(SceneItem);
  expect(items[0]).not.toBe(added);
  respond.mockReturnValueOnce(42);
  expect(items[0].id).toBe(42);
  expect(calls().slice(2)).toEqual([
    ['scene.add', [sceneDescriptor.id, sourceDescriptor.id]],
    ['scene.items', [sceneDescriptor.id]], ['item.get', [itemDescriptor.id, 'id']],
  ]);
});

test('scene.source wraps the same UID; item.source and item.scene read native identity on each lookup', () => {
  const { scene, item, session, respond, calls } = setup();
  const parent = scene();
  const input = parent.source;
  expect(input).toBeInstanceOf(InputSource);
  expect(parent.source).not.toBe(input);
  expect(resolveInputSource(session, input)).toBe(sceneDescriptor.id);
  const entry = item();
  respond.mockReturnValueOnce(sourceDescriptor).mockReturnValueOnce(sourceDescriptor)
    .mockReturnValueOnce(sceneDescriptor);
  const first = entry.source;
  const second = entry.source;
  expect(first).not.toBe(second);
  expect(resolveInputSource(session, first)).toBe(sourceDescriptor.id);
  expect(resolveInputSource(session, second)).toBe(sourceDescriptor.id);
  expect(entry.scene).toBeInstanceOf(Scene);
  expect(calls().slice(-3)).toEqual([
    ['item.get', [itemDescriptor.id, 'source']], ['item.get', [itemDescriptor.id, 'source']],
    ['item.get', [itemDescriptor.id, 'scene']],
  ]);
});

const properties = [
  ['id', 42], ['visible', true], ['selected', false], ['rotation', 33],
  ['position', { x: 1, y: -2 }], ['scale', { x: -1, y: 0.5 }], ['bounds', { x: 640, y: 480 }],
  ['alignment', 5], ['boundsAlignment', 8], ['boundsType', 2], ['scaleFilter', 3],
  ['blendingMethod', 1], ['blendingMode', 2], ['crop', { left: 1, top: 2, right: 3, bottom: 4 }],
  ['transformInfo', transform],
] as const;

test.each(properties)('item getter %s reads the backend without speculative cache', (property, value) => {
  const { item, respond, calls } = setup();
  const entry = item();
  respond.mockReturnValue(value as BridgeValue);
  expect(entry[property]).toEqual(value);
  expect(entry[property]).toEqual(value);
  expect(calls().slice(-2)).toEqual([
    ['item.get', [itemDescriptor.id, property]], ['item.get', [itemDescriptor.id, property]],
  ]);
});

test.each(properties.filter(([property]) => property !== 'id'))('item setter %s forwards synchronously', (property, value) => {
  const { item, respond, calls } = setup();
  const entry = item();
  Object.assign(entry, { [property]: value });
  respond.mockReturnValueOnce(value as BridgeValue);
  expect(entry[property]).toEqual(value);
  expect(calls().slice(-2)).toEqual([
    ['item.set', [itemDescriptor.id, property, value]], ['item.get', [itemDescriptor.id, property]],
  ]);
});

test('Scene source API delegates to source facade while keeping scene handle kind separate', () => {
  const { scene, respond, calls } = setup();
  const parent = scene();
  respond.mockReturnValueOnce('Scene').mockReturnValueOnce('scene');
  expect(parent.name).toBe('Scene');
  expect(parent.id).toBe('scene');
  parent.name = 'Renamed';
  parent.update({ nested: { enabled: true } });
  parent.save();
  expect(calls().slice(1)).toEqual([
    ['source.get', [sceneDescriptor.id, 'name']], ['source.get', [sceneDescriptor.id, 'id']],
    ['source.set', [sceneDescriptor.id, 'name', 'Renamed']],
    ['source.update', [sceneDescriptor.id, { nested: { enabled: true } }]],
    ['source.save', [sceneDescriptor.id]],
  ]);
});

test('foreign, forged and released inputs cannot be added, even when session IDs match', () => {
  const local = setup();
  const foreign = setup();
  const parent = local.scene();
  const input = local.source();
  expectCode(() => parent.add(foreign.source()), 'invalid_handle');
  expectCode(() => parent.add({} as InputSource), 'invalid_handle');
  input.release();
  expectCode(() => parent.add(input), 'invalid_handle');
  expect(local.calls().filter(([operation]) => operation === 'scene.add')).toEqual([]);
});

test('remove invalidates this Scene wrapper only; retained input and scene wrappers ask backend', () => {
  const { scene, SceneFactory, session, respond, calls } = setup();
  const parent = scene();
  const source = parent.source;
  respond.mockReturnValueOnce(sceneDescriptor);
  const alias = SceneFactory.fromName('Scene')!;
  parent.remove();
  expectCode(() => parent.getItems(), 'invalid_handle');
  expect(resolveInputSource(session, source)).toBe(sceneDescriptor.id);
  respond.mockReturnValueOnce([]).mockReturnValueOnce('Still held by another scene');
  expect(alias.getItems()).toEqual([]);
  expect(source.name).toBe('Still held by another scene');
  expect(calls().slice(-3)).toEqual([
    ['source.remove', [sceneDescriptor.id]], ['scene.items', [sceneDescriptor.id]],
    ['source.get', [sceneDescriptor.id, 'name']],
  ]);
});

test('release is idempotent locally; existing item aliases observe backend destruction', () => {
  const { scene, respond, request, calls } = setup();
  const parent = scene();
  respond.mockReturnValueOnce([itemDescriptor]);
  const entry = parent.getItems()[0];
  parent.release();
  parent.release();
  expectCode(() => parent.getItems(), 'invalid_handle');
  request.mockImplementationOnce(message => ({
    ...message, ok: false, error: { code: 'invalid_handle', message: 'Item destroyed' },
  }) as any);
  expectCode(() => entry.source, 'invalid_handle');
  expect(calls().filter(([operation]) => operation === 'scene.release')).toEqual([
    ['scene.release', [sceneDescriptor.id]],
  ]);
});

test('item removal invalidates only the removed wrapper; a surviving source UID is backend-owned', () => {
  const { item, session, respond, calls } = setup();
  const entry = item();
  respond.mockReturnValueOnce(sourceDescriptor);
  const input = entry.source;
  entry.remove();
  entry.remove();
  expectCode(() => entry.id, 'invalid_handle');
  expect(resolveInputSource(session, input)).toBe(sourceDescriptor.id);
  expect(calls().filter(([operation]) => operation === 'item.remove')).toEqual([
    ['item.remove', [itemDescriptor.id]],
  ]);
});

test.each(['scene release', 'scene remove', 'item remove'])('failed %s leaves wrapper available for retry', operation => {
  const { scene, item, request, respond } = setup();
  const target = operation === 'item remove' ? item() : scene();
  request.mockImplementationOnce(message => ({
    ...message, ok: false, error: { code: 'busy', message: 'Retry' },
  }) as any);
  const action = () => operation === 'scene release' ? (target as Scene).release() : target.remove();
  expectCode(action, 'busy');
  if (target instanceof Scene) {
    respond.mockReturnValueOnce([]);
    expect(target.getItems()).toEqual([]);
  } else {
    respond.mockReturnValueOnce(42);
    expect(target.id).toBe(42);
  }
  action();
});

test('disconnect rejects supported operations before transport access', () => {
  const { scene, item, source, SceneFactory, scenes, disconnect, request } = setup();
  const parent = scene();
  const entry = item();
  const input = source();
  const count = request.mock.calls.length;
  disconnect();
  for (const action of [
    () => parent.name, () => parent.add(input), () => parent.getItems(), () => parent.release(),
    () => parent.remove(), () => entry.source, () => { entry.position = { x: 1, y: 2 }; },
    () => entry.remove(), () => SceneFactory.create('Scene'), () => scenes(),
  ]) expectCode(action, 'session_closed');
  expect(request).toHaveBeenCalledTimes(count);
});

test.each([{}, [], 1, { kind: 'sceneItem', id: '1' }, { kind: 'scene', id: '' }])(
  'invalid Scene descriptors fail closed: %j', value => {
    const { SceneFactory, respond, close } = setup();
    respond.mockReturnValueOnce(value as BridgeValue);
    expectCode(() => SceneFactory.fromName('Scene'), 'invalid_reply');
    expect(close).toHaveBeenCalledTimes(1);
  },
);

test.each([
  ['scene.items', [sceneDescriptor]], ['scene.list', [itemDescriptor]],
  ['item.source', { kind: 'filter', id: 'invalid-input' }], ['item.scene', sourceDescriptor],
  ['item.position', { x: 1 }], ['item.crop', { left: 1, top: 2, right: 3 }],
  ['item.transformInfo', { ...transform, bounds: null }], ['item.id', '42'],
  ['item.visible', 1],
])('invalid %s values fail closed', (operation, value) => {
  const { scene, item, scenes, respond, close } = setup();
  const parent = scene();
  const entry = item();
  respond.mockReturnValueOnce(value as BridgeValue);
  const actions: { [key: string]: () => unknown } = {
    'scene.items': () => parent.getItems(), 'scene.list': () => scenes(),
    'item.source': () => entry.source, 'item.scene': () => entry.scene,
    'item.position': () => entry.position, 'item.crop': () => entry.crop,
    'item.transformInfo': () => entry.transformInfo, 'item.id': () => entry.id,
    'item.visible': () => entry.visible,
  };
  expectCode(actions[operation as string], 'invalid_reply');
  expect(close).toHaveBeenCalledTimes(1);
});

test('order commands preserve OSN index and OBS item ID arguments without UID conversion or reversal', () => {
  const { scene, item, respond, calls } = setup();
  const parent = scene();
  const entry = item();
  entry.moveUp();
  entry.moveDown();
  entry.moveTop();
  entry.moveBottom();
  entry.move(0);
  entry.move(-1);
  entry.move(999);
  parent.moveItem(0, 2);
  parent.moveItem(-1, 999);
  parent.orderItems([42, 17, 99]);
  parent.orderItems([]);
  // OSN forwards orderItems IDs unchanged; libobs attaches each at the head, reversing enum order.
  respond.mockReturnValueOnce([
    { kind: 'sceneItem', id: 'item-99' }, { kind: 'sceneItem', id: 'item-17' }, itemDescriptor,
  ]);
  const ordered = parent.getItems();
  respond.mockReturnValueOnce(99).mockReturnValueOnce(17).mockReturnValueOnce(42);
  expect(ordered.map(value => value.id)).toEqual([99, 17, 42]);
  expect(calls().slice(4, -4)).toEqual([
    ['item.move', [itemDescriptor.id, 'up']], ['item.move', [itemDescriptor.id, 'down']],
    ['item.move', [itemDescriptor.id, 'top']], ['item.move', [itemDescriptor.id, 'bottom']],
    ['item.move', [itemDescriptor.id, 0]], ['item.move', [itemDescriptor.id, -1]],
    ['item.move', [itemDescriptor.id, 999]],
    ['scene.moveItem', [sceneDescriptor.id, 0, 2]], ['scene.moveItem', [sceneDescriptor.id, -1, 999]],
    ['scene.orderItems', [sceneDescriptor.id, [42, 17, 99]]], ['scene.orderItems', [sceneDescriptor.id, []]],
  ]);
});

test('backend order boundary errors are propagated without local order mutation', () => {
  const { scene, item, request, respond } = setup();
  const parent = scene();
  const entry = item();
  request.mockImplementationOnce(message => ({
    ...message, ok: false, error: { code: 'out_of_bounds', message: 'Index not found in Scene' },
  }) as any);
  expectCode(() => parent.moveItem(-1, 0), 'out_of_bounds');
  respond.mockReturnValueOnce([itemDescriptor]);
  expect(parent.getItems()).toHaveLength(1);
  entry.remove();
  expectCode(() => entry.moveTop(), 'invalid_handle');
  parent.release();
  expectCode(() => parent.orderItems([]), 'invalid_handle');
});

test('add serializes OSN flat initial transform and optional canvas atomically', () => {
  const { scene, source, session, respond, calls } = setup();
  const parent = scene();
  const input = source();
  const video = new VideoContext(session, session.createHandle('video', videoDescriptor.id));
  respond.mockReturnValueOnce(itemDescriptor).mockReturnValueOnce(itemDescriptor);
  expect(parent.add(input, initial)).toBeInstanceOf(SceneItem);
  expect(parent.add(input, initial, video)).toBeInstanceOf(SceneItem);
  const { name: _name, ...wire } = initial;
  expect(calls().slice(-2)).toEqual([
    ['scene.add', [sceneDescriptor.id, sourceDescriptor.id, wire]],
    ['scene.add', [sceneDescriptor.id, sourceDescriptor.id, wire, videoDescriptor.id]],
  ]);
});

test('add coerces OSN numeric flags and ignores unknown transform fields without applying defaults', () => {
  const { scene, source, respond, calls } = setup();
  const parent = scene();
  const input = source();
  respond.mockReturnValueOnce(itemDescriptor);
  parent.add(input, {
    ...initial, crop: { left: -1.9, top: 2.9, right: 3, bottom: 4 },
    scaleFilter: -1, blendingMode: 4294967297, blendingMethod: undefined,
  });
  expect(calls().slice(-1)[0][1][2]).toEqual({
    scaleX: -1, scaleY: 2, visible: false, x: 10, y: -20, rotation: 30,
    crop: { left: -1, top: 2, right: 3, bottom: 4 }, streamVisible: true, recordingVisible: false,
    scaleFilter: 4294967295, blendingMode: 1, blendingMethod: 0,
  });
});

test('invalid add options and foreign forged or released canvases cannot partially add an item', () => {
  const local = setup();
  const foreign = setup();
  const parent = local.scene();
  const input = local.source();
  const other = new VideoContext(foreign.session, foreign.session.createHandle('video', videoDescriptor.id));
  const handle = local.session.createHandle('video', videoDescriptor.id);
  const released = new VideoContext(local.session, handle);
  local.session.releaseHandle(handle);
  expect(() => parent.add(input, undefined)).toThrow(TypeError);
  expect(() => parent.add(input, {} as SceneItemInfo)).toThrow(TypeError);
  expectCode(() => parent.add(input, initial, other), 'invalid_handle');
  expectCode(() => parent.add(input, initial, {} as VideoContext), 'invalid_handle');
  expectCode(() => parent.add(input, initial, released), 'invalid_handle');
  expectCode(() => parent.add(input, { ...initial, x: NaN }), 'invalid_request');
  expect(local.calls().filter(([operation]) => operation === 'scene.add')).toEqual([]);
});

test.each(['streamVisible', 'recordingVisible'] as const)('%s uses boolean item properties', property => {
  const { item, respond, calls } = setup();
  const entry = item();
  respond.mockReturnValueOnce(true);
  expect(entry[property]).toBe(true);
  entry[property] = false;
  expect(calls().slice(-2)).toEqual([
    ['item.get', [itemDescriptor.id, property]], ['item.set', [itemDescriptor.id, property, false]],
  ]);
});

test('item.video wraps borrowed canvas identity anew and setter sends validated UID', () => {
  const { item, session, respond, calls } = setup();
  const entry = item();
  respond.mockReturnValueOnce(videoDescriptor).mockReturnValueOnce(videoDescriptor);
  const first = entry.video;
  const second = entry.video;
  expect(first).toBeInstanceOf(VideoContext);
  expect(second).not.toBe(first);
  expect(resolveVideoContext(session, first)).toBe(videoDescriptor.id);
  entry.video = first;
  entry.remove();
  expect(resolveVideoContext(session, first)).toBe(videoDescriptor.id);
  expect(calls().slice(-4)).toEqual([
    ['item.get', [itemDescriptor.id, 'video']], ['item.get', [itemDescriptor.id, 'video']],
    ['item.set', [itemDescriptor.id, 'video', videoDescriptor.id]], ['item.remove', [itemDescriptor.id]],
  ]);
});

test('video setter rejects foreign and forged wrappers without transport access', () => {
  const local = setup();
  const other = setup();
  const entry = local.item();
  const video = new VideoContext(other.session, other.session.createHandle('video', videoDescriptor.id));
  const count = local.request.mock.calls.length;
  expectCode(() => { entry.video = video; }, 'invalid_handle');
  expectCode(() => { entry.video = {} as VideoContext; }, 'invalid_handle');
  expect(local.request).toHaveBeenCalledTimes(count);
});

test.each([
  ['video', null], ['video', { kind: 'input', id: 'canvas' }], ['video', { kind: 'video', id: '' }],
  ['streamVisible', 1], ['recordingVisible', 'true'],
] as [keyof SceneItem, BridgeValue][])('invalid %s reply closes session', (property, value) => {
  const { item, respond, close } = setup();
  const entry = item();
  respond.mockReturnValueOnce(value);
  expectCode(() => entry[property], 'invalid_reply');
  expect(close).toHaveBeenCalledTimes(1);
});

test('backend canvas lifetime errors propagate without retaining or reviving a canvas', () => {
  const { item, request, respond, session } = setup();
  const entry = item();
  respond.mockReturnValueOnce(videoDescriptor);
  const canvas = entry.video;
  request.mockImplementationOnce(message => ({
    ...message, ok: false, error: { code: 'invalid_handle', message: 'Canvas destroyed' },
  }) as any);
  expectCode(() => { entry.video = canvas; }, 'invalid_handle');
  expect(resolveVideoContext(session, canvas)).toBe(videoDescriptor.id);
  request.mockImplementationOnce(message => ({
    ...message, ok: false, error: { code: 'invalid_handle', message: 'Canvas destroyed' },
  }) as any);
  expectCode(() => canvas.video, 'invalid_handle');
});

test('unsupported APIs reject explicitly without partial mutation or guessed fallback', () => {
  const { SceneFactory, scene, item, request } = setup();
  const parent = scene();
  const entry = item();
  const count = request.mock.calls.length;
  for (const action of [
    () => SceneFactory.createPrivate('Private'),
    () => parent.getItemAtIdx(0),
    () => parent.properties, () => entry.deferUpdateBegin(), () => entry.deferUpdateEnd(),
  ]) expectCode(action, 'not_implemented');
  expect(request).toHaveBeenCalledTimes(count);
});

test.each([0, 1, 2, 3])('duplicate mode %s wraps a distinct scene identity', mode => {
  const { scene, respond, calls } = setup();
  const parent = scene();
  respond.mockReturnValueOnce({ kind: 'scene', id: 'clone' });
  const copy = parent.duplicate('Copy', mode);
  expect(copy).toBeInstanceOf(Scene);
  expect(copy).not.toBe(parent);
  expect(calls().at(-1)).toEqual(['scene.duplicate', [sceneDescriptor.id, 'Copy', mode]]);
});

test('duplicate validates arguments and malformed replies', () => {
  const { scene, respond, request, close } = setup();
  const parent = scene();
  const count = request.mock.calls.length;
  for (const mode of [-1, 4, 1.5, NaN]) expect(() => parent.duplicate('Copy', mode)).toThrow(TypeError);
  expect(() => parent.duplicate('', 1)).toThrow(TypeError);
  expect(request).toHaveBeenCalledTimes(count);
  respond.mockReturnValueOnce({ kind: 'input', id: 'clone' });
  expectCode(() => parent.duplicate('Copy', 1), 'invalid_reply');
  expect(close).toHaveBeenCalledTimes(1);
});

test('nested scene items expose the scene source through an input wrapper', () => {
  const { item, respond, session } = setup();
  const entry = item();
  respond.mockReturnValueOnce({ kind: 'scene', id: 'nested' });
  expect(resolveInputSource(session, entry.source)).toBe('nested');
});
