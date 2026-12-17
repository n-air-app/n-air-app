<template>
  <div
    v-if="snackbar"
    class="snackbar"
    @mouseenter="hovered = true"
    @mouseleave="onMouseLeave"
  >
    <span class="snackbar-message" role="status">{{ snackbar.message }}</span>
    <button
      v-if="snackbar.action"
      type="button"
      class="basic-button snackbar-action"
      :data-size="actionSize"
      data-variant="sabtle"
      data-color="primary"
      data-radius="sm"
      @click="runAction"
    >
      {{ snackbar.action.label }}
    </button>
    <button
      type="button"
      class="action-icon"
      data-size="md"
      data-variant="sabtle"
      data-radius="sm"
      data-color="secondary"
      :aria-label="closeLabel"
      @click="close"
    >
      <i class="icon-close" aria-hidden="true"></i>
    </button>
  </div>
</template>

<script lang="ts" src="./NicoliveSnackbar.vue.ts"></script>

<style lang="less" scoped>
@import url('../../styles/index');

.snackbar {
  .snackbar-styling();

  position: absolute;
}

.snackbar-action {
  flex-shrink: 0;
}

.snackbar .action-icon {
  flex-shrink: 0;
}
</style>
