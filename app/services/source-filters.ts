import {
  getPropertiesFormData,
  IObsListInput,
  IObsListOption,
  setPropertiesFormData,
  TObsFormData,
  TObsValue,
} from 'components/obs/inputs/ObsInput';
import * as obs from 'obs/api';
import type { IFilter } from 'obs/compatibility-contract';
import { EOrderMovement } from 'obs/compatibility-values';
import { Subject } from 'rxjs';
import { $t } from 'services/i18n';
import { assertObsObjectDefined } from 'util/sentry-obs-breadcrumb';
import { SentryReport } from 'util/sentry-report';

import namingHelpers from '../util/NamingHelpers';

import { InitAfter } from './core';
import { Inject } from './core/injector';
import { Service } from './core/service';
import { SourcesService } from './sources';
import { WindowsService } from './windows';

export type TSourceFilterType =
  | 'mask_filter'
  | 'mask_filter_v2'
  | 'crop_filter'
  | 'gain_filter'
  | 'color_filter'
  | 'color_filter_v2'
  | 'scale_filter'
  | 'scroll_filter'
  | 'gpu_delay'
  | 'color_key_filter'
  | 'color_key_filter_v2'
  | 'clut_filter'
  | 'sharpness_filter'
  | 'sharpness_filter_v2'
  | 'chroma_key_filter'
  | 'chroma_key_filter_v2'
  | 'async_delay_filter'
  | 'noise_suppress_filter'
  | 'noise_suppress_filter_v2'
  | 'noise_gate_filter'
  | 'compressor_filter'
  | 'limiter_filter'
  | 'expander_filter'
  | 'invert_polarity_filter'
  | 'vst_filter';

interface ISourceFilterType {
  type: TSourceFilterType;
  description: string;
  video: boolean;
  audio: boolean;
  async: boolean;
}

export interface ISourceFilter {
  name: string;
  type: TSourceFilterType;
  visible: boolean;
  settings: Dictionary<TObsValue>;
}
@InitAfter('SourcesService')
export class SourceFiltersService extends Service {
  @Inject()
  sourcesService: SourcesService;

  @Inject()
  windowsService: WindowsService;

  /** フィルタの追加・削除・設定変更・並べ替えがあったソースの ID */
  filtersChanged = new Subject<string>();

  getTypesList(): IObsListOption<TSourceFilterType>[] {
    const obsAvailableTypes = obs.FilterFactory.types();
    const whitelistedTypes: IObsListOption<TSourceFilterType>[] = [
      { description: $t('filters.mask'), value: 'mask_filter_v2' },
      { description: $t('filters.crop'), value: 'crop_filter' },
      { description: $t('filters.gain'), value: 'gain_filter' },
      { description: $t('filters.color'), value: 'color_filter_v2' },
      { description: $t('filters.scale'), value: 'scale_filter' },
      { description: $t('filters.scroll'), value: 'scroll_filter' },
      { description: $t('filters.renderDelay'), value: 'gpu_delay' },
      { description: $t('filters.colorKey'), value: 'color_key_filter_v2' },
      { description: $t('filters.applyLut'), value: 'clut_filter' },
      { description: $t('filters.sharpen'), value: 'sharpness_filter_v2' },
      { description: $t('filters.chromaKey'), value: 'chroma_key_filter_v2' },
      { description: $t('filters.asyncDelay'), value: 'async_delay_filter' },
      { description: $t('filters.noiseSuppression'), value: 'noise_suppress_filter_v2' },
      { description: $t('filters.noiseGate'), value: 'noise_gate_filter' },
      { description: $t('filters.compressor'), value: 'compressor_filter' },
      { description: $t('filters.limiter'), value: 'limiter_filter' },
      { description: $t('filters.expander'), value: 'expander_filter' },
      { description: $t('filters.invertPolarity'), value: 'invert_polarity_filter' },
      { description: $t('filters.vst'), value: 'vst_filter' },
    ];

    return whitelistedTypes.filter((type) => obsAvailableTypes.includes(type.value));
  }

  getTypes(): ISourceFilterType[] {
    // Registered filters outside the supported UI list are not errors.
    // Keep legacy IDs available for saved collections, not for new additions.
    return this.getTypesList().map(({ value, description }) => {
      const flags = obs.Global.getOutputFlagsFromId(value);
      return {
        audio: !!(obs.ESourceOutputFlags.Audio & flags),
        video: !!(obs.ESourceOutputFlags.Video & flags),
        async: !!(obs.ESourceOutputFlags.Async & flags),
        type: value,
        description,
      };
    });
  }

  getRestorableTypes(): TSourceFilterType[] {
    const current = this.getTypesList().map(({ value }) => value);
    const legacy: TSourceFilterType[] = [
      'mask_filter', 'color_filter', 'color_key_filter', 'sharpness_filter',
      'chroma_key_filter', 'noise_suppress_filter',
    ];
    const registered = obs.FilterFactory.types();
    return [...current, ...legacy].filter((id) => registered.includes(id));
  }

  getTypesForSource(sourceId: string): ISourceFilterType[] {
    const source = this.sourcesService.getSource(sourceId)!;
    return this.getTypes().filter((filterType) => {
      /* Audio filters can be applied to audio sources. */
      if (source.audio && filterType.audio) {
        return true;
      }

      /* We have either a video filter or source */
      /* Can't apply asynchronous video filters to non-asynchronous video souces. */
      if (!source.async && filterType.async) {
        return false;
      }

      /* Video filters can be applied to video sources. */
      if (source.video && filterType.video) {
        return true;
      }

      return false;
    });
  }

  add(
    sourceId: string,
    filterType: TSourceFilterType,
    filterName: string,
    settings?: Dictionary<TObsValue>,
    enabled?: boolean,
  ) {
    const source = this.sourcesService.getSource(sourceId)!;
    const obsFilter = obs.FilterFactory.create(filterType, filterName, settings || {});
    if (!obsFilter) throw new Error(`Failed to create OBS filter: ${filterName} (${filterType})`);

    let filterReference: IFilter | undefined;
    try {
      if (enabled !== undefined) obsFilter.enabled = enabled;
      const obsSource = source.getObsInput();
      obsSource.addFilter(obsFilter);
      filterReference = obsSource.findFilter(filterName);
      if (!filterReference) throw new Error(`Failed to attach OBS filter: ${filterName} (${filterType})`);
    } finally {
      obsFilter.release();
    }
    this.filtersChanged.next(sourceId);
    return filterReference;
  }

  copyFilters(fromSourceId: string, toSourceId: string) {
    this.pasteFilters(toSourceId, this.getFilterSnapshots(fromSourceId));
  }

  pasteFilters(sourceId: string, filters: ISourceFilter[], sourceIdMap: Dictionary<string> = {}) {
    filters.forEach((filter) => {
      const settings = { ...filter.settings };
      const sidechain = settings.sidechain_source;
      if (typeof sidechain === 'string' && sourceIdMap[sidechain]) {
        settings.sidechain_source = sourceIdMap[sidechain];
      }
      this.add(sourceId, filter.type, this.suggestName(sourceId, filter.name), settings, filter.visible);
    });
  }

  suggestName(sourceId: string, filterName: string): string {
    return namingHelpers.suggestName(filterName, (name: string) =>
      this.findObsFilter(sourceId, name),
    );
  }

  remove(sourceId: string, filterName: string) {
    const obsFilter = this.getObsFilter(sourceId, filterName);
    const source = this.sourcesService.getSource(sourceId)!;
    source.getObsInput().removeFilter(obsFilter);
    this.filtersChanged.next(sourceId);
  }

  setPropertiesFormData(sourceId: string, filterName: string, properties: TObsFormData) {
    if (!filterName) return;
    setPropertiesFormData(this.getObsFilter(sourceId, filterName), properties);
    this.filtersChanged.next(sourceId);
  }

  updateSettings(sourceId: string, filterName: string, settings: Dictionary<TObsValue>) {
    this.getObsFilter(sourceId, filterName).update(settings);
    this.filtersChanged.next(sourceId);
  }

  getFilters(sourceId: string): ISourceFilter[] {
    return (
      this.sourcesService
        .getSource(sourceId)
        ?.getObsInput()
        .filters.map((obsFilter) => ({
          visible: obsFilter.enabled,
          name: obsFilter.name,
          type: obsFilter.id as TSourceFilterType,
          settings: obsFilter.settings,
        })) || []
    );
  }

  getFilterSnapshots(sourceId: string): ISourceFilter[] {
    return this.sourcesService.getSource(sourceId)?.getObsInput().filters.map((filter) => {
      filter.save();
      return { visible: filter.enabled, name: filter.name, type: filter.id as TSourceFilterType, settings: filter.settings };
    }) || [];
  }

  setVisibility(sourceId: string, filterName: string, visible: boolean) {
    this.getObsFilter(sourceId, filterName).enabled = visible;
    this.filtersChanged.next(sourceId);
  }

  getAddNewFormData(sourceId: string) {
    const availableTypesList = this.getTypesForSource(sourceId).map((filterType) => {
      return { description: filterType.description, value: filterType.type };
    });

    return {
      type: {
        description: $t('filters.filterType'),
        name: 'type',
        value: availableTypesList[0]?.value,
        enabled: availableTypesList.length > 0,
        options: availableTypesList,
      },
      name: {
        description: $t('filters.filterName'),
        name: 'name',
        value: 'New filter',
      },
    };
  }

  getPropertiesFormData(sourceId: string, filterName: string): TObsFormData {
    if (!filterName) return [];
    const filter = this.findObsFilter(sourceId, filterName);
    if (!filter) {
      SentryReport.error('SourceFiltersService', 'getPropertiesFormData', new Error('Filter not found'), {
        extra: { sourceId, filterName },
      });
      return [];
    }
    const formData = getPropertiesFormData(filter);

    // サイドチェーンのトリガーにする音声ソースがIDしかもらえないので、名前に変換する
    formData?.forEach((input: any) => {
      if (input.name === 'sidechain_source') {
        (input as IObsListInput<string>).options.forEach((option) => {
          if (option.value === 'none') return;

          const source = this.sourcesService.getSourceById(option.value);
          if (source) option.description = source.name;
        });
      }
    });

    return formData;
  }

  setOrder(sourceId: string, filterName: string, delta: number) {
    if (!Number.isSafeInteger(delta)) throw new Error('Filter order delta must be a finite integer');
    const source = this.sourcesService.getSource(sourceId);
    if (!source) throw new Error('Filter source not found');
    const obsInput = source.getObsInput();
    const filters = obsInput.filters;
    const currentIndex = filters.findIndex((filter) => filter.name === filterName);
    if (currentIndex < 0) throw new Error('Filter not found');
    const targetIndex = currentIndex + delta;
    if (targetIndex < 0 || targetIndex >= filters.length) throw new Error('Filter order is out of range');
    if (delta === 0) return;
    const [filter] = filters.splice(currentIndex, 1);
    filters.splice(targetIndex, 0, filter);
    // Up/Down skip filters with a different Async flag. Top is unrestricted,
    // so rebuilding the order preserves the exact insertion position in the UI.
    for (const orderedFilter of filters.reverse()) {
      obsInput.setFilterOrder(orderedFilter, EOrderMovement.Top);
    }
    this.filtersChanged.next(sourceId);
  }

  showSourceFilters(sourceId: string, selectedFilterName = '') {
    const sourceDisplayName = this.sourcesService.getSource(sourceId)!.name;
    this.windowsService.showWindow({
      componentName: 'SourceFilters',
      title: $t('sources.layerFilters') + ' (' + sourceDisplayName + ')',
      queryParams: { sourceId, selectedFilterName },
      size: {
        width: 800,
        height: 800,
      },
    });
  }

  showAddSourceFilter(sourceId: string) {
    this.windowsService.showWindow({
      componentName: 'AddSourceFilter',
      title: $t('sources.addLayerFilter'),
      queryParams: { sourceId },
      size: {
        width: 600,
        height: 400,
      },
    });
  }

  /** フィルターを検索する。見つからない場合は undefined を返す（存在チェック用） */
  private findObsFilter(sourceId: string, filterName: string): obs.IFilter | undefined {
    return this.sourcesService.getSource(sourceId)!.getObsInput().findFilter(filterName);
  }

  /** フィルターを取得する。見つからない場合は例外を投げる（操作用） */
  private getObsFilter(sourceId: string, filterName: string): obs.IFilter {
    const filter = this.findObsFilter(sourceId, filterName);
    assertObsObjectDefined(filter, 'SourceFiltersService', 'getObsFilter', { sourceId, filterName });
    return filter;
  }
}
