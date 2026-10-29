import { BridgeError, BridgeRequest, BridgeSession, BridgeValue } from './bridge-session';
import { createSourceFacade, FilterSource, InputSource, resolveFilterSource, resolveInputSource } from './source-facade';

const inputDescriptor = { id: '9007199254740993', kind: 'input' };
const filterDescriptor = { id: '9007199254740995', kind: 'filter' };

function setup() {
  const respond = jest.fn((_message: BridgeRequest): BridgeValue => null);
  const request = jest.fn((message: BridgeRequest) => ({ ...message, ok: true, value: respond(message) }));
  const close = jest.fn();
  const session = new BridgeSession('filter-session', {
    request, close, subscribe: () => () => {},
  }, jest.fn());
  const { InputFactory, FilterFactory } = createSourceFacade(session);
  function createInput() {
    respond.mockReturnValueOnce(inputDescriptor);
    return InputFactory.create('test_input', 'Input')!;
  }
  function createFilter() {
    respond.mockReturnValueOnce(filterDescriptor);
    return FilterFactory.create('test_filter', 'Filter')!;
  }
  return { session, InputFactory, FilterFactory, respond, request, close, createInput, createFilter };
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

function operations(request: ReturnType<typeof setup>['request']) {
  return request.mock.calls.map(([message]) => [message.operation, message.args]);
}

test('filter factory returns synchronous wrappers, default settings and nullable failure', () => {
  const { FilterFactory, respond, request } = setup();
  respond.mockReturnValueOnce(['gain_filter', 'noise_suppress_filter']);
  expect(FilterFactory.types()).toEqual(['gain_filter', 'noise_suppress_filter']);
  respond.mockReturnValueOnce(filterDescriptor);
  const filter = FilterFactory.create('gain_filter', 'Gain', { nested: { db: -5 } });
  expect(filter).toBeInstanceOf(FilterSource);
  expect(filter).not.toBeInstanceOf(InputSource);
  expect(FilterFactory.create('missing', 'Missing')).toBeNull();
  expect(operations(request)).toEqual([
    ['filter.types', []],
    ['filter.create', ['gain_filter', 'Gain', { nested: { db: -5 } }]],
    ['filter.create', ['missing', 'Missing', {}]],
  ]);
});

const getters = [
  ['id', 'gain_filter'], ['name', 'Gain'], ['type', 1], ['status', 0],
  ['outputFlags', 2], ['configurable', true], ['flags', 3], ['muted', false],
  ['enabled', true], ['settings', { db: -5 }], ['slowUncachedSettings', { db: -4 }],
] as const;

test.each(getters)('filter getter %s reads shared Source protocol without a local cache', (property, value) => {
  const { createFilter, respond, request } = setup();
  const filter = createFilter();
  respond.mockReturnValue(value as BridgeValue);
  expect(filter[property]).toEqual(value);
  expect(filter[property]).toEqual(value);
  expect(operations(request).slice(1)).toEqual([
    ['source.get', [filterDescriptor.id, property]], ['source.get', [filterDescriptor.id, property]],
  ]);
});

test.each([
  ['name', 'New name'], ['flags', 7], ['muted', true], ['enabled', false],
] as const)('filter setter %s forwards through shared Source protocol', (property, value) => {
  const { createFilter, request } = setup();
  const filter = createFilter();
  Object.assign(filter, { [property]: value });
  expect(operations(request).slice(1)).toEqual([
    ['source.set', [filterDescriptor.id, property, value]],
  ]);
});

test('filter update and save return void without merging settings', () => {
  const { createFilter, request } = setup();
  const filter = createFilter();
  expect(filter.update({ partial: true })).toBeUndefined();
  expect(filter.save()).toBeUndefined();
  expect(operations(request).slice(1)).toEqual([
    ['source.update', [filterDescriptor.id, { partial: true }]], ['source.save', [filterDescriptor.id]],
  ]);
});

test('filter lists preserve backend order and create distinct wrappers on every lookup', () => {
  const { session, createInput, respond, request } = setup();
  const input = createInput();
  const other = { id: '9007199254740997', kind: 'filter' };
  respond.mockReturnValueOnce([other, filterDescriptor]);
  const first = input.filters;
  respond.mockReturnValueOnce([filterDescriptor, other]);
  const second = input.filters;
  expect(first.every(filter => filter instanceof FilterSource)).toBe(true);
  respond.mockReturnValueOnce(filterDescriptor);
  const found = input.findFilter('Filter')!;
  expect(found).not.toBe(first[1]);
  expect(second[0]).not.toBe(first[1]);
  respond.mockReturnValueOnce(null);
  expect(input.findFilter('Missing')).toBeUndefined();
  expect(operations(request).slice(1)).toEqual([
    ['source.filters', [inputDescriptor.id]], ['source.filters', [inputDescriptor.id]],
    ['source.findFilter', [inputDescriptor.id, 'Filter']], ['source.findFilter', [inputDescriptor.id, 'Missing']],
  ]);
  expect(first.map(filter => resolveFilterSource(session, filter))).toEqual([other.id, filterDescriptor.id]);
  expect(second.map(filter => resolveFilterSource(session, filter))).toEqual([filterDescriptor.id, other.id]);
});

test('attach, all order movements and detach return void; detach does not release the filter', () => {
  const { createInput, createFilter, respond, request } = setup();
  const input = createInput();
  const filter = createFilter();
  expect(input.addFilter(filter)).toBeUndefined();
  for (const movement of [0, 1, 2, 3]) expect(input.setFilterOrder(filter, movement)).toBeUndefined();
  expect(input.removeFilter(filter)).toBeUndefined();
  respond.mockReturnValueOnce('Still alive');
  expect(filter.name).toBe('Still alive');
  expect(operations(request).slice(2)).toEqual([
    ['source.addFilter', [inputDescriptor.id, filterDescriptor.id]],
    ...[0, 1, 2, 3].map(movement => ['source.setFilterOrder', [inputDescriptor.id, filterDescriptor.id, movement]]),
    ['source.removeFilter', [inputDescriptor.id, filterDescriptor.id]],
    ['source.get', [filterDescriptor.id, 'name']],
  ]);
});

test('filter handles reject foreign, forged, wrong-kind and removed wrappers before transport', () => {
  const { session, createInput, createFilter, request } = setup();
  const input = createInput();
  const filter = createFilter();
  const foreign = setup().createFilter();
  expect(resolveFilterSource(session, filter)).toBe(filterDescriptor.id);
  expectCode(() => resolveInputSource(session, filter as unknown as InputSource), 'invalid_handle');
  for (const invalid of [foreign, input, { ...filter }, Object.create(FilterSource.prototype), null]) {
    for (const action of [
      () => input.addFilter(invalid as FilterSource), () => input.removeFilter(invalid as FilterSource),
      () => input.setFilterOrder(invalid as FilterSource, 0),
    ]) expectCode(action, 'invalid_handle');
  }
  expect(request).toHaveBeenCalledTimes(2);
  filter.remove();
  expectCode(() => input.addFilter(filter), 'invalid_handle');
  expectCode(() => filter.name, 'invalid_handle');
  expect(request).toHaveBeenCalledTimes(3);
});

test.each([-1, 4, 0.5, NaN, Infinity])('invalid movement %s is rejected locally', movement => {
  const { createInput, createFilter, request } = setup();
  const input = createInput();
  const filter = createFilter();
  expectCode(() => input.setFilterOrder(filter, movement), 'invalid_request');
  expect(request).toHaveBeenCalledTimes(2);
});

test('release preserves every wrapper UID while attached and forwards repeated releases to native', () => {
  const { session, createInput, createFilter, respond, request } = setup();
  const input = createInput();
  const owner = createFilter();
  input.addFilter(owner);
  respond.mockReturnValueOnce(filterDescriptor);
  const borrowed = input.findFilter('Filter')!;
  expect(borrowed.release()).toBeUndefined();
  borrowed.release();
  borrowed.save();
  respond.mockReturnValueOnce('Still attached');
  expect(borrowed.name).toBe('Still attached');
  expect(resolveFilterSource(session, borrowed)).toBe(filterDescriptor.id);
  owner.save();
  owner.release();
  owner.release();
  respond.mockReturnValueOnce([filterDescriptor]);
  expect(input.filters).toHaveLength(1);
  expect(operations(request).filter(([operation]) => operation === 'source.release')).toEqual([
    ['source.release', [filterDescriptor.id]], ['source.release', [filterDescriptor.id]],
    ['source.release', [filterDescriptor.id]], ['source.release', [filterDescriptor.id]],
  ]);
  input.removeFilter(borrowed);
  request.mockImplementation(message => ({
    ...message, ok: false, error: { code: 'invalid_reference', message: 'Filter was destroyed after detach' },
  }) as any);
  for (const wrapper of [owner, borrowed]) {
    expect(resolveFilterSource(session, wrapper)).toBe(filterDescriptor.id);
    expectCode(() => wrapper.save(), 'invalid_reference');
    expectCode(() => wrapper.release(), 'invalid_reference');
  }
});

test('filter remove invalidates only its wrapper, unlike Input.remove', () => {
  const { createInput, createFilter, respond, request } = setup();
  const input = createInput();
  const owner = createFilter();
  respond.mockReturnValueOnce(filterDescriptor);
  const borrowed = input.findFilter('Filter')!;
  expect(borrowed.remove()).toBeUndefined();
  for (const action of [() => borrowed.name, () => borrowed.remove(), () => borrowed.release()]) {
    expectCode(action, 'invalid_handle');
  }
  owner.save();
  expect(operations(request).slice(3)).toEqual([
    ['source.remove', [filterDescriptor.id]], ['source.save', [filterDescriptor.id]],
  ]);
});

test.each(['remove', 'release'] as const)('failed filter %s retains its handle for an explicit retry', method => {
  const { createFilter, request } = setup();
  const filter = createFilter();
  request.mockImplementationOnce(message => ({
    ...message, ok: false, error: { code: 'busy', message: 'Busy' },
  }) as any);
  expectCode(() => filter[method](), 'busy');
  filter.save();
  filter[method]();
  if (method === 'remove') expectCode(() => filter.save(), 'invalid_handle');
  else expect(filter.save()).toBeUndefined();
});

test('closed sessions reject all filter APIs without transport requests', () => {
  const { session, createInput, createFilter, FilterFactory, request } = setup();
  const input = createInput();
  const filter = createFilter();
  session.close();
  for (const action of [
    () => FilterFactory.types(), () => FilterFactory.create('type', 'name'),
    () => input.filters, () => input.findFilter('name'), () => input.addFilter(filter),
    () => input.removeFilter(filter), () => input.setFilterOrder(filter, 0),
    () => filter.name, () => { filter.enabled = false; }, () => filter.update({}),
    () => filter.save(), () => filter.remove(), () => filter.release(),
  ]) expectCode(action, 'session_closed');
  expect(request).toHaveBeenCalledTimes(2);
});

test.each([{}, { id: '', kind: 'filter' }, { id: '1', kind: 'input' }, 3, []])(
  'malformed filter descriptor %j closes the session for factories, lists and lookups', descriptor => {
    for (const method of ['create', 'filters', 'findFilter']) {
      const { FilterFactory, createInput, respond, close } = setup();
      const input = createInput();
      respond.mockReturnValueOnce((method === 'filters' ? [descriptor] : descriptor) as BridgeValue);
      expectCode(() => method === 'create' ? FilterFactory.create('type', 'name')
        : method === 'filters' ? input.filters : input.findFilter('name'), 'invalid_reply');
      expect(close).toHaveBeenCalledTimes(1);
    }
  },
);

test.each([null, {}, [null]])('malformed filter list %j closes the session', value => {
  const { createInput, respond, close } = setup();
  const input = createInput();
  respond.mockReturnValueOnce(value as BridgeValue);
  expectCode(() => input.filters, 'invalid_reply');
  expect(close).toHaveBeenCalledTimes(1);
});

test.each([
  ['name', 0], ['type', '1'], ['enabled', 1], ['settings', []], ['slowUncachedSettings', null],
] as const)('malformed filter %s reply closes the session', (property, value) => {
  const { createFilter, respond, close } = setup();
  const filter = createFilter();
  respond.mockReturnValueOnce(value as BridgeValue);
  expectCode(() => filter[property], 'invalid_reply');
  expect(close).toHaveBeenCalledTimes(1);
});

test('invalid filter types and outgoing settings are rejected', () => {
  const { FilterFactory, respond, close } = setup();
  respond.mockReturnValueOnce(['gain_filter', 1]);
  expectCode(() => FilterFactory.types(), 'invalid_reply');
  expect(close).toHaveBeenCalledTimes(1);
  const { createFilter, request } = setup();
  const filter = createFilter();
  expectCode(() => filter.update({ db: undefined } as any), 'invalid_request');
  expectCode(() => { filter.flags = Infinity; }, 'invalid_request');
  expect(request).toHaveBeenCalledTimes(1);
});

test('filter properties use shared source protocol and nullable/native snapshots', () => {
  const { createFilter, respond, request } = setup();
  const filter = createFilter();
  expect(filter.properties).toBeUndefined();
  respond.mockReturnValueOnce([{
    name: 'db', description: 'Gain', longDescription: '', enabled: true, visible: true,
    type: 3, value: -5, details: { type: 1, min: -30, max: 30, step: 0.1 },
  }]);
  const properties = filter.properties!;
  expect(properties.count()).toBe(1);
  expect(properties.first()!.name).toBe('db');
  expect(properties.get('db')!.value).toBe(-5);
  expect(operations(request).slice(1)).toEqual([
    ['source.properties', [filterDescriptor.id]],
    ['source.properties', [filterDescriptor.id]],
  ]);
});

test('out-of-scope Filter APIs fail explicitly without transport requests', () => {
  const { createFilter, request } = setup();
  const filter = createFilter();
  for (const action of [
    () => filter.load(), () => filter.callHandler('handler', ''),
    () => filter.sendMouseClick({}), () => filter.sendMouseMove({}), () => filter.sendMouseWheel({}),
    () => filter.sendFocus(true), () => filter.sendKeyClick({}),
  ]) expectCode(action, 'not_implemented');
  expect(request).toHaveBeenCalledTimes(1);
});
