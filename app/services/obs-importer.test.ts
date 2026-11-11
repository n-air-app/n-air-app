jest.mock('services/audio', () => ({}));
jest.mock('services/core/injector', () => ({ Inject: () => () => {} }));
jest.mock('services/scene-collections', () => ({}));
jest.mock('services/scenes', () => ({}));
jest.mock('services/settings', () => ({}));
jest.mock('services/source-filters', () => ({}));
jest.mock('services/sources', () => ({}));
jest.mock('services/transitions', () => ({}));
jest.mock('../../obs-api', () => ({}));

test('インポートしたフィルターの参照が無い場合に明示的に失敗する', () => {
  const importer = require('./obs-importer').ObsImporterService.prototype;
  const setPropertiesFormData = jest.fn();
  const context = {
    sourcesService: { getSourcesByName: () => [{ sourceId: 'source' }] },
    filtersService: {
      getRestorableTypes: () => ['mask_filter'],
      add: () => undefined,
      setPropertiesFormData,
    },
  };
  expect(() => importer.importFilters.call(context, [
    { id: 'mask_filter', name: 'Mask', enabled: true, settings: {} },
  ], { name: 'Source' })).toThrow('Imported filter not found: Mask (mask_filter)');
  expect(setPropertiesFormData).not.toHaveBeenCalled();
});

test.each([undefined, '', 'color_filter_v2'])('復元可能なフィルターの版付きIDを優先する (%s)', (versioned_id) => {
  const importer = require('./obs-importer').ObsImporterService.prototype;
  const filter = { enabled: true };
  const properties = [{ name: 'opacity', value: 100 }];
  const add = jest.fn(() => filter);
  const getTypes = jest.fn(() => []);
  const setPropertiesFormData = jest.fn();
  importer.importFilters.call({
    sourcesService: { getSourcesByName: () => [{ sourceId: 'source' }] },
    filtersService: {
      getTypes,
      getRestorableTypes: () => ['color_filter', 'color_filter_v2'],
      add,
      getPropertiesFormData: () => properties,
      setPropertiesFormData,
    },
  }, [
    { id: 'color_filter', versioned_id, name: 'Color', enabled: false, settings: { opacity: 50 } },
  ], { name: 'Source' });
  expect(add).toHaveBeenCalledWith('source', versioned_id || 'color_filter', 'Color');
  expect(getTypes).not.toHaveBeenCalled();
  expect(filter.enabled).toBe(false);
  expect(properties[0]!.value).toBe(50);
  expect(setPropertiesFormData).toHaveBeenCalledWith('source', 'Color', properties);
});

test.each([undefined, '', 'text_gdiplus_v3'])('ソースの版付きIDを優先する (%s)', (versioned_id) => {
  const importer = require('./obs-importer').ObsImporterService.prototype;
  const createSource = jest.fn(() => ({ audio: false }));
  const settings = {};
  importer.importSources.call({
    sourcesService: {
      getAvailableSourcesTypes: () => ['text_gdiplus', 'text_gdiplus_v3'],
      createSource,
    },
    importFilters: jest.fn(),
  }, { sources: [{ id: 'text_gdiplus', versioned_id, name: 'Text', settings }] });
  expect(createSource).toHaveBeenCalledWith(
    'Text', versioned_id || 'text_gdiplus', settings,
    { propertiesManager: 'default', channel: undefined },
  );
});

export {};
