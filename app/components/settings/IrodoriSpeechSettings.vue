<template>
  <div v-if="assigned" class="section irodori-settings">
    <div class="speech-engine-heading">
      <i class="icon-sound-fill engine-icon" aria-hidden="true"></i>
      <div>
        <p class="speech-engine-heading-label">Irodori-TTS</p>
        <span class="speech-engine-heading-text">{{ $t('settings.irodori.description') }}</span>
        <p v-if="model.version" class="speech-version">speech.cpp ver {{ model.version }}</p>
      </div>
    </div>
    <div class="speech-engine-body irodori-fields">
      <div class="irodori-field">
        <div class="irodori-label" id="irodori-model-label">{{ $t('settings.irodori.model') }}</div>
        <div class="irodori-actions irodori-select-row">
          <dropdown
            :value="selectedModel"
            :options="modelOptions"
            :disabled="modelBusy"
            aria-labelledby="irodori-model-label"
            label="name"
            track-by="id"
            @input="selectModel"
          />
          <button
            v-if="modelReady"
            class="action-icon"
            data-size="md"
            data-variant="light"
            data-radius="sm"
            data-color="secondary"
            :aria-label="$t('settings.irodori.remove')"
            v-tooltip="$t('settings.irodori.remove')"
            @click="removeModel"
          >
            <i class="icon-trash-fill" aria-hidden="true"></i>
          </button>
          <button
            v-else-if="!modelBusy"
            class="action-icon"
            data-size="md"
            data-variant="light"
            data-radius="sm"
            data-color="secondary"
            :aria-label="$t(downloadLabel)"
            v-tooltip="$t(downloadLabel)"
            @click="service.downloadIrodoriModel()"
          >
            <i class="icon-download-fill" aria-hidden="true"></i>
          </button>
        </div>
        <div v-if="model.status === 'downloading'" class="irodori-actions" role="status">
          <progress :value="model.progress" max="100" :aria-label="$t('settings.irodori.downloading')" />
          <span>{{ $t('settings.irodori.downloading') }} {{ Math.floor(model.progress) }}%</span>
        </div>
        <p v-else-if="model.status === 'checking'" role="status">{{ $t('settings.irodori.checking') }}</p>
        <p v-else-if="model.status === 'removing'" role="status">{{ $t('settings.irodori.removing') }}</p>
        <p v-if="model.status === 'removeError' || model.status === 'error'" class="alert" data-variant="light" data-type="caution" role="alert">
          {{ $t(model.status === 'removeError' ? 'settings.irodori.removeError' : 'settings.irodori.downloadError') }}
        </p>
      </div>

      <div class="irodori-field">
        <div class="irodori-label" id="irodori-voice-label">{{ $t('settings.irodori.voice') }}</div>
        <div class="irodori-actions irodori-select-row">
          <dropdown
            :value="selectedVoice"
            :options="voiceOptions"
            aria-labelledby="irodori-voice-label"
            label="name"
            track-by="id"
            @input="selectVoice"
          />
          <button
            v-if="settings.voice === 'custom'"
            class="action-icon"
            data-size="md"
            data-variant="light"
            data-radius="sm"
            data-color="secondary"
            :aria-label="$t('settings.irodori.custom')"
            v-tooltip="$t('settings.irodori.custom')"
            @click="chooseFile"
          >
            <i class="icon-folder" aria-hidden="true"></i>
          </button>
        </div>
      </div>
      <div v-if="settings.voice === 'none'" class="irodori-field">
        <label class="irodori-label" for="irodori-caption">{{ $t('settings.irodori.caption') }}</label>
        <input id="irodori-caption" v-model="voiceCaption" type="text" :placeholder="$t('settings.irodori.captionExample')" />
      </div>
      <div class="irodori-field">
        <label class="irodori-label" for="irodori-instructions">{{ $t('settings.irodori.instructions') }}</label>
        <input id="irodori-instructions" v-model="instructions" type="text" :placeholder="$t('settings.irodori.instructionsExample')" />
      </div>
      <div class="irodori-field">
        <label class="irodori-label" for="irodori-seed">{{ $t('settings.irodori.seed') }}</label>
        <input
          id="irodori-seed"
          type="number"
          min="0"
          :max="Number.MAX_SAFE_INTEGER"
          step="1"
          :value="settings.seed"
          @change="updateSeed"
        />
      </div>
      <div class="irodori-field">
        <label class="irodori-toggle irodori-label" for="irodori-gpu">
          {{ $t('settings.irodori.preferGpu') }}
          <input id="irodori-gpu" v-model="preferGpu" type="checkbox" class="toggle-button" aria-describedby="irodori-gpu-help" />
        </label>
        <p id="irodori-gpu-help" class="irodori-help">{{ $t('settings.irodori.preferGpuHelp') }}</p>
      </div>
      <div class="irodori-field">
        <label class="irodori-toggle irodori-label" for="irodori-stream-playback">
          {{ $t('settings.irodori.streamPlayback') }}
          <input id="irodori-stream-playback" v-model="streamPlayback" type="checkbox" class="toggle-button" aria-describedby="irodori-stream-playback-help" />
        </label>
        <p id="irodori-stream-playback-help" class="irodori-help">{{ $t('settings.irodori.streamPlaybackHelp') }}</p>
      </div>
      <p v-if="service.state.irodoriError || dialogError" class="alert" data-variant="light" data-type="caution" role="alert">
        {{ $t('settings.irodori.speechError') }}
      </p>
      <button
        class="basic-button"
        data-size="md"
        data-variant="light"
        data-radius="sm"
        data-color="secondary"
        :disabled="!modelReady"
        @click="service.testSpeechPlay('irodori', 'normal')"
      >
        {{ $t('settings.irodori.preview') }}
      </button>
    </div>
  </div>
</template>

<script lang="ts" src="./IrodoriSpeechSettings.vue.ts"></script>

<style lang="less" scoped>
.irodori-settings {
  padding: 0;
}

.speech-version {
  margin: 0;
  font-size: var(--font-size-xs);
  color: var(--color-object-emphasis-low);
}

.engine-icon {
  display: grid;
  flex: 0 0 40px;
  place-items: center;
  height: 40px;
  font-size: 20px;
  color: var(--color-object-emphasis-high);
}

.irodori-fields {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-lg);

  > .basic-button {
    align-self: flex-start;
  }
}

.irodori-field {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-sm);
}

.irodori-label {
  margin: 0;
  line-height: var(--line-height-md);
  color: var(--color-object-emphasis-medium);
}

.irodori-toggle {
  display: flex;
  gap: var(--spacing-sm);
  align-items: center;
  justify-content: space-between;
}

.irodori-help {
  margin: 0;
  font-size: var(--font-size-xs);
  color: var(--color-object-emphasis-low);
}

.irodori-select-row > .dropdown {
  flex: 1;
  min-width: 0;
}

.irodori-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--spacing-sm);
  align-items: center;
  overflow-wrap: anywhere;
}

.irodori-select-row {
  flex-wrap: nowrap;
}

</style>
