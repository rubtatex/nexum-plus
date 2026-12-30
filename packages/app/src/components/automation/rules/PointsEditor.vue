<script setup lang="ts">
import type { Capability } from '@nexumplus/core/api-types';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { insert, isFields, read, remove, write } from '../../../automations/content.ts';
import { parseDuration } from '../../../automations/duration.ts';
import { companionsOf, curveOf, nextPoint, setCompanion } from '../../../automations/points.ts';
import { icons } from '../../../brand/icons.ts';
import { isNumeric } from '../../../devices/capabilities.ts';
import { useRuleEditor } from '../../../composables/rule-editor.ts';
import { useRuleText } from '../../../composables/rule-text.ts';
import CheckItem from '../../CheckItem.vue';
import DurationInput from './DurationInput.vue';
import NumberInput from './NumberInput.vue';
import ProblemsAt from './ProblemsAt.vue';

/** The points of a pattern: when, how much, and what goes along with it where the device can. */
const props = defineProps<{ path: string; capability: Capability | undefined }>();

const { t } = useI18n();
const rules = useRuleEditor();
const say = useRuleText();

const action = computed(() => {
  const value = read(rules.content, props.path);
  return isFields(value) ? value : {};
});
const list = computed(() => `${props.path}/points`);
const points = computed(() => (Array.isArray(action.value.points) ? (action.value.points as unknown[]) : []));

/** A thousand rows at once would be slow to draw. */
const PAGE = 40;
const count = ref(PAGE);
const shown = computed(() => points.value.slice(0, count.value).map((point) => (isFields(point) ? point : {})));

const numeric = computed(() => (props.capability && isNumeric(props.capability) ? props.capability : undefined));
const device = computed(() => String(action.value.play).split('.')[0]!);
const companions = computed(() =>
  companionsOf(points.value, props.capability).map((key) => {
    const capability = say.capabilityOf(`${device.value}.${key}`);
    return { key, name: capability?.name ?? key, capability: capability && isNumeric(capability) ? capability : undefined };
  }),
);
const used = computed(() => new Set(points.value.flatMap((point) => (isFields(point) && isFields(point.with) ? Object.keys(point.with) : []))));
const usedCompanions = computed(() => companions.value.filter(({ key }) => used.value.has(key)));

const curve = computed(() => curveOf(points.value, action.value.interpolation === 'step', parseDuration(action.value.lasts)));

function add(): void {
  count.value = Math.max(count.value, points.value.length + 1);
  rules.replace(insert(rules.content, list.value, points.value.length, nextPoint(points.value)));
}
function toggle(key: string, isUsed: boolean, start: number): void {
  rules.replace(write(rules.content, list.value, setCompanion(points.value, key, isUsed ? start : undefined)));
}
</script>

<template>
  <div class="points" role="group" :aria-label="t('editor.points')">
    <span class="muted">{{ t('editor.points') }}</span>
    <svg v-if="curve" viewBox="0 0 100 100" preserveAspectRatio="none" class="curve" aria-hidden="true">
      <polyline :points="curve" fill="none" vector-effect="non-scaling-stroke" />
    </svg>
    <ProblemsAt :path="list" />
    <CheckItem
      v-for="{ key, name, capability: other } in companions"
      :key="key"
      :model-value="used.has(key)"
      :label="t('editor.along', { name })"
      :disabled="rules.locked"
      @update:model-value="(isUsed) => toggle(key, isUsed, other?.min ?? 0)"
    />
    <ol class="list">
      <li v-for="(point, index) in shown" :key="index" class="point" :aria-label="t('editor.point', { number: index + 1 })">
        <div class="fields">
          <DurationInput
            :model-value="point.at"
            :label="t('editor.pointAt')"
            @update:model-value="(at) => rules.set(`${list}/${index}/at`, at)"
          />
          <NumberInput
            :model-value="point.value"
            :label="t('editor.value')"
            :min="numeric?.min"
            :max="numeric?.max"
            :suffix="numeric?.unit"
            @update:model-value="(value) => rules.set(`${list}/${index}/value`, value)"
          />
          <NumberInput
            v-for="{ key, name, capability: other } in usedCompanions"
            :key="key"
            :model-value="read(point, `/with/${key}`)"
            :label="name"
            :min="other?.min"
            :max="other?.max"
            :suffix="other?.unit"
            @update:model-value="(value) => rules.set(`${list}/${index}/with/${key}`, value)"
          />
        </div>
        <v-btn
          icon="$close"
          :aria-label="t('editor.removeOf', { name: t('editor.point', { number: index + 1 }) })"
          :disabled="rules.locked"
          color="raised"
          size="44"
          @click="rules.replace(remove(rules.content, `${list}/${index}`))"
        />
        <ProblemsAt :path="`${list}/${index}`" />
      </li>
    </ol>
    <div class="more">
      <v-btn v-if="points.length > count" color="raised" @click="count += PAGE">{{ t('editor.morePoints', points.length - count) }}</v-btn>
      <v-btn :prepend-icon="icons.add" :disabled="rules.locked" color="raised" @click="add">{{ t('editor.addPoint') }}</v-btn>
    </div>
  </div>
</template>

<style scoped>
.points {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.curve {
  width: 100%;
  height: 72px;
  border-radius: 8px;
  background: rgb(var(--v-theme-raised));
  stroke: rgb(var(--v-theme-accent));
  stroke-width: 2;
}

.list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.point {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 8px;
}

.fields {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.more {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
