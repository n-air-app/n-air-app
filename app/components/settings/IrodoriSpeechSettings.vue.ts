import { basename } from 'node:path';

import * as remote from '@electron/remote';
import Dropdown from 'components/shared/Dropdown.vue';
import { NicoliveCommentSynthesizerService } from 'services/nicolive-program/nicolive-comment-synthesizer';
import { IRODORI_MODELS, type IrodoriModelId } from 'services/nicolive-program/speech/IrodoriWorker';
import { defineComponent } from 'vue';

export default defineComponent({
  name: 'IrodoriSpeechSettings',
  components: { Dropdown },
  data: () => ({ dialogError: false }),
  computed: {
    service: () => NicoliveCommentSynthesizerService.instance(),
    assigned(): boolean { return Object.values(this.service.state.selector).includes('irodori'); },
    model() { return this.service.state.irodoriModel; },
    modelBusy(): boolean { return ['checking', 'downloading', 'removing'].includes(this.model.status); },
    modelReady(): boolean { return this.model.status === 'ready' || this.model.status === 'removeError'; },
    downloadLabel(): string {
      return this.model.status === 'error' ? 'settings.irodori.retry' : 'settings.irodori.download';
    },
    settings() { return this.service.state.irodori; },
    fileName(): string { return basename(this.settings.voicePath); },
    modelOptions() {
      return IRODORI_MODELS.map((id) => {
        const name = this.modelLabel(id);
        return { id, name: this.model.downloaded.includes(id) ? `${name}: ${this.$t('settings.irodori.ready')}` : name };
      });
    },
    selectedModel() { return this.modelOptions.find(({ id }) => id === this.settings.model); },
    voiceOptions() {
      return [
        { id: 'near', name: this.$t('settings.irodori.near') },
        { id: 'custom', name: this.fileName || this.$t('settings.irodori.custom') },
        { id: 'none', name: this.$t('settings.irodori.none') },
      ];
    },
    selectedVoice() { return this.voiceOptions.find(({ id }) => id === this.settings.voice); },
    voiceCaption: {
      get(): string { return this.settings.voiceCaption; },
      set(voiceCaption: string) { this.service.setIrodoriSettings({ voiceCaption }); },
    },
    instructions: {
      get(): string { return this.settings.instructions; },
      set(instructions: string) { this.service.setIrodoriSettings({ instructions }); },
    },
    preferGpu: {
      get(): boolean { return this.settings.preferGpu; },
      set(preferGpu: boolean) { this.service.setIrodoriSettings({ preferGpu }); },
    },
    streamPlayback: {
      get(): boolean { return this.settings.streamPlayback; },
      set(streamPlayback: boolean) { this.service.setIrodoriSettings({ streamPlayback }); },
    },
  },
  watch: {
    assigned: {
      immediate: true,
      handler(assigned: boolean) { if (assigned) void this.service.refreshIrodoriModel(); },
    },
  },
  methods: {
    updateSeed(event: Event) {
      const input = event.target as HTMLInputElement;
      const seed = input.valueAsNumber;
      if (Number.isSafeInteger(seed) && seed >= 0) {
        this.service.setIrodoriSettings({ seed });
      } else {
        input.value = String(this.settings.seed);
      }
    },
    modelLabel(id: IrodoriModelId): string {
      return this.$t(id === 'pdd2' ? 'settings.irodori.pdd2' : 'settings.irodori.pdd4');
    },
    selectModel(option: { id: IrodoriModelId }) {
      void this.service.selectIrodoriModel(option.id);
    },
    async removeModel() {
      const id = this.settings.model;
      const { response } = await remote.dialog.showMessageBox(remote.getCurrentWindow(), {
        type: 'question',
        message: this.$t('settings.irodori.removeConfirm', { model: this.modelLabel(id) }),
        buttons: [this.$t('settings.irodori.remove'), this.$t('settings.irodori.cancel')],
        defaultId: 1,
        cancelId: 1,
      });
      if (response === 0 && id === this.settings.model) await this.service.removeIrodoriModel();
    },
    async selectVoice({ id: choice }: { id: string }) {
      this.dialogError = false;
      if (choice === 'custom') {
        await this.chooseFile();
      } else if (choice === 'near' || choice === 'none') {
        this.service.setIrodoriSettings({ voice: choice, voicePath: '' });
      }
    },
    async chooseFile() {
      this.dialogError = false;
      try {
        const result = await remote.dialog.showOpenDialog(remote.getCurrentWindow(), {
          properties: ['openFile'],
          filters: [{ name: 'Irodori-TTS (.voice.gguf)', extensions: ['gguf'] }],
        });
        if (result.canceled || !result.filePaths.length) return;
        const [voicePath] = result.filePaths;
        if (!/\.voice\.gguf$/i.test(voicePath)) {
          this.dialogError = true;
          return;
        }
        this.service.setIrodoriSettings({ voice: 'custom', voicePath });
      } catch {
        this.dialogError = true;
      }
    },
  },
});
