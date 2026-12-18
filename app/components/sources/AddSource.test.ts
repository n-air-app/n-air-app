jest.mock('components/shared/Display.vue', () => ({}));
jest.mock('components/shared/ModalLayout.vue', () => ({}));
jest.mock('components/shared/Selector.vue', () => ({}));
jest.mock('services/i18n', () => ({ $t: (key: string) => key }));
jest.mock('services/windows', () => ({ WindowsService: { instance: jest.fn() } }));
jest.mock('services/scenes', () => ({ ScenesService: { instance: jest.fn() } }));
jest.mock('services/sources', () => ({ SourcesService: { instance: jest.fn() } }));
jest.mock('services/nvoice-character', () => ({ NVoiceCharacterService: { instance: jest.fn() } }));
jest.mock('services/transcription/transcription-source', () => ({ TranscriptionSourceService: { instance: jest.fn() } }));

import { NVoiceCharacterService } from 'services/nvoice-character';
import { ScenesService } from 'services/scenes';
import { SourcesService } from 'services/sources';
import { WindowsService } from 'services/windows';

const component = require('./AddSource.vue.ts').default;

beforeEach(() => jest.clearAllMocks());

test.each([
  ['near', 'browser_source', 'nvoice-character'],
  ['text_transcription', 'text_gdiplus', 'text_transcription'],
  ['ffmpeg_source_replay', 'ffmpeg_source', 'replay'],
])('lists existing %s sources using the real OBS type', (sourceType, type, propertiesManager) => {
  const settings = { nVoiceCharacterType: 'near', nVoiceAvatarStyle: 'standing2' };
  const source = { sourceId: 'existing', name: 'existing', isSameType: jest.fn().mockReturnValue(true) };
  (WindowsService.instance as jest.Mock).mockReturnValue({
    getChildWindowQueryParams: () => ({ sourceType, sourceAddOptions: {
      propertiesManager: sourceType === 'near' ? propertiesManager : 'default',
      propertiesManagerSettings: settings,
    } }),
  });
  (SourcesService.instance as jest.Mock).mockReturnValue({ getSources: () => [source] });
  (ScenesService.instance as jest.Mock).mockReturnValue({ activeSceneId: 'scene' });
  const data = component.data();
  expect(source.isSameType).toHaveBeenCalledWith(propertiesManager === 'nvoice-character'
    ? { type, propertiesManager, ...settings }
    : { type, propertiesManager });
  expect(data.selectedSourceId).toBe('existing');
});

test('N Voice creation forwards selected style instead of silently reverting to standing1', () => {
  const createNVoiceCharacterSource = jest.fn().mockReturnValue({
    source: { sourceId: 'created', hasProps: () => false }, options: {},
  });
  (NVoiceCharacterService.instance as jest.Mock).mockReturnValue({ createNVoiceCharacterSource });
  (ScenesService.instance as jest.Mock).mockReturnValue({ activeScene: { addSource: jest.fn() } });
  const close = jest.fn();
  component.methods.addNew.call({
    name: '琴詠ニア', sourceType: 'near', close,
    sourceAddOptions: { propertiesManager: 'nvoice-character', propertiesManagerSettings: { nVoiceCharacterType: 'near', nVoiceAvatarStyle: 'standing2' } },
  });
  expect(createNVoiceCharacterSource).toHaveBeenCalledWith('near', '琴詠ニア', 'standing2');
  expect(close).toHaveBeenCalled();
});
