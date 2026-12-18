import { Subject } from 'rxjs';
import { createSetupFunction } from 'util/test-setup';

jest.mock('services/core/stateful-service');
jest.mock('services/core/injector');
jest.mock('services/i18n', () => ({ $t: (key: string) => key }));
jest.mock('@electron/remote', () => ({
  app: { isPackaged: false, getAppPath: () => 'C:\\N Air', getPath: () => 'C:\\N Air\\N Air.exe' },
}));

const setup = createSetupFunction();

beforeEach(() => jest.resetModules());

function prepare() {
  const sourceAdded = new Subject<any>();
  const sourceUpdated = new Subject<any>();
  const sourceRemoved = new Subject<any>();
  const setNVoiceCharacterType = jest.fn();
  const createSource = jest.fn().mockReturnValue({ sourceId: 'created' });
  setup({
    injectee: {
      SourcesService: {
        sourceAdded, sourceUpdated, sourceRemoved, createSource,
        suggestName: (name: string) => name,
        getSource: () => ({ getPropertiesManagerSettings: () => ({ nVoiceCharacterType: 'near' }) }),
        propertiesManagers: { character: { manager: { setNVoiceCharacterType } } },
      },
      VideoService: { baseWidth: 1920, baseHeight: 1080 },
    },
  });
  const { NVoiceCharacterService } = require('./nvoice-character');
  const instance = NVoiceCharacterService.instance();
  instance.state = { characterSources: {}, port: 0 };
  return { instance, sourceAdded, sourceUpdated, sourceRemoved, createSource, setNVoiceCharacterType };
}

test('manager replacement removes N Voice tracking before subsequent port changes', () => {
  const { instance, sourceAdded, sourceUpdated, setNVoiceCharacterType } = prepare();
  sourceAdded.next({ sourceId: 'character', propertiesManagerType: 'nvoice-character' });
  expect(instance.state.characterSources.character).toEqual({ sourceId: 'character', type: 'near' });
  sourceUpdated.next({ sourceId: 'character', propertiesManagerType: 'default' });
  expect(instance.state.characterSources).toEqual({});
  expect(() => instance.updateSocketIoPort(123)).not.toThrow();
  expect(setNVoiceCharacterType).not.toHaveBeenCalled();
});

test('restored N Voice sources refresh URL on port changes and disappear on removal', () => {
  const { instance, sourceUpdated, sourceRemoved, setNVoiceCharacterType } = prepare();
  sourceUpdated.next({ sourceId: 'character', propertiesManagerType: 'nvoice-character' });
  instance.updateSocketIoPort(123);
  expect(setNVoiceCharacterType).toHaveBeenCalledWith('near');
  sourceRemoved.next({ sourceId: 'character', propertiesManagerType: 'nvoice-character' });
  expect(instance.state.characterSources).toEqual({});
});

test.each([
  ['standing1', 250],
  ['standing2', 174],
])('creates %s as a browser source with matching persisted style and initial placement', (style, width) => {
  const { instance, createSource } = prepare();
  const result = instance.createNVoiceCharacterSource('near', '琴詠ニア', style);
  expect(createSource).toHaveBeenCalledWith('琴詠ニア', 'browser_source', {
    url: instance.getUrl('near', 0, style), width, height: 450,
  }, {
    propertiesManager: 'nvoice-character',
    propertiesManagerSettings: { nVoiceCharacterType: 'near', nVoiceAvatarStyle: style },
  });
  expect(result.options.initialTransform.position).toEqual({ x: 1920 - width, y: 630 });
});
