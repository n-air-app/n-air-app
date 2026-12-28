import { Observable, Subject } from 'rxjs';
import { StatefulService } from 'services/core/stateful-service';
import { createSetupFunction } from 'util/test-setup';

import type { TranscriptionMessage } from './SpeechClient';
import { DEFAULT_SPEECH_MODEL } from './SpeechModels';

jest.mock('@electron/remote', () => ({ app: { getPath: () => 'C:/profile', getAppPath: () => 'C:/app' } }));
jest.mock('services/i18n', () => ({ $t: (key: string) => key }));
jest.mock('services/utils', () => ({ __esModule: true, default: { isMainWindow: () => true } }));

const setup = createSetupFunction();

beforeEach(() => {
  jest.resetModules();
  jest.doMock('services/core/stateful-service');
  jest.doMock('services/core/injector');
  jest.doMock('services/core/persistent-stateful-service', () => ({
    PersistentStatefulService: require('services/core/stateful-service').StatefulService,
  }));
});

function mic(sourceId: string, deviceId: string, type = 'wasapi_input_capture') {
  return { sourceId, name: sourceId, type, audio: true, muted: false, getSettings: () => ({ device_id: deviceId }), getObsInput: () => ({ sourceId }) };
}

async function prepare({ audioDeviceId = null as string | null, audioSourceId = undefined as string | null | undefined,
  version = '0.19.0' as string | null, loading = false,
  sources = [mic('source-1', 'mic'), mic('source-2', 'mic2'), mic('speaker', 'mic', 'wasapi_output_capture')],
} = {}) {
  const messages = new Subject<TranscriptionMessage>();
  const stop = jest.fn();
  const start = jest.fn(() => new Observable<TranscriptionMessage>((subscriber) => {
    const subscription = messages.subscribe(subscriber);
    return () => {
      subscription.unsubscribe();
      stop();
    };
  }));
  const open = jest.fn();
  jest.doMock('obs/source-facade', () => ({ openInputAudioCapture: open }));
  const client = jest.fn((..._args: [string, string, string, (() => unknown)?, ('auto' | 'cpu')?]) => ({ startTranscription: start }));
  jest.doMock('./SpeechClient', () => ({ SpeechClient: client }));
  jest.doMock('./SpeechModels', () => ({
    DEFAULT_SPEECH_MODEL,
    SpeechModels: class {
      models = [{ name: DEFAULT_SPEECH_MODEL, blocked: false, status: { state: 'downloaded' } }];
      version: string | null = null;
      load = async () => { this.version = version; };
      status = () => this.models[0].status;
    },
  }));
  const state = { loading };
  const appService = new class { state = state; }();
  const changed = new Subject<ReturnType<typeof mic>>();
  const removed = new Subject<ReturnType<typeof mic>>();
  const loadingChanged = new Subject<void>();
  setup({
    state: { TranscriptionService: { audioDeviceId, ...(audioSourceId === undefined ? {} : { audioSourceId }), textFileEnabled: false, textFileLineTimeToLive: 0 } },
    injectee: {
      AppService: appService,
      SourcesService: {
        getSource: (id: string) => sources.find(({ sourceId }) => sourceId === id),
        getSources: () => sources,
        sourceAdded: new Subject(),
        sourceUpdated: changed,
        sourceRemoved: removed,
      },
    },
  });
  const { TranscriptionService: Service, DEFAULT_TRANSCRIPTION_AUDIO_SOURCE } = require('./transcription') as typeof import('./transcription');
  Object.assign(Service, { initialState: Service.defaultState });
  const Stateful = require('services/core/stateful-service').StatefulService as typeof StatefulService;
  jest.spyOn(Stateful.prototype, 'store', 'get').mockImplementation(function (this: StatefulService<object>) {
    return {
      state: (Stateful as any).store,
      watch: (_getter: unknown, callback: () => void) => {
        const subscription = loadingChanged.subscribe(callback);
        return () => subscription.unsubscribe();
      },
    } as typeof this.store;
  });
  const service = Service.instance();
  await Promise.resolve();
  return { service, messages, start, stop, client, sources, changed, removed, state, loadingChanged, open, defaultSource: DEFAULT_TRANSCRIPTION_AUDIO_SOURCE };
}

test.each(['0.19.0', null])('exposes the reported speech.cpp version (%s)', async (version) => {
  const { service } = await prepare({ version });
  expect(service.getSpeechVersion()).toBe(version);
});

test('shows partial subtitles and emits only finalized text as a comment candidate', async () => {
  const { service, messages, start, stop } = await prepare({ audioSourceId: 'source-1' });
  const finalized = jest.fn();
  const lines = jest.fn();
  service.text$.subscribe(finalized);
  service.lines$.subscribe(lines);
  service.setEnabled(true);
  expect(start).toHaveBeenCalledTimes(1);
  messages.next({ partial: 'こんにちは' });
  expect(lines).toHaveBeenLastCalledWith({ texts: [], partial: 'こんにちは...' });
  expect(finalized).not.toHaveBeenCalled();
  messages.next({ text: 'こんにちは。' });
  expect(finalized).toHaveBeenCalledWith({ text: 'こんにちは。', timestamp: expect.any(Number) });
  expect(lines).toHaveBeenLastCalledWith({ texts: ['こんにちは。'], partial: '' });
  service.setEnabled(false);
  expect(stop).toHaveBeenCalledTimes(1);
});

test('switches OBS source, stops old capture, and does not fall back on failure', async () => {
  const { service, messages, start, stop, client, open, defaultSource } = await prepare({ audioSourceId: 'source-1' });
  service.setEnabled(true);
  const openOld = client.mock.lastCall![3]!;
  openOld();
  expect(open).toHaveBeenLastCalledWith({ sourceId: 'source-1' });
  service.setAudioSourceId('source-2');
  expect(stop).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledTimes(2);
  expect(openOld).toThrow();
  client.mock.lastCall![3]!();
  expect(open).toHaveBeenLastCalledWith({ sourceId: 'source-2' });
  messages.next({ microphoneError: true });
  expect(service.activeStatus()).toBe('microphoneCaptureError');
  expect(stop).toHaveBeenCalledTimes(2);
  expect(start).toHaveBeenCalledTimes(2);
  service.setAudioSourceId(defaultSource);
  expect(service.activeStatus()).toBe('active');
  expect(start).toHaveBeenCalledTimes(3);
  expect(client.mock.lastCall![3]).toBeUndefined();
});

test.each([null, 'default'])('uses the speech.cpp default without OBS sources for legacy ID %s', async (audioDeviceId) => {
  const { service, start, client, defaultSource } = await prepare({ audioDeviceId, sources: [] });
  service.setEnabled(true);
  expect(service.state.audioSourceId).toBe(defaultSource);
  expect(service.state.audioDeviceId).toBeNull();
  expect(service.activeStatus()).toBe('active');
  expect(start).toHaveBeenCalledTimes(1);
  expect(client.mock.lastCall![3]).toBeUndefined();
});

test('restarts transcription when switching between the default microphone and OBS PCM', async () => {
  const { service, start, stop, client, defaultSource } = await prepare();
  service.setEnabled(true);
  expect(client.mock.lastCall![3]).toBeUndefined();
  service.setAudioSourceId('source-1');
  expect(stop).toHaveBeenCalledTimes(1);
  expect(client.mock.lastCall![3]).toEqual(expect.any(Function));
  service.setAudioSourceId(defaultSource);
  expect(stop).toHaveBeenCalledTimes(2);
  expect(start).toHaveBeenCalledTimes(3);
  expect(client.mock.lastCall![3]).toBeUndefined();
});

test.each([undefined, 'source-1'])('restarts on GPU preference changes for microphone %s', async (audioSourceId) => {
  const { service, start, stop, client, messages } = await prepare({ audioSourceId });
  expect(service.state.preferGpu).toBe(false);
  service.setEnabled(true);
  expect(client.mock.lastCall![4]).toBe('cpu');
  service.setPreferGpu(true);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(client.mock.lastCall![4]).toBe('auto');
  service.setPreferGpu(true);
  expect(start).toHaveBeenCalledTimes(2);
  messages.next({ processExited: 'code:1' });
  expect(service.activeStatus()).toBe('engineError');
  service.setPreferGpu(false);
  expect(service.activeStatus()).toBe('active');
  expect(start).toHaveBeenCalledTimes(3);
  expect(client.mock.lastCall![4]).toBe('cpu');
});

test('requires explicit selection for an unavailable legacy device', async () => {
  const { service, start } = await prepare({ audioDeviceId: 'missing' });
  service.setEnabled(true);
  expect(service.state.audioSourceId).toBeNull();
  expect(service.state.audioDeviceId).toBeNull();
  expect(service.activeStatus()).toBe('noAudioDevice');
  expect(start).not.toHaveBeenCalled();
});

test('migrates a unique explicit endpoint after the collection finishes loading', async () => {
  const { service, sources, state, loadingChanged, changed, start, defaultSource } = await prepare({ audioDeviceId: 'mic', loading: true });
  service.setEnabled(true);
  changed.next(sources[0]);
  expect(service.state.audioSourceId).toBe(defaultSource);
  expect(service.state.audioDeviceId).toBe('mic');
  expect(start).not.toHaveBeenCalled();
  state.loading = false;
  loadingChanged.next();
  expect(service.state.audioSourceId).toBe('source-1');
  expect(service.state.audioDeviceId).toBeNull();
  expect(start).toHaveBeenCalledTimes(1);
});

test('never resolves an ambiguous legacy match after a source is deleted', async () => {
  const sources = [mic('source-1', 'mic'), mic('duplicate', 'mic')];
  const { service, removed, start } = await prepare({ audioDeviceId: 'mic', sources });
  service.setEnabled(true);
  removed.next(sources.pop()!);
  expect(service.state.audioSourceId).toBeNull();
  expect(service.activeStatus()).toBe('noAudioDevice');
  expect(start).not.toHaveBeenCalled();
});

test('observes rename, mute, collection unload and deletion without switching to another source', async () => {
  const { service, sources, changed, removed, state, loadingChanged, start, stop } = await prepare({ audioSourceId: 'source-1' });
  const source = sources[0];
  service.setEnabled(true);
  source.name = 'Renamed';
  changed.next(source);
  expect(service.getAudioSourceList()).toEqual([{ id: 'source-1', name: 'Renamed' }, { id: 'source-2', name: 'source-2' }]);
  expect(start).toHaveBeenCalledTimes(1);
  source.muted = true;
  changed.next(source);
  expect(service.activeStatus()).toBe('muted');
  expect(stop).toHaveBeenCalledTimes(1);
  source.muted = false;
  changed.next(source);
  expect(service.activeStatus()).toBe('active');
  state.loading = true;
  loadingChanged.next();
  expect(stop).toHaveBeenCalledTimes(2);
  removed.next(sources.shift()!);
  state.loading = false;
  loadingChanged.next();
  expect(service.state.audioSourceId).toBe('source-1');
  expect(service.activeStatus()).toBe('noAudioDevice');
  expect(start).toHaveBeenCalledTimes(2);
});

test('deleting the selected microphone stops an active capture without selecting another microphone', async () => {
  const { service, sources, removed, start, stop } = await prepare({ audioSourceId: 'source-1' });
  service.setEnabled(true);
  removed.next(sources.shift()!);
  expect(service.state.audioSourceId).toBe('source-1');
  expect(service.activeStatus()).toBe('noAudioDevice');
  expect(start).toHaveBeenCalledTimes(1);
  expect(stop).toHaveBeenCalledTimes(1);
});
