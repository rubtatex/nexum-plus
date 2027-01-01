<script setup lang="ts">
import type { BlueprintChanges, BlueprintDetails } from '@nexumplus/core/api-types';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { around, diffLines } from '../../blueprints/diff.ts';
import { useAction } from '../../composables/action.ts';
import { useBlueprintsStore } from '../../stores/blueprints.ts';
import { useSessionStore } from '../../stores/session.ts';
import AppDialog from '../AppDialog.vue';
import BlueprintProblems from './BlueprintProblems.vue';

/** What another version of a blueprint changes, and in which automations, before it takes its place. */
const props = defineProps<{
  blueprint: BlueprintDetails;
  /** The other version. Without it, what is now at the address of the blueprint. */
  text?: string | undefined;
}>();
const emit = defineEmits<{ saved: [blueprint: BlueprintDetails] }>();
const open = defineModel<boolean>({ required: true });

const { t } = useI18n();
const { api } = useSessionStore();
const blueprints = useBlueprintsStore();
const { busy, error, run } = useAction();

const changes = shallowRef<BlueprintChanges>();
let asked = 0;
async function compare(): Promise<void> {
  const request = (asked += 1);
  changes.value = undefined;
  await run(async () => {
    const found = await api.blueprints.compare(props.blueprint.id, props.text);
    if (request === asked) changes.value = found;
  });
}
watch(
  open,
  (isOpen) => {
    asked += 1;
    if (isOpen) void compare();
  },
  { immediate: true },
);

const lines = computed(() => (changes.value ? around(diffLines(props.blueprint.text, changes.value.text)) : []));
const SIGNS = { same: ' ', added: '+', removed: '-' };
const inputNames = computed(() => new Map([...props.blueprint.inputs, ...(changes.value?.blueprint?.inputs ?? [])].map(({ key, name }) => [key, name])));
const inputs = computed(() => {
  if (!changes.value) return [];
  return (['added', 'removed', 'changed'] as const)
    .map((what) => ({ what, names: changes.value!.inputs[what].map((key) => inputNames.value.get(key) ?? key).join(', ') }))
    .filter(({ names: found }) => found !== '');
});

async function save(): Promise<void> {
  const { revision, hash } = changes.value!;
  await run(async () => {
    const saved = await api.blueprints.update(props.blueprint.id, props.text === undefined ? { revision, hash } : { revision, text: props.text });
    void blueprints.load();
    open.value = false;
    emit('saved', saved);
  });
}
</script>

<template>
  <AppDialog v-model="open" :title="t('blueprints.changesOf', { name: blueprint.name })" persistent>
    <v-progress-linear v-if="busy && !changes" indeterminate color="primary" :aria-label="t('blueprints.comparing')" />
    <p v-if="changes?.same" class="ma-0">{{ t('blueprints.same') }}</p>
    <template v-else-if="changes">
      <BlueprintProblems :problems="changes.problems" />
      <div class="diff" tabindex="0" role="group" :aria-label="t('blueprints.text')">
        <div v-for="(line, index) in lines" :key="index" class="line" :class="line && `line--${line.kind}`">{{ line ? `${SIGNS[line.kind]} ${line.text}` : '…' }}</div>
      </div>
      <dl v-if="inputs.length > 0" class="facts">
        <div v-for="{ what, names } in inputs" :key="what">
          <dt class="muted">{{ t(`blueprints.inputChanges.${what}`) }}</dt>
          <dd>{{ names }}</dd>
        </div>
      </dl>
      <section v-if="changes.automations.length > 0">
        <h3 class="muted heading">{{ t('blueprints.saves') }}</h3>
        <ul class="users">
          <li v-for="automation in changes.automations" :key="automation.id">
            <strong>{{ automation.name }}</strong>
            <span v-if="automation.changesOwner" class="muted">{{ t('automations.afterSave') }}</span>
            <span v-if="automation.running" class="text-warning font-weight-bold">{{ t('automations.stopsOnSave') }}</span>
            <template v-if="!automation.valid">
              <span class="text-warning font-weight-bold">{{ t('blueprints.willNotStart') }}</span>
              <BlueprintProblems :problems="automation.problems.filter(({ severity }) => severity === 'error')" :inputs="inputNames" />
            </template>
          </li>
        </ul>
      </section>
    </template>
    <v-alert v-if="error" type="error" :text="error" />
    <template #actions>
      <v-btn @click="open = false">{{ t(changes?.same ? 'common.close' : 'common.cancel') }}</v-btn>
      <v-btn v-if="error" :disabled="busy" @click="compare">{{ t('common.retry') }}</v-btn>
      <v-btn v-if="changes && !changes.same" color="primary" :loading="busy" :disabled="!changes.valid" @click="save">
        {{ t(text === undefined ? 'blueprints.update' : 'common.save') }}
      </v-btn>
    </template>
  </AppDialog>
</template>

<style scoped>
.diff {
  flex: none;
  max-height: 40vh;
  overflow: auto;
  border: 1px solid rgb(var(--v-theme-outline));
  border-radius: 12px;
  font: 13px/20px ui-monospace, Consolas, Menlo, monospace;
  white-space: pre;
}

.line {
  width: max-content;
  min-width: 100%;
  padding: 0 10px;
}

.line--added {
  background: rgb(var(--v-theme-accent), 0.16);
}

.line--removed {
  background: rgb(var(--v-theme-error), 0.14);
}

.facts {
  margin: 0;
}

.facts > div {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
}

dd {
  min-width: 0;
  margin: 0;
}

.heading {
  margin: 0 0 8px;
  font-size: 14px;
  font-weight: 400;
}

.users {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.users > li {
  display: grid;
  gap: 2px;
}
</style>
