<template>
  <div
    :data-test="testingAnchor"
    :data-test-value="currentValue && typeof currentValue !== 'string' && currentValue.value"
    class="input-container select"
    :class="{ disabled: value.enabled === false }"
  >
    <div v-if="value.showDescription !== false" class="input-label">
      <label>{{ value.description }}</label>
    </div>
    <div class="input-wrapper">
      <input
        v-if="value.editable"
        type="text"
        :value="value.value"
        :disabled="value.enabled === false"
        :list="`${testingAnchor}/options`"
        @input="onEditableInput"
      />
      <datalist v-if="value.editable" :id="`${testingAnchor}/options`">
        <option v-for="option in selectableOptions" :key="String(option.value)" :value="String(option.value)">
          {{ option.description }}
        </option>
      </datalist>
      <dropdown
        v-else
        :data-test="testingAnchor"
        :value="currentValue"
        :disabled="value.enabled === false"
        :options="selectableOptions"
        label="description"
        track-by="value"
        :placeholder="placeholder || $t('settings.listPlaceholder')"
        :loading="loading"
        @input="onInputHandler"
      >
        <template #option="props">
          <span :data-test="`${props.option.value}`">
            {{ props.option.description }}
          </span>
        </template>
        <template #noResult>
          {{ $t('settings.itemNotFoundMessage') }}
        </template>
      </dropdown>
    </div>
  </div>
</template>

<script lang="ts" src="./ObsListInput.vue.ts"></script>
