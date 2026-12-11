import { BridgeError, BridgeRequest, BridgeSession, BridgeValue } from './bridge-session';
import { createSourceFacade } from './source-facade';
import { getSourceProperties, SourceProperties } from './source-properties';

function descriptor(type: number, value?: BridgeValue, details: BridgeValue = {}) {
  return {
    name: `property_${type}`, description: 'Description', longDescription: 'Long description',
    enabled: true, visible: false, type, details,
    ...(value === undefined ? {} : { value }),
  } as BridgeValue;
}

function setup(entries: BridgeValue = []) {
  const respond = jest.fn((_request: BridgeRequest): BridgeValue => entries);
  const request = jest.fn((message: BridgeRequest) => ({ ...message, ok: true, value: respond(message) }));
  const close = jest.fn();
  const session = new BridgeSession('properties', { request, close, subscribe: () => () => {} }, jest.fn());
  const handle = session.createHandle('input', '9007199254740993');
  const properties = () => getSourceProperties(session, handle)!;
  return { session, handle, respond, request, close, properties };
}

const shapes = [
  descriptor(0), descriptor(1, true),
  descriptor(2, 12, { type: 0, min: -50, max: 50, step: 1 }),
  descriptor(3, 0.5, { type: 1, min: 0, max: 1, step: 0.1 }),
  descriptor(4, 'Text', { type: 3, infoType: 1 }),
  descriptor(5, 'movie.mp4', { type: 0, filter: '*.mp4', defaultPath: 'C:\\media' }),
  ...[1, 2, 3, 4].map(format => descriptor(6, format < 3 ? 1 : format === 3 ? 'option' : true, {
    type: 2, format, items: [{ name: 'Option', enabled: false, value: format < 3 ? 1 : format === 3 ? 'option' : true }],
  })),
  descriptor(7, -16777216), descriptor(8),
  descriptor(9, { face: 'Arial', style: 'Regular', path: '', size: 12, flags: 0 }),
  descriptor(10, [{ value: 'movie.mp4' }], { type: 2, filter: '*.mp4', defaultPath: '' }),
  descriptor(14),
];

test.each(shapes.map((shape, index) => [index, shape] as const))('typed snapshot %s preserves native value/details', (_index, shape) => {
  const { properties, request } = setup([shape]);
  const prop = properties().first()!;
  expect(prop.value).toEqual((shape as any).value);
  expect(prop.details).toEqual((shape as any).details);
  expect(prop.status).toBeUndefined();
  expect(request.mock.calls[0][0]).toMatchObject({ operation: 'source.properties', args: ['9007199254740993'] });
});

test('iteration and name lookup return independent wrappers and undefined at boundaries', () => {
  const { properties, request } = setup([descriptor(1, true), descriptor(8)]);
  const list = properties();
  expect(list).toBeInstanceOf(SourceProperties);
  expect(list.status).toBeUndefined();
  expect(list.count()).toBe(2);
  expect(list.first()!.name).toBe('property_1');
  expect(list.first()).not.toBe(list.first());
  expect(list.first()!.is_first()).toBe(true);
  expect(list.last()!.is_first()).toBe(false);
  expect(list.last()!.is_last()).toBe(false);
  expect(list.first()!.next()!.name).toBe('property_8');
  expect(list.last()!.next()).toBeUndefined();
  expect(list.get('property_8')!.description).toBe('Description');
  expect(list.get('property_8')!.longDescription).toBe('Long description');
  expect(list.get('property_8')!.enabled).toBe(true);
  expect(list.get('property_8')!.visible).toBe(false);
  expect(list.get('missing')).toBeUndefined();
  expect((): unknown => list.first()!.previous()).toThrow(BridgeError);
  expect(request).toHaveBeenCalledTimes(1);
});

test('no properties and empty properties preserve distinct native results', () => {
  expect(setup(null).properties()).toBeUndefined();
  const empty = setup().properties();
  expect(empty.count()).toBe(0);
  expect(empty.first()).toBeUndefined();
  expect(empty.last()).toBeUndefined();
});

test('nested groups are already flattened in native order without group entries', () => {
  const { properties } = setup([
    descriptor(1, true), { ...(descriptor(8) as object), name: 'nested_button' }, descriptor(7, 123),
  ]);
  const list = properties();
  expect(list.count()).toBe(3);
  expect(list.get('group')).toBeUndefined();
  expect(list.first()!.next()!.name).toBe('nested_button');
});

test('snapshots and returned compound values are isolated; refreshing fetches new data', () => {
  const entry = descriptor(10, [{ value: 'old' }], { type: 0, filter: '', defaultPath: '' }) as any;
  const { properties, respond } = setup([entry]);
  const prop = properties().first()!;
  (prop.value as any[])[0].value = 'mutated';
  prop.details.filter = 'mutated';
  entry.value[0].value = 'transport mutation';
  expect(prop.value).toEqual([{ value: 'old' }]);
  expect(prop.details.filter).toBe('');
  respond.mockReturnValue([descriptor(1, false)]);
  expect(properties().first()!.value).toBe(false);
  expect(prop.value).toEqual([{ value: 'old' }]);
});

test('dynamic native lists and plugin actions require fresh property requests, even with a false refresh hint', () => {
  const { properties, respond, request } = setup();
  let device = 'first device';
  respond.mockImplementation(message => {
    if (message.operation === 'source.propertyModified') { device = 'modified device'; return false; }
    if (message.operation === 'source.propertyClicked') { device = 'clicked device'; return false; }
    return [descriptor(6, device, { type: 0, format: 3, items: [{ name: device, value: device, enabled: true }] })];
  });
  const first = properties().first()!;
  expect(first.value).toBe('first device');
  device = 'hotplug without an event';
  expect(properties().first()!.value).toBe(device);
  expect(first.modified({})).toBe(false);
  expect(properties().first()!.value).toBe('modified device');
  expect(first.buttonClicked()).toBe(true);
  expect(properties().first()!.value).toBe('modified device');
  expect(first.value).toBe('first device');
  expect(request.mock.calls.map(([message]) => message.operation)).toEqual([
    'source.properties', 'source.properties', 'source.propertyModified', 'source.properties',
    'source.propertyClicked', 'source.propertyModified', 'source.properties',
  ]);
});

test('property enumeration side effects are visible to subsequent settings reads', () => {
  const { session, respond, request } = setup();
  respond.mockReturnValueOnce({ kind: 'input', id: 'source-uid' });
  const source = createSourceFacade(session).InputFactory.create('test', 'name')!;
  let text = 'before enumeration';
  respond.mockImplementation(message => {
    if (message.operation === 'source.properties') { text = 'plugin enumeration update'; return []; }
    return { text };
  });
  expect(source.settings).toEqual({ text: 'before enumeration' });
  expect(source.properties!.count()).toBe(0);
  expect(source.settings).toEqual({ text: 'plugin enumeration update' });
  expect(request.mock.calls.slice(1).map(([message]) => message.operation)).toEqual([
    'source.get', 'source.properties', 'source.get',
  ]);
});

test('modified forwards settings and boolean refresh hint without updating source settings', () => {
  const { properties, respond, request } = setup([descriptor(1, true)]);
  const prop = properties().first()!;
  respond.mockReturnValue(true);
  expect(prop.modified({ property_1: false, nested: { value: [1, 'two'] } })).toBe(true);
  expect(request.mock.calls[1][0]).toMatchObject({
    operation: 'source.propertyModified', args: ['9007199254740993', 'property_1', { property_1: false, nested: { value: [1, 'two'] } }],
  });
  respond.mockReturnValue(false);
  expect(prop.modified({})).toBe(false);
  expect(prop.value).toBe(true);
  expect(() => prop.modified({ value: Infinity })).toThrow(BridgeError);
  expect(() => prop.modified(undefined as any)).toThrow(BridgeError);
  expect(request).toHaveBeenCalledTimes(3);
});

test('buttonClicked ignores its argument/callback result and follows up with empty-JSON Modified', () => {
  const { properties, respond, request } = setup([descriptor(8)]);
  const prop = properties().first()!;
  respond.mockReturnValue(false);
  expect(prop.buttonClicked({ arbitrary: () => {} })).toBe(true);
  expect(request.mock.calls.slice(1).map(([message]) => [message.operation, message.args])).toEqual([
    ['source.propertyClicked', ['9007199254740993', 'property_8']],
    ['source.propertyModified', ['9007199254740993', 'property_8', null]],
  ]);
});

test('button follow-up operation failure is tolerated, clicked failure is not', () => {
  const { properties, request, close } = setup([descriptor(8)]);
  const prop = properties().first()!;
  request.mockImplementation(message => message.operation === 'source.propertyModified'
    ? { ...message, ok: false, error: { code: 'property_error', message: 'Failed' } } as any
    : { ...message, ok: true, value: true });
  expect(prop.buttonClicked()).toBe(true);
  expect(close).not.toHaveBeenCalled();
  request.mockImplementation(message => ({ ...message, ok: false, error: { code: 'property_error', message: 'Failed' } }) as any);
  expect(() => prop.buttonClicked()).toThrow('Failed');
});

test('properties retain independent UID after Source wrapper release; backend determines native lifetime', () => {
  const { properties, session, handle, request, respond } = setup([descriptor(8)]);
  const prop = properties().first()!;
  session.releaseHandle(handle);
  respond.mockReturnValue(false);
  expect(prop.name).toBe('property_8');
  expect(prop.modified({})).toBe(false);
  expect(request.mock.calls[1][0].args).toEqual(['9007199254740993', 'property_8', {}]);
  session.close();
  expect(prop.name).toBe('property_8');
  expect(() => prop.buttonClicked()).toThrow(BridgeError);
  expect(request).toHaveBeenCalledTimes(2);
});

test.each([{}, [descriptor(12)], [descriptor(1, 2)], [descriptor(2, 1)], [descriptor(6, 'value', { type: 2, format: 3, items: [{}] })]])(
  'malformed snapshot closes the session: %j', value => {
    const { properties, close } = setup(value);
    expect(() => properties()).toThrow(BridgeError);
    expect(close).toHaveBeenCalledTimes(1);
  },
);

test.each(['source.propertyClicked', 'source.propertyModified'])('malformed %s result closes session', operation => {
  const { properties, respond, close } = setup([descriptor(8)]);
  const prop = properties().first()!;
  respond.mockImplementation(message => message.operation === operation ? null : true);
  expect(() => operation === 'source.propertyClicked' ? prop.buttonClicked() : prop.modified({})).toThrow(BridgeError);
  expect(close).toHaveBeenCalledTimes(1);
});

test.each(['input', 'filter'])('Source properties getter supports %s wrappers with unchanged UID', kind => {
  const { session, respond, request } = setup();
  const factory = createSourceFacade(session);
  respond.mockReturnValueOnce({ kind, id: 'source-uid' });
  const source = kind === 'input' ? factory.InputFactory.create('test', 'name')! : factory.FilterFactory.create('test', 'name')!;
  respond.mockReturnValue([descriptor(1, true)]);
  expect(source.properties!.first()!.value).toBe(true);
  expect(request.mock.calls[1][0]).toMatchObject({ operation: 'source.properties', args: ['source-uid'] });
});
