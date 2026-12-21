import * as remote from '@electron/remote';
import { ObsBoolInput, ObsIntInput, ObsListInput, ObsPathInput } from 'components/obs/inputs';
import {
  IObsInput,
  IObsListInput,
  IObsListOption,
  IObsNumberInputValue,
  IObsPathInputValue,
} from 'components/obs/inputs/ObsInput';
import Tabs from 'components/shared/Tabs.vue';
import TocSection from 'components/shared/TocSection.vue';
import { Subscription } from 'rxjs';
import { $t } from 'services/i18n';
import {
  COMMENT_COLORS,
  COMMENT_FONTS,
  COMMENT_POSITIONS,
  COMMENT_SIZES,
  CommentColor,
  CommentFont,
  CommentPosition,
  CommentSize,
} from 'services/transcription/CommentModifier';
import {
  ActiveStatus,
  DEFAULT_SPEECH_MODEL,
  DEFAULT_TRANSCRIPTION_AUDIO_SOURCE,
  ModelStatus,
  modelStatusToString,
  TranscriptionAudioSource,
  TranscriptionService,
} from 'services/transcription/transcription';
import { TranscriptionSourceService } from 'services/transcription/transcription-source';
import { TranscriptionSourceUsageService } from 'services/transcription/transcription-source-usage';
import { UserService } from 'services/user';
import { defineComponent } from 'vue';

import { filterSpeechModels } from './speech-model-filter';

export default defineComponent({
  name: 'TranscriptionSettings',
  components: {
    ObsBoolInput,
    ObsIntInput,
    ObsListInput,
    ObsPathInput,
    Tabs,
    TocSection,
  },
  data() {
    return {
      showAllSpeechModels: false,
      speechVersion: null as string | null,
      modelsStatus: {} as Dictionary<ModelStatus>,
      modelStatusSubscription: null as Subscription | null,
      textSubscription: null as Subscription | null,
      audioSourcesSubscription: null as Subscription | null,
      audioSources: [] as TranscriptionAudioSource[],
      previewText: '' as string,
      activeStatusSubscription: null as Subscription | null,
      activeStatus: 'disabled' as ActiveStatus,
      help: $t('settings.transcription.help'),
      preview: $t('settings.transcription.preview'),
      enabledLabel: $t('settings.transcription.enable'),
      downloadButtonText: $t('settings.transcription.downloadModel'),
      cancelButtonText: $t('settings.transcription.cancelModel'),
      deleteButtonText: $t('settings.transcription.deleteModel'),
      commentSectionTitle: $t('settings.transcription.comment.sectionTitle'),
      commentSectionNotice1: $t('settings.transcription.comment.notice1'),
      commentSectionNotice2: $t('settings.transcription.comment.notice2'),
      commentSectionNotice3: $t('settings.transcription.comment.notice3'),
      commentSectionNotice4: $t('settings.transcription.comment.notice4'),
      textFileSectionTitle: $t('settings.transcription.textFile.sectionTitle'),
      transcriptionSourceInActiveScene: false,
      transcriptionSourceInActiveSceneSubscription: null as Subscription | null,
    };
  },
  computed: {
    disabledReason(): string {
      return $t(`settings.transcription.disabledReason.${this.activeStatus}`);
    },
    modelStatus(): ModelStatus | { state: 'not_available' } {
      return (
        this.modelsStatus[TranscriptionService.instance().state.speechModelName] || { state: 'not_available' }
      );
    },
    enabled: {
      get(): boolean {
        return TranscriptionService.instance().state.enabled ?? false;
      },
      set(enable: boolean) {
        const lastEnabled = TranscriptionService.instance().state.enabled ?? false;
        TranscriptionService.instance().setEnabled(enable);
        if (!lastEnabled && enable) {
          if (this.modelsStatus[DEFAULT_SPEECH_MODEL] && !this.hasModelDownloadedOrInProgress) {
            if (
              remote.dialog.showMessageBoxSync(remote.getCurrentWindow(), {
                type: 'question',
                buttons: [$t('common.yes'), $t('common.later')],
                defaultId: 0,
                cancelId: 1,
                message: $t('settings.transcription.downloadModelConfirm.message'),
                detail: $t('settings.transcription.downloadModelConfirm.detail'),
                noLink: true,
              }) === 0
            ) {
              const modelToDownload = DEFAULT_SPEECH_MODEL;
              TranscriptionService.instance().setModelName(modelToDownload);
              void TranscriptionService.instance().startDownloadModel(modelToDownload);
            }
          }

          const hasOutputDestination = this.transcriptionSourceInActiveScene || (UserService.instance().isNiconicoLoggedIn() && this.commentEnabled);

          if (!hasOutputDestination) {
            const detailKey = UserService.instance().isNiconicoLoggedIn()
              ? 'settings.transcription.addOutputDestinationConfirm.detailWithComment'
              : 'settings.transcription.addOutputDestinationConfirm.detail';

            if (
              remote.dialog.showMessageBoxSync(remote.getCurrentWindow(), {
                type: 'question',
                buttons: [$t('common.yes'), $t('common.later')],
                defaultId: 0,
                cancelId: 1,
                message: $t('settings.transcription.addOutputDestinationConfirm.message'),
                detail: $t(detailKey),
                noLink: true,
              }) === 0
            ) {
              this.addTranscriptionSourceToActiveScene();
            }
          }

          TranscriptionService.instance().initializeText();
        }
      },
    },
    hasModelDownloadedOrInProgress(): boolean {
      return Object.values(this.modelsStatus).some(
        (status: any) =>
          status.state === 'downloaded'
          || status.state === 'downloading'
          || status.state === 'installing',
      );
    },
    speechModelTabs() {
      return [
        { value: 'recommended', name: $t('settings.transcription.recommendedModels') },
        { value: 'all', name: $t('settings.transcription.allModels') },
      ];
    },
    speechModel: {
      get(): IObsListInput<string> {
        const modelsStatus = this.modelsStatus;
        const service = TranscriptionService.instance();
        const selectedName = service.state.speechModelName;
        const visibleModels = filterSpeechModels(
          service.getSpeechModels(),
          this.showAllSpeechModels,
          selectedName,
        );
        return {
          name: 'speechModel',
          description: '',
          showDescription: false,
          value: selectedName,
          options: visibleModels.map(({ model, retainedSelection }) => {
            const status = modelsStatus[model.name];
            const description = retainedSelection
              ? $t('settings.transcription.selectedModelLabel', { model: model.description })
              : model.description;
            const statusLabel = model.blocked
              ? $t('settings.transcription.modelUnavailable')
              : status && modelStatusToString(status);
            return {
              value: model.name,
              description: statusLabel ? `${description}: ${statusLabel}` : description,
            };
          }),
        };
      },
      set(model: IObsListInput<string>) {
        TranscriptionService.instance().setModelName(model.value ?? '');
      },
    },
    isDownloadButtonEnabled(): boolean {
      const service = TranscriptionService.instance();
      if (service.getSpeechModels().find((model) => model.name === service.state.speechModelName)?.blocked) return false;
      if (Object.values(this.modelsStatus).some((status) => status.state === 'downloading')) return false;
      return (
        this.modelStatus.state === 'not_downloaded'
        || this.modelStatus.state === 'download_error'
        || this.modelStatus.state === 'cancelled'
      );
    },
    isCancelButtonEnabled(): boolean {
      return this.modelStatus.state === 'downloading';
    },
    isDeleteButtonEnabled(): boolean {
      return !!(
        TranscriptionService.instance().state.speechModelName
        && (this.modelStatus.state === 'downloaded' || this.modelStatus.state === 'load_error')
      );
    },
    preferGpu: {
      get(): boolean { return TranscriptionService.instance().state.preferGpu; },
      set(preferGpu: boolean) { TranscriptionService.instance().setPreferGpu(preferGpu); },
    },
    audioSourceIdModel: {
      get(): IObsListInput<string> {
        const id = TranscriptionService.instance().state.audioSourceId ?? '';
        const options: IObsListOption<string>[] = [
          { description: $t('settings.transcription.defaultMicrophone'), value: DEFAULT_TRANSCRIPTION_AUDIO_SOURCE },
          ...this.audioSources.map(({ id, name }) => ({ description: name, value: id })),
        ];
        if (!id) {
          options.push({ description: $t('settings.transcription.selectMicrophoneSource'), value: '', enabled: false });
        } else if (!options.some((option) => option.value === id)) {
          options.push({ description: $t('settings.transcription.noAudioSourceFound'), value: id, enabled: false });
        }
        return {
          description: $t('settings.transcription.audioSource'),
          name: 'transcriptionAudioSource',
          value: id,
          options,
        };
      },
      set(model: IObsListInput<string>) {
        if (model.value) TranscriptionService.instance().setAudioSourceId(model.value);
      },
    },
    commentEnabled: {
      get(): boolean {
        return TranscriptionService.instance().state.commentEnabled ?? false;
      },
      set(value: boolean) {
        TranscriptionService.instance().setCommentEnabled(value);
      },
    },
    commentPostDelayModel: {
      get(): IObsNumberInputValue {
        return {
          name: 'transcriptionCommentPostDelay',
          description: $t('settings.transcription.comment.postDelay'),
          value: TranscriptionService.instance().state.commentPostDelay ?? 0,
          enabled: true,
          minVal: 0,
          maxVal: 10000,
          stepVal: 100,
        };
      },
      set(model: IObsInput<number>) {
        TranscriptionService.instance().setCommentPostDelay(model.value ?? 0);
      },
    },
    commentVposOffsetModel: {
      get(): IObsNumberInputValue {
        return {
          name: 'transcriptionCommentVposOffset',
          description: $t('settings.transcription.comment.vposOffset'),
          value: TranscriptionService.instance().state.commentVposOffset ?? 0,
          enabled: true,
          minVal: -10000,
          maxVal: 10000,
          stepVal: 100,
        };
      },
      set(model: IObsInput<number>) {
        TranscriptionService.instance().setCommentVposOffset(model.value ?? 0);
      },
    },
    commentPositionModel: {
      get(): IObsListInput<CommentPosition> {
        return {
          name: 'transcriptionCommentPosition',
          description: $t('settings.transcription.comment.positionLabel'),
          value: TranscriptionService.instance().state.commentPosition ?? TranscriptionService.defaultState.commentPosition,
          enabled: true,
          options: COMMENT_POSITIONS.map((position) => ({
            description:
              $t(`settings.transcription.comment.position.${position}`)
              + (position === TranscriptionService.defaultState.commentPosition
                ? $t('settings.transcription.comment.defaultSuffix')
                : ''),
            value: position,
          })),
        };
      },
      set(model: IObsListInput<CommentPosition>) {
        TranscriptionService.instance().setCommentPosition(model.value ?? TranscriptionService.defaultState.commentPosition);
      },
    },
    commentSizeModel: {
      get(): IObsListInput<CommentSize> {
        return {
          name: 'transcriptionCommentSize',
          description: $t('settings.transcription.comment.sizeLabel'),
          value: TranscriptionService.instance().state.commentSize ?? TranscriptionService.defaultState.commentSize,
          enabled: true,
          options: COMMENT_SIZES.map((size) => ({
            description:
              $t(`settings.transcription.comment.size.${size}`)
              + (size === TranscriptionService.defaultState.commentSize
                ? $t('settings.transcription.comment.defaultSuffix')
                : ''),
            value: size,
          })),
        };
      },
      set(model: IObsListInput<CommentSize>) {
        TranscriptionService.instance().setCommentSize(model.value ?? TranscriptionService.defaultState.commentSize);
      },
    },
    commentFontModel: {
      get(): IObsListInput<CommentFont> {
        return {
          name: 'transcriptionCommentFont',
          description: $t('settings.transcription.comment.fontLabel'),
          value: TranscriptionService.instance().state.commentFont ?? TranscriptionService.defaultState.commentFont,
          enabled: true,
          options: COMMENT_FONTS.map((font) => ({
            description: $t(`settings.transcription.comment.font.${font}`),
            value: font,
          })),
        };
      },
      set(model: IObsListInput<CommentFont>) {
        TranscriptionService.instance().setCommentFont(model.value ?? TranscriptionService.defaultState.commentFont);
      },
    },
    commentColorModel: {
      get(): IObsListInput<CommentColor> {
        return {
          name: 'transcriptionCommentColor',
          description: $t('settings.transcription.comment.colorLabel'),
          value: TranscriptionService.instance().state.commentColor ?? TranscriptionService.defaultState.commentColor,
          enabled: true,
          options: COMMENT_COLORS.map((color) => ({
            description:
              $t(`settings.transcription.comment.color.${color}`)
              + (color === TranscriptionService.defaultState.commentColor
                ? $t('settings.transcription.comment.defaultSuffix')
                : ''),
            value: color,
          })),
        };
      },
      set(model: IObsListInput<CommentColor>) {
        TranscriptionService.instance().setCommentColor(model.value ?? TranscriptionService.defaultState.commentColor);
      },
    },
    textFileEnabledModel: {
      get(): IObsInput<boolean> {
        return {
          name: 'enableTranscriptionTextFile',
          description: $t('settings.transcription.textFile.enable'),
          value: TranscriptionService.instance().state.textFileEnabled ?? false,
          enabled: true,
        };
      },
      set(model: IObsInput<boolean>) {
        TranscriptionService.instance().setTextFileEnabled(model.value ?? false);
      },
    },
    textFilePathModel: {
      get(): IObsPathInputValue {
        return {
          name: 'transcriptionTextFilePath',
          description: $t('settings.transcription.textFile.path'),
          value: TranscriptionService.instance().state.textFilePath ?? '',
          enabled: false,
          filters: [{ name: 'Text Files', extensions: ['txt'] }],
        };
      },
      set(model: IObsPathInputValue) {
        TranscriptionService.instance().setTextFilePath(model.value ?? '');
      },
    },
    textFileMaxLineModel: {
      get(): IObsNumberInputValue {
        return {
          name: 'transcriptionTextFileMaxLine',
          description: $t('settings.transcription.textFile.maxLine'),
          value: TranscriptionService.instance().state.textFileMaxLine ?? TranscriptionService.defaultState.textFileMaxLine,
          enabled: true,
          minVal: 1,
          maxVal: 10000,
          stepVal: 1,
        };
      },
      set(model: IObsInput<number>) {
        TranscriptionService.instance().setTextFileMaxLine(model.value ?? TranscriptionService.defaultState.textFileMaxLine);
      },
    },
    textFileLineTimeToLiveModel: {
      get(): IObsNumberInputValue {
        return {
          name: 'transcriptionTextFileLineTimeToLive',
          description: $t('settings.transcription.textFile.lineTimeToLive'),
          value: TranscriptionService.instance().state.textFileLineTimeToLive ?? 5000,
          enabled: true,
          minVal: 500,
          maxVal: 60000,
          stepVal: 500,
        };
      },
      set(model: IObsInput<number>) {
        TranscriptionService.instance().setTextFileLineTimeToLive(model.value ?? 5000);
      },
    },
  },
  created() {
    const transcription = TranscriptionService.instance();
    this.modelStatusSubscription = transcription.modelsStatus$.subscribe((status) => {
      this.modelsStatus = status;
      this.speechVersion = transcription.getSpeechVersion();
    });
    this.modelsStatus = transcription.modelsStatus();
    this.speechVersion = transcription.getSpeechVersion();

    this.textSubscription = TranscriptionService.instance().lines$.subscribe(
      (lines: { texts: string[]; partial: string }) => {
        if (lines.partial.length > 0) {
          this.previewText = lines.partial;
        } else {
          this.previewText = lines.texts.length > 0 ? lines.texts[lines.texts.length - 1] : '';
        }
      },
    );

    this.activeStatusSubscription = TranscriptionService.instance().activeStatus$.subscribe((isActive) => {
      this.activeStatus = isActive;
    });
    this.activeStatus = TranscriptionService.instance().activeStatus();
    this.audioSourcesSubscription = transcription.audioSources$.subscribe((sources) => {
      this.audioSources = sources;
    });
    this.audioSources = transcription.getAudioSourceList();

    this.subscribeTranscriptionSourceUsage();
  },
  beforeUnmount() {
    this.unsubscribeTranscriptionSourceUsage();
    this.activeStatusSubscription!.unsubscribe();
    this.textSubscription!.unsubscribe();
    this.modelStatusSubscription!.unsubscribe();
    this.audioSourcesSubscription?.unsubscribe();
  },
  methods: {
    isNiconicoLoggedIn(): boolean {
      return UserService.instance().isNiconicoLoggedIn() ?? false;
    },
    openHelp() {
      const url = 'https://qa.nicovideo.jp/faq/show/24942?site_domain=default';
      remote.shell.openExternal(url);
    },
    subscribeTranscriptionSourceUsage() {
      this.transcriptionSourceInActiveSceneSubscription = TranscriptionSourceUsageService.instance().state$.subscribe((state) => {
        this.transcriptionSourceInActiveScene = state.existsInActiveScene;
      });
      this.transcriptionSourceInActiveScene = TranscriptionSourceUsageService.instance().state.existsInActiveScene;
    },
    unsubscribeTranscriptionSourceUsage() {
      this.transcriptionSourceInActiveSceneSubscription?.unsubscribe();
    },
    addTranscriptionSourceToActiveScene(): void {
      TranscriptionSourceService.instance().addTextTranscriptionSourceToActiveScene();
    },
    downloadModel(): void {
      const service = TranscriptionService.instance();
      void service.startDownloadModel(service.state.speechModelName);
    },
    cancelDownloadModel(): void {
      const service = TranscriptionService.instance();
      service.cancelDownloadModel(service.state.speechModelName);
    },
    deleteModel(): void {
      const service = TranscriptionService.instance();
      void service.deleteModel(service.state.speechModelName);
    },
  },
});
