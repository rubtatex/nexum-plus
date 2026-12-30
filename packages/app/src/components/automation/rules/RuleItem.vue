<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../../brand/icons.ts';
import { useProblemsAt, useRuleEditor } from '../../../composables/rule-editor.ts';
import ProblemLine from '../ProblemLine.vue';

/**
 * A trigger, a condition, an action or a branch: a line that says it, and its fields once opened. What it contains
 * is always there, in the slot `inner`.
 */
const props = defineProps<{ path: string; icon: string; title: string; details?: readonly string[] }>();
defineSlots<{ default?: () => unknown; inner?: () => unknown }>();

const { t } = useI18n();
const rules = useRuleEditor();
const isOpen = computed(() => rules.open === props.path);
const problems = useProblemsAt(() => props.path);
</script>

<template>
  <li class="item" :class="{ 'item--open': isOpen }" :data-path="path">
    <button type="button" class="head" :aria-expanded="isOpen" @click="rules.toggle(path)">
      <v-icon :icon="icon" size="18" class="icon" />
      <span class="text">
        <strong>{{ title }}</strong>
        <span v-if="details && details.length > 0" class="muted details">
          <span v-for="(detail, index) in details" :key="index">{{ detail }}</span>
        </span>
      </span>
      <v-icon :icon="icons.unfold" size="14" class="muted" :class="{ turned: isOpen }" />
    </button>
    <div v-if="problems.length > 0" class="problems">
      <ProblemLine v-for="({ severity, text, detail }, index) in problems" :key="index" :severity="severity" :text="text" :detail="detail" />
    </div>
    <div v-if="isOpen" class="body">
      <slot />
      <div class="tools" role="group" :aria-label="t('editor.actionsFor', { name: title })">
        <v-btn :icon="icons.up" :aria-label="t('editor.moveUp')" :disabled="rules.locked || !rules.canMove(path, -1)" data-move="-1" color="raised" size="44" @click="rules.move(path, -1)" />
        <v-btn :icon="icons.down" :aria-label="t('editor.moveDown')" :disabled="rules.locked || !rules.canMove(path, 1)" data-move="1" color="raised" size="44" @click="rules.move(path, 1)" />
        <v-btn :icon="icons.copy" :aria-label="t('editor.copy')" :disabled="rules.locked" color="raised" size="44" @click="rules.duplicate(path)" />
        <v-btn :icon="icons.delete" :aria-label="t('editor.remove')" :disabled="rules.locked" color="raised" size="44" class="ml-auto" @click="rules.remove(path)" />
      </div>
    </div>
    <div v-if="$slots.inner" class="inner"><slot name="inner" /></div>
  </li>
</template>

<style scoped>
.item {
  border: 1px solid rgb(var(--v-theme-outline));
  border-radius: 12px;
  background: rgb(var(--v-theme-surface));
  scroll-margin: 100px;
}

.item--open {
  border-color: rgb(var(--v-theme-accent));
}

.head {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 52px;
  padding: 8px 14px;
  border: 0;
  border-radius: 12px;
  background: none;
  color: inherit;
  text-align: left;
}

.icon {
  flex: none;
  width: 20px;
}

.turned {
  transform: rotate(180deg);
}

.text {
  display: grid;
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.details {
  display: flex;
  flex-wrap: wrap;
  gap: 0 12px;
}

.problems {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 0 14px 10px;
}

.body {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 4px 14px 14px;
}

.tools {
  display: flex;
  gap: 8px;
}

.inner {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0 0 10px 14px;
  padding: 0 8px 0 10px;
  border-left: 2px solid rgb(var(--v-theme-outline));
}

/* Every level counts on a phone. */
@media (width < 840px) {
  .inner {
    margin-left: 6px;
    padding: 0 4px 0 6px;
  }

  .body {
    padding-inline: 10px;
  }
}
</style>
