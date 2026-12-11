import { EDeinterlaceFieldOrder, EDeinterlaceMode } from './compatibility-values';
import type { Scene, SceneItem, SceneItemInfo } from './scene-facade';
import type { FilterFactoryFacade, InputFactoryFacade, InputSource, SourceSettings, SourceTimeSpec } from './source-facade';

export interface CompatibilityFilterInfo {
  type: string;
  name: string;
  settings: SourceSettings;
  enabled?: boolean;
}

export interface CompatibilitySourceInfo {
  type: string;
  name: string;
  settings: SourceSettings;
  filters?: CompatibilityFilterInfo[];
  muted?: boolean;
  volume?: number;
  syncOffset?: SourceTimeSpec;
  deinterlaceMode?: number;
  deinterlaceFieldOrder?: number;
}

export interface CompatibilitySourceSize {
  name: string;
  width: number;
  height: number;
  outputFlags: number;
}

/** Reuses the owner's factories, preserving OSN's ordered, synchronous helper behavior. */
export function createCompatibilityHelpers(factories: {
  InputFactory: Pick<InputFactoryFacade, 'create' | 'fromName'>;
  FilterFactory: Pick<FilterFactoryFacade, 'create'>;
}) {
  const { InputFactory, FilterFactory } = factories;
  return {
    addItems(scene: Scene, sceneItems: (SceneItemInfo & { name: string })[]): (SceneItem | null)[] {
      const items: (SceneItem | null)[] = [];
      if (Array.isArray(sceneItems)) {
        sceneItems.forEach(sceneItem => {
          const source = InputFactory.fromName(sceneItem.name);
          items.push(scene.add(source!, sceneItem));
        });
      }
      return items;
    },

    createSources(sources: CompatibilitySourceInfo[]): InputSource[] {
      const items: InputSource[] = [];
      if (!Array.isArray(sources)) {
        console.error('[OSN] Invalid sources array provided:', sources);
        return items;
      }
      sources.forEach(source => {
        let newSource: InputSource | null;
        try {
          newSource = InputFactory.create(source.type, source.name, source.settings);
        } catch (error) {
          console.error(`[OSN] Failed to create input for source "${source.name}":`, error instanceof Error ? error.message : error);
          return;
        }
        if (!newSource) {
          console.warn(`[OSN] Input creation failed for source: ${source.name}`);
          return;
        }
        if (newSource.audioMixers) {
          newSource.muted = source.muted ?? false;
          newSource.volume = source.volume ?? 1;
          newSource.syncOffset = source.syncOffset ?? { sec: 0, nsec: 0 };
        }
        // Native uint32 setters turn omitted deinterlace values into zero.
        newSource.deinterlaceMode = source.deinterlaceMode ?? EDeinterlaceMode.Disable;
        newSource.deinterlaceFieldOrder = source.deinterlaceFieldOrder ?? EDeinterlaceFieldOrder.Top;
        items.push(newSource);
        if (Array.isArray(source.filters)) {
          source.filters.forEach(filter => {
            let obsFilter;
            try {
              obsFilter = FilterFactory.create(filter.type, filter.name, filter.settings);
            } catch (error) {
              console.error(`[OSN] Failed to create filter "${filter.name}" for source "${source.name}":`, error instanceof Error ? error.message : error);
            }
            if (obsFilter) {
              obsFilter.enabled = filter.enabled ?? true;
              newSource.addFilter(obsFilter);
              obsFilter.release();
            }
          });
        }
      });
      return items;
    },

    getSourcesSize(sourceNames: string[]): CompatibilitySourceSize[] {
      const sizes: CompatibilitySourceSize[] = [];
      if (Array.isArray(sourceNames)) {
        sourceNames.forEach(name => {
          const source = InputFactory.fromName(name);
          if (source) sizes.push({ name, height: source.height, width: source.width, outputFlags: source.outputFlags });
        });
      }
      return sizes;
    },
  };
}
