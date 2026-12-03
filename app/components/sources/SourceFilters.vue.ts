import GenericForm from 'components/obs/inputs/GenericForm.vue';
import Display from 'components/shared/Display.vue';
import ModalLayout from 'components/shared/ModalLayout.vue';
import NavItem from 'components/shared/NavItem.vue';
import NavMenu from 'components/shared/NavMenu.vue';
import { Subscription } from 'rxjs';
import { ISourceFilter, SourceFiltersService } from 'services/source-filters';
import { SourcesService } from 'services/sources';
import { WindowsService } from 'services/windows';
import { defineComponent } from 'vue';

import TreeView from '../shared/tree-view/TreeView.vue';
import { ITreeCursorPosition, ITreeNodeModel } from '../shared/tree-view/types';

interface IFilterNodeData {
  visible: boolean;
}

export default defineComponent({
  name: 'SourceFilters',

  components: {
    ModalLayout,
    NavMenu,
    NavItem,
    GenericForm,
    Display,
    TreeView,
  },

  data() {
    const windowOptions = WindowsService.instance().getChildWindowQueryParams() as {
      sourceId: string;
      selectedFilterName: string;
    };
    const sourceId = windowOptions.sourceId;
    const filters = SourceFiltersService.instance().getFilters(sourceId);
    const selectedFilterName = windowOptions.selectedFilterName || (filters[0] && filters[0].name) || null;
    const properties = selectedFilterName
      ? SourceFiltersService.instance().getPropertiesFormData(sourceId, selectedFilterName)
      : [];
    return {
      windowOptions,
      sourceId,
      filters,
      selectedFilterName,
      properties,
      sourceRemovedSub: null as Subscription | null,
    };
  },

  computed: {
    source() {
      return SourcesService.instance().getSource(this.sourceId);
    },

    sourceDisplayName(): string {
      return SourcesService.instance().getSource(this.sourceId)?.name ?? '';
    },

    nodes() {
      return this.filters.map((filter: ISourceFilter) => {
        return {
          title: filter.name,
          isSelected: filter.name === this.selectedFilterName,
          isLeaf: true,
          data: {
            visible: filter.visible,
          },
        };
      });
    },
  },

  watch: {
    selectedFilterName: {
      handler(): void {
        this.properties = this.selectedFilterName
          ? SourceFiltersService.instance().getPropertiesFormData(this.sourceId, this.selectedFilterName)
          : [];
      },
    },
  },

  mounted(): void {
    // ソースが削除されたら display の500msポーリングを止めるため window を閉じる（#1380）
    this.sourceRemovedSub = SourcesService.instance().sourceRemoved.subscribe((source) => {
      if (source.sourceId === this.sourceId) {
        WindowsService.instance().closeChildWindow();
      }
    });
  },

  unmounted(): void {
    this.sourceRemovedSub?.unsubscribe();
  },

  methods: {
    onPropertiesInput(v: typeof this.properties, _index: number): void {
      this.properties = v;
      this.save();
    },

    save(): void {
      if (!this.selectedFilterName) return;
      SourceFiltersService.instance().setPropertiesFormData(
        this.sourceId,
        this.selectedFilterName,
        this.properties,
      );
      this.properties = SourceFiltersService.instance().getPropertiesFormData(
        this.sourceId,
        this.selectedFilterName,
      );
    },

    done(): void {
      WindowsService.instance().closeChildWindow();
    },

    addFilter(): void {
      SourceFiltersService.instance().showAddSourceFilter(this.sourceId);
    },

    removeFilter(): void {
      if (!this.selectedFilterName) return;
      SourceFiltersService.instance().remove(this.sourceId, this.selectedFilterName);
      this.filters = SourceFiltersService.instance().getFilters(this.sourceId);
      this.selectedFilterName = (this.filters[0] && this.filters[0].name) || null;
    },

    toggleVisibility(filterName: string): void {
      const sourceFilter = this.filters.find((filter: ISourceFilter) => filter.name === filterName);
      if (!sourceFilter) return;
      SourceFiltersService.instance().setVisibility(
        this.sourceId,
        sourceFilter.name,
        !sourceFilter.visible,
      );
      this.filters = SourceFiltersService.instance().getFilters(this.sourceId);
    },

    makeActive(filterDescr: any[]): void {
      this.selectedFilterName = filterDescr[0]?.title ?? null;
    },

    handleSort(
      nodes: ITreeNodeModel<IFilterNodeData>[],
      position: ITreeCursorPosition<IFilterNodeData>,
    ): void {
      if (!Array.isArray(nodes) || !nodes.length || !position.node) return;
      if (position.placement !== 'before' && position.placement !== 'after') return;
      const sourceNode = nodes[0];
      const sourceInd = this.filters.findIndex((filter: ISourceFilter) => filter.name === sourceNode.title);
      let targetInd = this.filters.findIndex((filter: ISourceFilter) => filter.name === position.node.title);
      if (sourceInd < 0 || targetInd < 0 || sourceInd === targetInd) return;

      if (sourceInd < targetInd) {
        targetInd = position.placement === 'before' ? targetInd - 1 : targetInd;
      } else if (sourceInd > targetInd) {
        targetInd = position.placement === 'before' ? targetInd : targetInd + 1;
      }
      SourceFiltersService.instance().setOrder(
        this.sourceId,
        sourceNode.title,
        targetInd - sourceInd,
      );
      this.filters = SourceFiltersService.instance().getFilters(this.sourceId);
    },
  },
});
