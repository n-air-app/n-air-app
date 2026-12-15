<template>
  <div class="root">
    <button
      @click="onToggle"
      class="nicolive-area-toggle-button"
      :class="{ 'nicolive-area--opened': opened }"
      v-if="!isCompactMode"
    >
      <i class="icon-drop-down-arrow"></i>
    </button>
    <div class="nicolive-area-container" v-if="opened || isCompactMode">
      <div class="program-area" :class="{ isCreate: !hasProgram }">
        <template v-if="hasProgram">
          <program-info class="program-area-item" />
          <program-statistics class="program-area-item" />
          <comment-viewer class="comment-area" :showPlaceholder="showPlaceholder" />
          <tool-bar class="program-area-item" />
          <div class="footer performance-metrics" v-if="isCompactMode">
            <div class="flex flex--center flex--grow flex--justify-start">
              <performance-metrics />
            </div>
          </div>
        </template>
        <template v-else>
          <div class="nicolive-area-overview">
            <div class="nicolive-area-content">
              <p class="nicolive-area-intro">
                <i class="icon-namaco" aria-hidden="true"></i>
                <span>{{ nicoliveAreaIntro }}</span>
              </p>
              <div class="program-cards">
                <div class="program-card" v-if="showCreateProgram">
                  <button
                    type="button"
                    class="basic-button program-action"
                    data-size="md"
                    data-variant="filled"
                    data-radius="sm"
                    @click="createNewProgram"
                    :disabled="isFetching || isLoadingSummary"
                  >
                    {{ t('create') }}
                  </button>
                </div>
                <template v-for="program in programCards" :key="program.nicoliveProgramId">
                  <h2
                    class="program-heading"
                    v-if="program.status === 'reserved' && (hasCurrentProgram || showCreateProgram)"
                  >
                    {{ t('reserved') }}
                  </h2>
                  <div class="program-card">
                    <div class="program-content">
                      <div class="program-thumbnail">
                        <img
                          v-if="program.thumbnailUrl"
                          :key="program.thumbnailUrl"
                          :src="program.thumbnailUrl"
                          alt=""
                          @error="hideProgramThumbnail"
                        />
                        <div class="program-badges">
                          <span v-if="program.status === 'onAir'" class="program-status">LIVE</span>
                          <span v-if="program.isMemberOnly">{{ t('limited') }}</span>
                        </div>
                      </div>
                      <div class="program-details">
                        <p class="program-time">{{ programStartTimeLabel(program) }}</p>
                        <p class="program-title">{{ program.title || t('untitled') }}</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      class="basic-button program-action"
                      :class="{
                        'program-action--live': program.status === 'onAir',
                        'program-action--reserved-unavailable':
                          program.status === 'reserved' && hasCurrentProgram,
                      }"
                      data-size="md"
                      :data-variant="program.status === 'reserved' && showCreateProgram ? 'light' : 'filled'"
                      data-radius="sm"
                      :disabled="isFetching || (program.status === 'reserved' && hasCurrentProgram)"
                      @click="prepareProgram(program.nicoliveProgramId)"
                    >
                      <template v-if="program.status === 'reserved' && hasLiveAndReservedPrograms">
                        {{ t('reservedUnavailable') }}
                      </template>
                      <template v-else-if="program.status === 'reserved' && hasCurrentProgram">
                        {{ t('reservedUnavailableBeforeStart') }}
                      </template>
                      <template v-else>{{ t('fetchProgram') }}</template>
                    </button>
                  </div>
                </template>
              </div>
            </div>
            <button
              type="button"
              class="action-icon nicolive-area-refresh"
              data-size="md"
              data-variant="filled"
              data-radius="xl"
              :aria-label="t('refresh')"
              v-tooltip.top="t('refresh')"
              :disabled="isLoadingSummary || isFetching"
              @click="refreshSummary"
            >
              <i class="icon-reload-fill" aria-hidden="true"></i>
            </button>
          </div>
          <NicoliveSnackbar class="nicolive-area-snackbar" action-size="md" />
        </template>
      </div>
    </div>
  </div>
</template>

<script lang="ts" src="./NicoliveArea.vue.ts"></script>
<style lang="less" scoped>
@import url('../../styles/index');

.root {
  display: flex;
  height: 100%;
}

.nicolive-area-toggle-button {
  .dividing-border(left);
  .dividing-border(right);

  width: 24px;
  background-color: var(--color-bg-primary);

  > i {
    display: block;
    font-size: @font-size2;
    color: var(--color-text);
    transform: rotate(90deg);
  }

  &:hover {
    > i {
      color: var(--color-text-light);
    }
  }

  &.nicolive-area--opened {
    > i {
      transform: rotate(-90deg);
    }
  }
}

.nicolive-area-container {
  display: flex;
  flex-grow: 1;
  flex-direction: column;
  align-items: center;
  width: @nicolive-area-width;
  background-color: var(--color-bg-quinary);
}

.program-area {
  display: flex;
  flex-grow: 1;
  flex-direction: column;
  justify-content: center;
  width: 100%;

  &.isCreate {
    position: relative;
    min-height: 0;
    background-color: var(--color-surface-primary);
  }
}

.nicolive-area-overview {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  gap: var(--spacing-lg);
  min-height: 0;
  padding: var(--spacing-lg) min(8%, var(--spacing-2xl)) 20px;
  overflow: auto;
  scrollbar-width: thin;
}

.nicolive-area-content {
  display: flex;
  flex: 1 0 auto;
  flex-direction: column;
  gap: var(--spacing-lg);
  justify-content: center;
}

.nicolive-area-intro {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-lg);
  align-items: center;
  margin: 0;
  font-size: var(--font-size-sm);
  font-weight: bold;
  line-height: var(--line-height-lg);
  color: var(--color-object-emphasis-medium);
  text-align: center;
  white-space: pre-line;

  i {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 80px;
    height: 80px;
    font-size: 96px;
    line-height: 1;
    color: var(--color-object-emphasis-low);
  }
}

.program-area-item {
  flex-shrink: 0;
}

.program-cards {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-lg);
}

.program-card {
  display: flex;
  flex-direction: column;
  gap: var(--spacing-lg);
  padding: var(--spacing-lg);
  outline: 1px solid var(--color-border-emphasis-low);
  outline-offset: -1px;
  background-color: var(--color-surface-tertiary);
  border-radius: var(--radius-md);
}

.program-content {
  display: flex;
  gap: var(--spacing-lg);
  align-items: center;
}

.program-thumbnail {
  position: relative;
  flex: 0 0 min(135px, 45%);
  aspect-ratio: 16 / 9;
  overflow: hidden;
  background: url('../../../media/images/nicolive-default-thumbnail.png') center / cover no-repeat;
  border-radius: var(--radius-sm);

  img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
}

.program-badges {
  position: absolute;
  top: var(--spacing-xs);
  left: var(--spacing-xs);
  display: flex;
  flex-direction: column;
  gap: var(--spacing-xs);
  align-items: flex-start;
  font-size: var(--font-size-xs);
  font-weight: bold;
  line-height: var(--line-height-xs);

  > span {
    box-sizing: border-box;
    display: flex;
    align-items: center;
    height: 18px;
    padding-inline: var(--spacing-xs);
    color: var(--color-object-emphasis-inverse);
    white-space: nowrap;
    background-color: var(--color-surface-inverse);
    border: 1px solid var(--color-border-emphasis-inverse);
    border-radius: var(--radius-xs);
  }

  .program-status {
    color: var(--color-object-emphasis-high);
    background-color: var(--fill-on-air);
    border: 0;
  }
}

.program-details {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--spacing-xs);
  min-width: 0;
}

.program-heading,
.program-time,
.program-title {
  margin: 0;
}

.program-heading,
.program-title {
  font-size: var(--font-size-sm);
  font-weight: bold;
}

.program-heading {
  margin-bottom: calc(-1 * var(--spacing-sm));
  color: var(--color-object-emphasis-medium);
}

.program-time {
  font-size: var(--font-size-xs);
  font-variant-numeric: tabular-nums;
  color: var(--color-object-emphasis-medium);
}

.program-title {
  display: -webkit-box;
  overflow: hidden;
  -webkit-line-clamp: 3;
  line-height: var(--line-height-md);
  color: var(--color-object-emphasis-high);
  overflow-wrap: anywhere;
  -webkit-box-orient: vertical;
}

.program-action {
  --color-base: var(--color-surface-accent-primary);
  --color-text: var(--color-object-emphasis-inverse);

  font-weight: bold;

  &[data-variant='light'] {
    --color-text: var(--color-base);
  }

  &:disabled {
    --color-bg: color-mix(in srgb, var(--color-object-emphasis-high) 5%, transparent);
    --color-text: var(--color-object-emphasis-low);

    opacity: 1;
  }
}

.program-action--live {
  --color-base: var(--fill-on-air);
  --color-text: var(--color-object-emphasis-high);
}

.program-action--reserved-unavailable:disabled {
  --color-bg: var(--gray-900);
  --color-text: var(--color-object-emphasis-high);

  opacity: var(--opacity-disabled);
}

.nicolive-area-refresh {
  --color-base: var(--color-surface-accent-tertiary);

  flex-shrink: 0;
  align-self: center;
}

.nicolive-area-snackbar {
  right: var(--spacing-sm);
  bottom: var(--spacing-sm);
  left: var(--spacing-sm);

  :deep(.snackbar-message) {
    font-size: var(--font-size-sm);
  }

  :deep(.snackbar-action) {
    --color-base: var(--color-object-accent-primary);
  }
}

.comment-area {
  flex-grow: 1;
  flex-basis: 0;
}

.devider {
  display: flex;
  align-items: center;
  margin: 16px 0;

  .devider-label {
    padding: 0 8px;
    font-size: @font-size2;
    color: var(--color-text-dark);
  }

  &::before,
  &::after {
    flex-grow: 1;
    height: 1px;
    content: '';
    background-color: var(--color-text-dark);
  }
}

.footer {
  .dividing-border();

  position: relative;
  display: flex;
  flex: 0 0 auto;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  max-width: none;
  height: 32px;
  padding: 0 16px;
  background-color: var(--color-bg-secondary);
}
</style>
