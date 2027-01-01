<script setup lang="ts">
import type { AudioClient } from '@nexumplus/core/api-types';
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAction } from '../../composables/action.ts';
import { useRules } from '../../composables/rules.ts';
import { useSessionStore } from '../../stores/session.ts';
import AppDialog from '../AppDialog.vue';
import LabeledField from '../LabeledField.vue';

/** Give it a key: it starts from the name it is opened with. */
const props = defineProps<{ client: AudioClient }>();
const open = defineModel<boolean>({ required: true });
const emit = defineEmits<{ saved: [] }>();

const { t } = useI18n();
const rules = useRules();
const { api } = useSessionStore();
const name = ref(props.client.name);
const valid = ref(false);
const { busy, error, run } = useAction();

async function save(): Promise<void> {
  if (!valid.value) return;
  const done = await run(async () => void (await api.audio.renameClient(props.client.id, { name: name.value.trim() })));
  if (!done) return;
  emit('saved');
  open.value = false;
}
</script>

<template>
  <AppDialog v-model="open" :title="client.name" :persistent="busy">
    <v-form id="client" v-model="valid" @submit.prevent="save">
      <LabeledField v-slot="{ id }" :label="t('fields.name')">
        <v-text-field :id="id" v-model="name" :rules="[rules.required]" maxlength="64" autocomplete="off" autofocus />
      </LabeledField>
    </v-form>
    <v-alert v-if="error" type="error" :text="error" />
    <template #actions>
      <v-btn :disabled="busy" @click="open = false">{{ t('common.cancel') }}</v-btn>
      <v-btn type="submit" form="client" color="primary" :loading="busy">{{ t('common.save') }}</v-btn>
    </template>
  </AppDialog>
</template>
