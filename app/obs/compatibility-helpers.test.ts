import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

import { BridgeError, BridgeRequest, BridgeSession, BridgeValue } from './bridge-session';
import { type CompatibilityFilterInfo, type CompatibilitySourceInfo, createCompatibilityHelpers } from './compatibility-helpers';
import { createSceneFacade, SceneItemInfo } from './scene-facade';
import { createSourceFacade } from './source-facade';

function setup() {
  const respond = jest.fn((message: BridgeRequest): BridgeValue => {
    const [id, property] = message.args;
    if (message.operation === 'source.create' || message.operation === 'source.fromName') {
      return { id: String(message.args[message.operation === 'source.create' ? 1 : 0]), kind: 'input' };
    }
    if (message.operation === 'filter.create') return { id: String(message.args[1]), kind: 'filter' };
    if (message.operation === 'scene.create') return { id: String(id), kind: 'scene' };
    if (message.operation === 'scene.add') return { id: String(message.args[1]), kind: 'sceneItem' };
    if (message.operation === 'source.get') {
      return ({ audioMixers: 1, width: 1920, height: 1080, outputFlags: 3 } as Record<string, number>)[String(property)];
    }
    return null;
  });
  const request = jest.fn((message: BridgeRequest) => ({ ...message, ok: true, value: respond(message) }));
  const session = new BridgeSession('helpers', {
    request, subscribe: () => () => {}, close: jest.fn(),
  }, jest.fn());
  const factories = createSourceFacade(session);
  const helpers = createCompatibilityHelpers(factories);
  const scene = createSceneFacade(session).SceneFactory.create('scene')!;
  request.mockClear();
  const calls = () => request.mock.calls.map(([message]) => [message.operation, message.args]);
  return { factories, helpers, scene, calls, respond, session };
}

const sourceInfo = (name = 'source'): CompatibilitySourceInfo => ({ type: 'test', name, settings: { text: 'あ' } });
const itemInfo: SceneItemInfo & { name: string } = {
  name: 'source', scaleX: 1, scaleY: 2, visible: true, x: 3, y: 4, rotation: 5,
  crop: { left: 6, top: 7, right: 8, bottom: 9 }, streamVisible: true,
  recordingVisible: false, scaleFilter: 4, blendingMode: 1,
};

afterEach(() => jest.restoreAllMocks());

test('addItems looks up names, passes the flat transform and returns items in input order', () => {
  const { helpers, scene, calls } = setup();
  const items = helpers.addItems(scene, [itemInfo, { ...itemInfo, name: 'second' }]);
  expect(items).toHaveLength(2);
  expect(items.every(item => item !== null)).toBe(true);
  expect(calls().slice(0, 4)).toEqual([
    ['source.fromName', ['source']],
    ['scene.add', ['scene', 'source', { ...itemInfo, name: undefined, blendingMethod: 0 }]],
    ['source.fromName', ['second']],
    ['scene.add', ['scene', 'second', { ...itemInfo, name: undefined, blendingMethod: 0 }]],
  ]);
});

test('addItems retains null add results and propagates lookup failures', () => {
  const { helpers, scene, respond } = setup();
  respond.mockReturnValueOnce({ id: 'input', kind: 'input' }).mockReturnValueOnce(null);
  expect(helpers.addItems(scene, [itemInfo])).toEqual([null]);
  respond.mockReturnValueOnce(null);
  expect(() => helpers.addItems(scene, [itemInfo])).toThrow(BridgeError);
});

test('createSources uses audio defaults and applies deinterlace values before ordered filters', () => {
  const { helpers, calls } = setup();
  const filters: CompatibilityFilterInfo[] = [
    { type: 'filter', name: 'default', settings: {} },
    { type: 'filter', name: 'disabled', settings: { value: 2 }, enabled: false },
  ];
  const sources = helpers.createSources([{ ...sourceInfo(), filters }]);
  expect(sources).toHaveLength(1);
  expect(calls()).toEqual([
    ['source.create', ['test', 'source', { text: 'あ' }]],
    ['source.get', ['source', 'audioMixers']],
    ['source.set', ['source', 'muted', false]],
    ['source.set', ['source', 'volume', 1]],
    ['source.set', ['source', 'syncOffset', { sec: 0, nsec: 0 }]],
    ['source.set', ['source', 'deinterlaceMode', 0]],
    ['source.set', ['source', 'deinterlaceFieldOrder', 0]],
    ['filter.create', ['filter', 'default', {}]],
    ['source.set', ['default', 'enabled', true]],
    ['source.addFilter', ['source', 'default']],
    ['source.release', ['default']],
    ['filter.create', ['filter', 'disabled', { value: 2 }]],
    ['source.set', ['disabled', 'enabled', false]],
    ['source.addFilter', ['source', 'disabled']],
    ['source.release', ['disabled']],
  ]);
});

test('createSources preserves explicit false, zero, sync offsets and deinterlacing', () => {
  const { helpers, calls } = setup();
  helpers.createSources([{ ...sourceInfo(), muted: false, volume: 0, syncOffset: { sec: -1, nsec: 50 }, deinterlaceMode: 8, deinterlaceFieldOrder: 1 }]);
  expect(calls().slice(2)).toEqual([
    ['source.set', ['source', 'muted', false]],
    ['source.set', ['source', 'volume', 0]],
    ['source.set', ['source', 'syncOffset', { sec: -1, nsec: 50 }]],
    ['source.set', ['source', 'deinterlaceMode', 8]],
    ['source.set', ['source', 'deinterlaceFieldOrder', 1]],
  ]);
});

test('createSources does not touch audio properties of non-audio inputs', () => {
  const { helpers, calls, respond } = setup();
  respond.mockReturnValueOnce({ id: 'silent', kind: 'input' }).mockReturnValueOnce(0);
  helpers.createSources([sourceInfo('silent')]);
  expect(calls().filter(([, args]) => (args as unknown[])[1] === 'volume')).toEqual([]);
  expect(calls()).toHaveLength(4);
});

test('creation failures are isolated per source/filter, but configuration failures propagate', () => {
  const { helpers, factories } = setup();
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(factories.InputFactory, 'create')
    .mockImplementationOnce(() => { throw new Error('unsupported'); })
    .mockReturnValueOnce(null);
  jest.spyOn(factories.FilterFactory, 'create')
    .mockImplementationOnce(() => { throw new Error('missing filter'); })
    .mockReturnValueOnce(null);
  expect(helpers.createSources([
    sourceInfo('throws'), sourceInfo('null'),
    { ...sourceInfo('valid'), filters: ['throws', 'null', 'valid'].map(name => ({ type: 'filter', name, settings: {} })) },
  ])).toHaveLength(1);
  expect(error).toHaveBeenCalledTimes(2);
  expect(warning).toHaveBeenCalledTimes(1);
  const failing = setup();
  failing.respond.mockReturnValueOnce({ id: 'input', kind: 'input' }).mockReturnValueOnce('invalid');
  expect(() => failing.helpers.createSources([sourceInfo()])).toThrow(BridgeError);
});

test('getSourcesSize preserves duplicates and order and omits missing sources without releasing lookups', () => {
  const { helpers, calls, respond } = setup();
  respond.mockReturnValueOnce(null);
  expect(helpers.getSourcesSize(['missing', 'source', 'source'])).toEqual([
    { name: 'source', width: 1920, height: 1080, outputFlags: 3 },
    { name: 'source', width: 1920, height: 1080, outputFlags: 3 },
  ]);
  expect(calls().map(([operation]) => operation)).toEqual([
    'source.fromName', 'source.fromName', 'source.get', 'source.get', 'source.get',
    'source.fromName', 'source.get', 'source.get', 'source.get',
  ]);
});

test('empty and non-array arguments preserve OSN behavior without requests', () => {
  const { helpers, scene, calls } = setup();
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  for (const value of [[], null, undefined, {}, 'invalid']) {
    expect(helpers.addItems(scene, value as never)).toEqual([]);
    expect(helpers.getSourcesSize(value as never)).toEqual([]);
    expect(helpers.createSources(value as never)).toEqual([]);
  }
  expect(error).toHaveBeenCalledTimes(4);
  expect(calls()).toEqual([]);
});

test('helpers match module.js behavior using plain factories without loading its native addon', () => {
  function factories() {
    const input = {
      audioMixers: 1, width: 12, height: 34, outputFlags: 3,
      deinterlaceMode: 0, deinterlaceFieldOrder: 0,
      addFilter: jest.fn(),
    };
    const filter = { enabled: true, release: jest.fn() };
    return {
      InputFactory: { create: jest.fn(() => input), fromName: jest.fn(() => input) },
      FilterFactory: { create: jest.fn(() => filter) }, input, filter,
    };
  }
  const legacy = factories();
  const bridge = factories();
  const exports: Record<string, (...args: unknown[]) => unknown> = {};
  const fakeObs = { Input: legacy.InputFactory, Filter: legacy.FilterFactory, IPC: { setServerPath: jest.fn() } };
  runInNewContext(readFileSync(resolve(__dirname, '../../node_modules/obs-studio-node/module.js'), 'utf8'), {
    exports, __dirname,
    require: (name: string) => {
      if (name === './obs_studio_client.node') return fakeObs;
      if (name === 'path') return { resolve: (...parts: string[]) => parts.join('\\') };
      if (name === 'fs') return { existsSync: () => false };
      throw new Error(`Unexpected dependency: ${name}`);
    },
    console,
  });
  const helpers = createCompatibilityHelpers(bridge as unknown as Parameters<typeof createCompatibilityHelpers>[0]);
  const info = { ...sourceInfo(), deinterlaceMode: 2, deinterlaceFieldOrder: 1, filters: [{ type: 'filter', name: 'filter', settings: {}, enabled: false }] };
  exports.createSources([info]);
  helpers.createSources([info]);
  for (const property of ['muted', 'volume', 'syncOffset', 'deinterlaceMode', 'deinterlaceFieldOrder']) {
    expect((bridge.input as unknown as Record<string, unknown>)[property]).toEqual((legacy.input as unknown as Record<string, unknown>)[property]);
  }
  expect(bridge.filter.enabled).toBe(legacy.filter.enabled);
  expect(bridge.filter.release).toHaveBeenCalledTimes(1);
  expect(helpers.getSourcesSize(['source'])).toEqual(exports.getSourcesSize(['source']));
});
