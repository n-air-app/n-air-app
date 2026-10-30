import { BridgeRequest, BridgeSession, BridgeValue } from 'obs/bridge-session';
import { createSourceFacade } from 'obs/source-facade';
import { Subject } from 'rxjs';
import { createSetupFunction } from 'util/test-setup';

jest.mock('../../../../obs-api', () => require('obs/compatibility-values'));
jest.mock('services/core/stateful-service');
jest.mock('services/core/injector');
jest.mock('services/i18n', () => ({ $t: (key: string) => key }));

const setup = createSetupFunction();

function bridgeSource(type: string, initial: Record<string, BridgeValue>, properties: BridgeValue[] = []) {
  let settings = { ...initial };
  const request = jest.fn((message: BridgeRequest) => {
    let value: BridgeValue = null;
    if (message.operation === 'source.create') value = { id: 'special-source', kind: 'input' };
    if (message.operation === 'source.get' && message.args[1] === 'id') value = type;
    if (message.operation === 'source.properties') value = properties;
    if (message.operation === 'source.get' && message.args[1] === 'settings') value = { ...settings };
    if (message.operation === 'source.update') settings = { ...settings, ...message.args[1] as object };
    return { ...message, ok: true, value };
  });
  const session = new BridgeSession('special-sources', {
    request,
    subscribe: () => () => {},
    close: jest.fn(),
  }, jest.fn());
  const source = createSourceFacade(session).InputFactory.create(type, 'special', initial)!;
  return { source, request, session };
}

test('replay updates synchronously and stops touching released inputs after manager destruction', () => {
  const replayBufferFileWrite = new Subject<string>();
  setup({ injectee: { StreamingService: { replayBufferFileWrite } } });
  const { ReplayManager } = require('./replay-manager');
  const { source, request, session } = bridgeSource('ffmpeg_source', { local_file: 'old.mp4' });
  const manager = new ReplayManager(source, {});
  expect(source.settings.local_file).toBe('');
  replayBufferFileWrite.next('new.mp4');
  expect(source.settings.local_file).toBe('new.mp4');
  manager.destroy();
  manager.destroy();
  source.release();
  const calls = request.mock.calls.length;
  replayBufferFileWrite.next('after-removal.mp4');
  expect(request).toHaveBeenCalledTimes(calls);
  expect(replayBufferFileWrite.observers).toHaveLength(0);
  session.close();
});

test('N Voice restores style, rebuilds local URL, and retains browser dimensions through synchronous facade', () => {
  setup({ injectee: {
    NVoiceCharacterService: {
      getUrl: (_type: string, _port: unknown, style: string) => `file:///nvoice/near/index.html?port=123&style=${style}`,
    },
  } });
  const { NVoiceCharacterManager } = require('./nvoice-character-manager');
  const { source, session } = bridgeSource('browser_source', {
    url: 'file:///old-install/near/index.html?port=1', width: 174, height: 450,
  });
  const manager = new NVoiceCharacterManager(source, { nVoiceCharacterType: 'near', nVoiceAvatarStyle: 'standing2' });
  expect(manager.settings).toEqual({ nVoiceCharacterType: 'near', nVoiceAvatarStyle: 'standing2' });
  expect(manager.getPropertiesFormData()[0]).toMatchObject({ name: 'nVoiceAvatarStyle', value: 'standing2' });
  manager.setPropertiesFormData([{ name: 'nVoiceAvatarStyle', type: 'OBS_PROPERTY_LIST', value: 'standing1' }]);
  expect(source.settings.url).toContain('style=standing1');
  manager.setPropertiesFormData([{ name: 'nVoiceAvatarStyle', type: 'OBS_PROPERTY_LIST', value: 'standing2' }]);
  expect(source.settings).toEqual({
    url: 'file:///nvoice/near/index.html?port=123&style=standing2', width: 174, height: 450,
  });
  source.save();
  const restored = new NVoiceCharacterManager(source, JSON.parse(JSON.stringify(manager.settings)));
  expect(restored.settings).toEqual(manager.settings);
  restored.applySettings({ nVoiceCharacterType: 'invalid', nVoiceAvatarStyle: 'invalid' });
  expect(restored.settings).toEqual({ nVoiceCharacterType: 'near', nVoiceAvatarStyle: 'standing1' });
  session.close();
});

test('transcription manager restore preserves file-backed text settings through synchronous facade', () => {
  const { TextTranscriptionManager } = require('./text-transcription-manager');
  const initial = {
    read_from_file: true, file: 'C:\\profile\\transcription.txt', chatlog: true, chatlog_lines: 4,
    font: { face: 'Arial', size: 64, flags: 0 }, extents_cx: 1600, extents_cy: 384,
  };
  const properties = ['file', 'text'].map(name => ({
    name, description: name, longDescription: '', enabled: true, visible: true,
    type: 4, value: name === 'file' ? initial.file : '', details: { type: 0, infoType: 0 },
  }));
  const { source, session } = bridgeSource('text_gdiplus', initial, properties);
  const manager = new TextTranscriptionManager(source, {});
  source.save();
  expect(source.settings).toEqual(initial);
  expect(manager.blacklist).toEqual(['read_from_file', 'file', 'chatlog', 'chatlog_lines']);
  expect(manager.customUIComponent).toBe('TextTranscriptionProperties');
  expect(manager.getPropertiesFormData().map((property: { name: string }) => property.name)).toEqual(['text']);
  manager.setPropertiesFormData([{ name: 'text', type: 'OBS_PROPERTY_TEXT', value: 'offline transcript' }]);
  expect(source.settings).toEqual({ ...initial, text: 'offline transcript' });
  session.close();
});
