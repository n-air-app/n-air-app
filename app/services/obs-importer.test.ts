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
      getTypes: () => [{ type: 'mask_filter' }],
      add: () => undefined,
      setPropertiesFormData,
    },
  };
  expect(() => importer.importFilters.call(context, [
    { id: 'mask_filter', name: 'Mask', enabled: true, settings: {} },
  ], { name: 'Source' })).toThrow('Imported filter not found: Mask (mask_filter)');
  expect(setPropertiesFormData).not.toHaveBeenCalled();
});

export {};
