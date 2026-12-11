import { BridgeError, BridgeRequest, BridgeSession, BridgeValue } from './bridge-session';
import { createSettingsFacade, settingsCategories,SettingsParameter } from './settings-facade';

function setup() {
  const respond = jest.fn((_message: BridgeRequest): BridgeValue => null);
  const request = jest.fn((message: BridgeRequest) => ({ ...message, ok: true, value: respond(message) }));
  const close = jest.fn();
  const session = new BridgeSession('settings', {
    request, subscribe: () => () => {}, close,
  }, jest.fn());
  return { ...createSettingsFacade(session), respond, request, close, session };
}
function parameter(overrides: Partial<SettingsParameter> = {}): SettingsParameter {
  return {
    name: 'SampleRate', type: 'OBS_PROPERTY_LIST', subType: 'OBS_COMBO_FORMAT_INT',
    description: 'Sample Rate (requires a restart)', currentValue: 44100,
    values: [{ '44.1khz': 44100 }, { '48khz': 48000 }],
    visible: true, enabled: true, masked: false, minVal: -200, maxVal: 200, stepVal: 1,
    ...overrides,
  };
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

test('fixed OSN categories are local, ordered, fresh and include StreamSecond/Hotkeys', () => {
  const { NodeObs, request } = setup();
  const categories = NodeObs.OBS_settings_getListCategories();
  expect(categories).toEqual(settingsCategories);
  categories.pop();
  expect(NodeObs.OBS_settings_getListCategories()).toEqual(settingsCategories);
  expect(request).not.toHaveBeenCalled();
});

test('unknown settings categories return the fixed OSN empty array without IPC', () => {
  const { NodeObs, request } = setup();
  expect(NodeObs.OBS_settings_getSettings('Comment')).toEqual([]);
  expect(request).not.toHaveBeenCalled();
});

test('known categories preserve data/type, conditional parameters and singleton-key choices', () => {
  const { NodeObs, respond, request } = setup();
  const reply = { data: [{ nameSubCategory: 'Untitled', parameters: [parameter()] }], type: 0 };
  respond.mockReturnValue(reply as unknown as BridgeValue);
  expect(NodeObs.OBS_settings_getSettings('Audio')).toEqual(reply);
  expect(request.mock.calls[0][0]).toMatchObject({ operation: 'settings.get', args: ['Audio'] });
});

test.each(['Stream', 'StreamSecond', 'Output', 'Advanced'])('extended category %s preserves plugin metadata and reply type', category => {
  const { NodeObs, respond, request } = setup();
  const reply = { data: [{ nameSubCategory: 'Untitled', parameters: [parameter({
    name: 'password', type: 'OBS_PROPERTY_EDIT_TEXT', subType: '', currentValue: '',
    masked: true, enabled: false, values: [],
  })] }], type: category === 'Output' ? 1 : 0 };
  respond.mockReturnValue(reply as unknown as BridgeValue);
  expect(NodeObs.OBS_settings_getSettings(category)).toEqual(reply);
  expect(request.mock.calls[0][0]).toMatchObject({ operation: 'settings.get', args: [category] });
});

test('extended Output saves recording bitmasks and prefixed encoder fields without metadata', () => {
  const { NodeObs, request } = setup();
  NodeObs.OBS_settings_saveSettings('Output', [{ nameSubCategory: 'Recording', parameters: [
    parameter({ name: 'RecTracks', type: 'OBS_PROPERTY_BITMASK', subType: '', currentValue: 3 }),
    parameter({ name: 'Recbitrate', type: 'OBS_PROPERTY_INT', subType: '', currentValue: 6000 }),
  ] }]);
  expect(request.mock.calls[0][0]).toMatchObject({ operation: 'settings.save', args: ['Output', [{
    nameSubCategory: 'Recording', parameters: [
      { name: 'RecTracks', type: 'OBS_PROPERTY_BITMASK', subType: '', currentValue: 3 },
      { name: 'Recbitrate', type: 'OBS_PROPERTY_INT', subType: '', currentValue: 6000 },
    ],
  }]] });
});

test('Advanced ducking saves a boolean without inventing a separate ducking dispatch', () => {
  const { NodeObs, request } = setup();
  NodeObs.OBS_settings_saveSettings('Advanced', [{ nameSubCategory: 'Audio', parameters: [
    parameter({ name: 'DisableAudioDucking', type: 'OBS_PROPERTY_BOOL', subType: '', currentValue: false }),
  ] }]);
  expect(request.mock.calls[0][0]).toMatchObject({ operation: 'settings.save', args: ['Advanced', [{
    nameSubCategory: 'Audio', parameters: [
      { name: 'DisableAudioDucking', type: 'OBS_PROPERTY_BOOL', subType: '', currentValue: false },
    ],
  }]] });
});

test('Hotkeys preserves the fixed OSN empty object, not an invented data array', () => {
  const { NodeObs, respond } = setup();
  respond.mockReturnValue({});
  expect(NodeObs.OBS_settings_getSettings('Hotkeys')).toEqual({});
});

test('save strips UI metadata, is synchronous and returns undefined rather than true', () => {
  const { NodeObs, request } = setup();
  const groups = [{ nameSubCategory: 'Untitled', parameters: [parameter()] }];
  expect(NodeObs.OBS_settings_saveSettings('Audio', groups)).toBeUndefined();
  expect(request.mock.calls[0][0]).toMatchObject({
    operation: 'settings.save', args: ['Audio', [{ nameSubCategory: 'Untitled', parameters: [{
      name: 'SampleRate', type: 'OBS_PROPERTY_LIST', subType: 'OBS_COMBO_FORMAT_INT', currentValue: 44100,
    }] }]],
  });
  expect(groups[0].parameters[0].values).toHaveLength(2);
});

test.each([
  ['OBS_PROPERTY_UINT', '', -1, 4294967295],
  ['OBS_PROPERTY_BITMASK', '', 4294967298, 2],
  ['OBS_PROPERTY_INT', '', 30.9, 30],
  ['OBS_PROPERTY_LIST', 'OBS_COMBO_FORMAT_INT', 48000.9, 48000],
  ['OBS_PROPERTY_BOOL', '', 'false', true],
  ['OBS_PROPERTY_EDIT_TEXT', '', 123, '123'],
  ['OBS_INPUT_RESOLUTION_LIST', 'OBS_COMBO_FORMAT_STRING', '1920x1080', '1920x1080'],
  ['OBS_PROPERTY_DOUBLE', '', 10.5, 10.5],
  ['OBS_PROPERTY_LIST', 'OBS_COMBO_FORMAT_FLOAT', 1.5, 1.5],
])('save mirrors OSN conversion %s/%s', (type, subType, value, expected) => {
  const { NodeObs, request } = setup();
  NodeObs.OBS_settings_saveSettings('Video', [{
    nameSubCategory: 'Untitled', parameters: [parameter({ type, subType, currentValue: value })],
  }]);
  const groups = request.mock.calls[0][0].args[1] as { parameters: { currentValue: BridgeValue }[] }[];
  expect(groups[0].parameters[0].currentValue).toBe(expected);
});

test('unsupported categories and disk-save failures propagate without closing the session', () => {
  const { NodeObs, request, close } = setup();
  request.mockImplementationOnce(message => ({
    ...message, ok: false, error: { code: 'unsupported_category', message: 'Missing service owner' },
  } as unknown as ReturnType<typeof request>));
  expectCode(() => NodeObs.OBS_settings_getSettings('Stream'), 'unsupported_category');
  request.mockImplementationOnce(message => ({
    ...message, ok: false, error: { code: 'settings_save_failed', message: 'Cannot persist' },
  } as unknown as ReturnType<typeof request>));
  expectCode(() => NodeObs.OBS_settings_saveSettings('General', []), 'settings_save_failed');
  expect(close).not.toHaveBeenCalled();
});

test('video devices preserve order and OSN FriendlyName:DevicePath identities', () => {
  const { NodeObs, respond, request } = setup();
  const devices = [{ description: 'カメラ', id: 'カメラ:device-path' }];
  respond.mockReturnValueOnce(devices).mockReturnValueOnce([]);
  expect(NodeObs.OBS_settings_getVideoDevices()).toEqual(devices);
  expect(NodeObs.OBS_settings_getVideoDevices()).toEqual([]);
  expect(request.mock.calls[0][0]).toMatchObject({ operation: 'settings.videoDevices', args: [] });
});

test.each([null, [], {}, { data: [], type: 2 }, { data: [], type: 0.5 },
  { data: [{ nameSubCategory: 'Untitled', parameters: [{ ...parameter(), values: [{ a: 1, b: 2 }] }] }], type: 0 },
])('malformed settings replies close the session: %j', value => {
  const { NodeObs, respond, close } = setup();
  respond.mockReturnValue(value as unknown as BridgeValue);
  expectCode(() => NodeObs.OBS_settings_getSettings('Audio'), 'invalid_reply');
  expect(close).toHaveBeenCalledTimes(1);
});

test('malformed device and save replies fail closed', () => {
  const device = setup();
  device.respond.mockReturnValue([{ description: 'camera', id: 1 }]);
  expectCode(() => device.NodeObs.OBS_settings_getVideoDevices(), 'invalid_reply');
  const save = setup();
  save.respond.mockReturnValue(true);
  expectCode(() => save.NodeObs.OBS_settings_saveSettings('General', []), 'invalid_reply');
});

test.each(['source_cache_proc_failed', 'source_cache_metadata_failed', 'source_cache_memory_failed'])('cache application failure %s is propagated, not reported as save success', code => {
  const { NodeObs, request, close } = setup();
  request.mockImplementation(message => ({
    ...message, ok: false, error: { code, message: 'Media caching cannot be applied' },
  } as unknown as ReturnType<typeof request>));
  expectCode(() => NodeObs.OBS_settings_saveSettings('Advanced', [{
    nameSubCategory: 'Media Files', parameters: [parameter({
      name: 'fileCaching', type: 'OBS_PROPERTY_BOOL', subType: '', currentValue: true,
    })],
  }]), code);
  expect(close).not.toHaveBeenCalled();
});

test('closed sessions cannot retrieve or save remote settings', () => {
  const { NodeObs, session, request } = setup();
  session.close();
  expectCode(() => NodeObs.OBS_settings_getSettings('Audio'), 'session_closed');
  expectCode(() => NodeObs.OBS_settings_getVideoDevices(), 'session_closed');
  expectCode(() => NodeObs.OBS_settings_saveSettings('General', []), 'session_closed');
  expect(request).not.toHaveBeenCalled();
});
