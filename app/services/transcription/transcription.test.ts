import { Observable, Subject } from 'rxjs';
import { createSetupFunction } from 'util/test-setup';

import type { TranscriptionMessage } from './SpeechClient';
import { DEFAULT_SPEECH_MODEL } from './SpeechModels';
import type { TranscriptionService } from './transcription';

jest.mock('@electron/remote', () => ({ app: { getPath: () => 'C:/profile', getAppPath: () => 'C:/app' } }));
jest.mock('services/i18n', () => ({ $t: (key: string) => key }));

const setup = createSetupFunction();

beforeEach(() => {
  jest.resetModules();
  jest.doMock('services/core/stateful-service');
  jest.doMock('services/core/injector');
  jest.doMock('services/core/persistent-stateful-service', () => ({
    PersistentStatefulService: require('services/core/stateful-service').StatefulService,
  }));
});

async function prepare(audioDeviceId: string | null = null, version: string | null = '0.19.0') {
  const messages = new Subject<TranscriptionMessage>();
  const stop = jest.fn();
  const start = jest.fn(() => new Observable<TranscriptionMessage>((subscriber) => {
    const subscription = messages.subscribe(subscriber);
    return () => {
      subscription.unsubscribe();
      stop();
    };
  }));
  jest.doMock('./SpeechClient', () => ({ SpeechClient: jest.fn(() => ({ startTranscription: start })) }));
  jest.doMock('./SpeechModels', () => ({
    DEFAULT_SPEECH_MODEL,
    SpeechModels: class {
      models = [{ name: DEFAULT_SPEECH_MODEL, blocked: false, status: { state: 'downloaded' } }];
      version: string | null = null;
      load = async () => { this.version = version; };
      status = () => this.models[0].status;
    },
  }));
  setup({
    state: { TranscriptionService: { audioDeviceId, textFileEnabled: false, textFileLineTimeToLive: 0 } },
    injectee: {
      AudioService: {
        getSourceByDeviceId: () => undefined,
        getDevices: () => [{ id: 'mic', description: 'Microphone', type: 'input' }],
        audioSourceUpdated: new Subject(),
      },
    },
  });
  const Service = require('./transcription').TranscriptionService as typeof TranscriptionService;
  Object.assign(Service, { initialState: Service.defaultState });
  const service = Service.instance();
  await Promise.resolve();
  return { service, messages, start, stop };
}

test.each(['0.19.0', null])('exposes the reported speech.cpp version (%s)', async (version) => {
  const { service } = await prepare(null, version);
  expect(service.getSpeechVersion()).toBe(version);
});

test('shows partial subtitles and emits only finalized text as a comment candidate', async () => {
  const { service, messages, start, stop } = await prepare();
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

test('does not silently capture the default microphone when a specific device is saved', async () => {
  const { service, messages, start, stop } = await prepare('mic');
  service.setEnabled(true);
  expect(service.activeStatus()).toBe('explicitMicrophoneUnsupported');
  expect(start).not.toHaveBeenCalled();
  service.setAudioDeviceId(null);
  expect(service.activeStatus()).toBe('active');
  messages.next({ processExited: 'Launch error: missing DLL' });
  expect(service.activeStatus()).toBe('engineLaunchError');
  expect(stop).toHaveBeenCalledTimes(1);
});
