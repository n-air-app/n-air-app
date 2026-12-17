import { $t } from 'services/i18n';
import { SnackbarService } from 'services/snackbar';
import { defineComponent } from 'vue';

export default defineComponent({
  name: 'NicoliveSnackbar',

  props: {
    actionSize: { type: String, default: 'xs' },
  },

  data() {
    return {
      hovered: false,
      timeout: null as ReturnType<typeof setTimeout> | null,
    };
  },

  computed: {
    snackbar() {
      const latest = SnackbarService.instance().state.latest;
      return latest?.position === 'niconico' && latest.action ? latest : null;
    },

    closeLabel(): string {
      return $t('nicolive-program.programOverview.dismiss');
    },
  },

  watch: {
    snackbar: {
      immediate: true,
      handler() {
        this.clearTimeout();
        if (!this.snackbar) {
          this.hovered = false;
          return;
        }
        this.timeout = setTimeout(() => {
          this.timeout = null;
          if (!this.hovered) this.close();
        }, this.snackbar.hideDelay);
      },
    },
  },

  beforeUnmount() {
    this.clearTimeout();
  },

  methods: {
    clearTimeout(): void {
      if (this.timeout === null) return;
      clearTimeout(this.timeout);
      this.timeout = null;
    },

    onMouseLeave(): void {
      this.hovered = false;
      if (this.snackbar && this.timeout === null) this.close();
    },

    runAction(): void {
      SnackbarService.instance().runAction();
    },

    close(): void {
      SnackbarService.instance().hide();
    },
  },
});
