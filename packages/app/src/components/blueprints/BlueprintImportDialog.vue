<script setup lang="ts">
import { AUTOMATION_LIMITS, BLUEPRINT_LIMITS } from '@nexumplus/core/api-limits';
import type { BlueprintPreview } from '@nexumplus/core/api-types';
import { computed, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { NotText, readTextFile } from '../../blueprints/files.ts';
import { icons } from '../../brand/icons.ts';
import { useAction } from '../../composables/action.ts';
import { useBlueprintsStore } from '../../stores/blueprints.ts';
import { useSessionStore } from '../../stores/session.ts';
import AppDialog from '../AppDialog.vue';
import LabeledField from '../LabeledField.vue';
import BlueprintFacts from './BlueprintFacts.vue';
import BlueprintProblems from './BlueprintProblems.vue';
import BlueprintText from './BlueprintText.vue';

/** Takes a blueprint made by someone: reads it, shows it, and keeps it once confirmed. */
const open = defineModel<boolean>({ required: true });

const WAYS = { address: icons.repository, file: icons.file, text: icons.script };
type Way = keyof typeof WAYS;

const { t } = useI18n();
const router = useRouter();
const { api } = useSessionStore();
const blueprints = useBlueprintsStore();
const { busy, error, run } = useAction();

const way = ref<Way>('address');
const address = ref('');
const text = ref('');
const file = shallowRef<File | null>(null);
const preview = shallowRef<BlueprintPreview>();
/** An answer that comes once the dialog was closed is about nothing. */
let opened = 0;

watch(open, (isOpen) => {
  opened += 1;
  if (!isOpen) return;
  way.value = 'address';
  address.value = text.value = '';
  file.value = null;
  preview.value = error.value = undefined;
});
watch([way, address, text, file], () => (error.value = undefined));

const isFilled = computed(() => ({ address: address.value.trim() !== '', text: text.value.trim() !== '', file: file.value !== null })[way.value]);

async function look(): Promise<void> {
  if (!isFilled.value) return;
  const asked = opened;
  try {
    await run(async () => {
      const body = way.value === 'address' ? { address: address.value.trim() } : { text: way.value === 'text' ? text.value : await readTextFile(file.value!, AUTOMATION_LIMITS.textBytes) };
      const found = await api.blueprints.preview(body);
      if (asked === opened) preview.value = found;
    });
  } catch (caught) {
    if (!(caught instanceof NotText)) throw caught;
    error.value = caught.message === 'not_a_text' ? t('errors.not_a_text') : t('errors.text_too_long');
  }
}

async function keep(): Promise<void> {
  const shown = preview.value!;
  await run(async () => {
    const { id } = await (shown.source === null ? api.blueprints.create(shown.text) : api.blueprints.import(shown.source, shown.hash));
    void blueprints.load();
    open.value = false;
    await router.push({ name: 'blueprint', params: { id } });
  });
}
</script>

<template>
  <AppDialog v-model="open" :title="preview?.blueprint?.name ?? t('blueprints.import')" persistent>
    <v-form v-if="!preview" id="blueprint-import" class="form" @submit.prevent="look">
      <div class="ways" role="group" :aria-label="t('blueprints.source')">
        <v-btn
          v-for="(icon, value) in WAYS"
          :key="value"
          :prepend-icon="icon"
          :color="way === value ? 'selected' : 'raised'"
          :class="{ 'text-accent': way === value }"
          :aria-pressed="way === value"
          :disabled="busy"
          @click="way = value"
        >
          {{ t(`blueprints.ways.${value}`) }}
        </v-btn>
      </div>
      <LabeledField v-if="way === 'address'" v-slot="{ id }" :label="t('blueprints.address')">
        <v-text-field
          :id="id"
          v-model="address"
          placeholder="https://github.com/…"
          :readonly="busy"
          :maxlength="BLUEPRINT_LIMITS.addressLength"
          autocomplete="off"
          autocapitalize="off"
          spellcheck="false"
          hide-details
        />
      </LabeledField>
      <LabeledField v-else-if="way === 'file'" v-slot="{ id }" :label="t('blueprints.ways.file')">
        <v-file-input :id="id" v-model="file" accept=".yaml,.yml,.txt" prepend-icon="" :disabled="busy" hide-details />
      </LabeledField>
      <LabeledField v-else v-slot="{ id }" :label="t('blueprints.text')">
        <v-textarea :id="id" v-model="text" :readonly="busy" rows="10" spellcheck="false" autocapitalize="off" autocomplete="off" hide-details class="pasted" />
      </LabeledField>
    </v-form>
    <template v-else>
      <BlueprintFacts v-if="preview.blueprint" :blueprint="preview.blueprint" :source="preview.source" />
      <BlueprintProblems :problems="preview.problems" />
      <BlueprintText :text="preview.text" file-name="blueprint.yaml" />
    </template>
    <v-alert v-if="error" type="error" :text="error" />
    <template #actions>
      <v-btn v-if="preview" :disabled="busy" @click="preview = undefined">{{ t('blueprints.back') }}</v-btn>
      <v-btn @click="open = false">{{ t('common.cancel') }}</v-btn>
      <v-btn v-if="preview" color="primary" :loading="busy" :disabled="!preview.valid" @click="keep">{{ t('blueprints.import') }}</v-btn>
      <v-btn v-else type="submit" form="blueprint-import" color="primary" :loading="busy" :disabled="!isFilled">{{ t('common.continue') }}</v-btn>
    </template>
  </AppDialog>
</template>

<style scoped>
.form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.ways {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.pasted :deep(textarea) {
  font-family: ui-monospace, Consolas, Menlo, monospace;
  white-space: pre;
}
</style>
