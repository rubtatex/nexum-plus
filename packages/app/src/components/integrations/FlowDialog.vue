<script setup lang="ts">
import type { Entry, FormField } from '@nexumplus/core/api-types';
import { computed, onScopeDispose, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAction } from '../../composables/action.ts';
import { useIntegrationErrorText } from '../../composables/integration-error.ts';
import { useConfigFlow, type FormError } from '../../integrations/config-flow.ts';
import { translateForm } from '../../integrations/translate.ts';
import { useSessionStore } from '../../stores/session.ts';
import { useTranslationsStore } from '../../stores/translations.ts';
import AppDialog from '../AppDialog.vue';
import LabeledField from '../LabeledField.vue';

/** Runs the configuration of an integration. The title, the labels and most messages are its own. */
const props = defineProps<{
  integration: { id: string; name: string } | undefined;
  /** The discovered item to start from. */
  discovered?: string | undefined;
}>();
const emit = defineEmits<{ created: [entry: Entry] }>();
const open = defineModel<boolean>({ required: true });

const { t, te } = useI18n();
const { api } = useSessionStore();
const translations = useTranslationsStore();
const integrationId = computed(() => props.integration?.id ?? '');
const translator = computed(() => translations.of(integrationId.value));
const {
  flow,
  form: received,
  values,
  errorsByField,
  formErrors,
  start,
  submit,
  cancel,
} = useConfigFlow(api, (text) => translator.value.text(text));
const form = computed(() => received.value && translateForm(received.value, translator.value));
const integrationErrorText = useIntegrationErrorText();
const { busy, error, run } = useAction();
/** An earlier request may still be running when the dialog is opened again. */
const starting = ref(false);

watch(open, async (isOpen) => {
  if (!isOpen) {
    cancel();
    return;
  }
  const { integration, discovered } = props;
  if (!integration) return;
  starting.value = true;
  await run(() => start(integration.id, discovered));
  starting.value = false;
});
onScopeDispose(cancel);

const title = computed(() => form.value?.title ?? props.integration?.name ?? '');
const aborted = computed(() => (flow.value?.type === 'aborted' ? flow.value : undefined));

async function next(): Promise<void> {
  await run(submit);
  if (flow.value?.type !== 'created') return;
  const { entry } = flow.value;
  open.value = false;
  emit('created', entry);
}

/** The codes of the server have their words here; those of the integration come with their own message. */
function messageOf({ code, message, field: key }: FormError): string {
  const field = form.value?.fields.find((other) => other.key === key);
  if (code === 'out_of_range' && field?.type === 'number') return rangeText(field);
  const name = `fieldErrors.${code}`;
  if (!te(name)) return integrationErrorText(integrationId.value, { code, message });
  return t(name, {
    min: field?.type === 'text' ? (field.minLength ?? 0) : 0,
    max: field?.type === 'text' || field?.type === 'password' ? (field.maxLength ?? 1024) : 0,
    step: field?.type === 'number' ? (field.step ?? 1) : 1,
  });
}

function rangeText({ min, max }: Extract<FormField, { type: 'number' }>): string {
  if (min === undefined) return t('rules.atMost', { max: max ?? 0 });
  if (max === undefined) return t('rules.atLeast', { min });
  return t('rules.range', { min, max });
}

function errorsOf(key: string): string[] {
  const found = errorsByField.value.get(key);
  return found ? [messageOf(found)] : [];
}

function abortText({ reason, message }: { reason: string; message: string }): string {
  const text = integrationErrorText(integrationId.value, { code: reason, message });
  return text === message && te(`errors.${reason}`) ? t(`errors.${reason}`) : text;
}
</script>

<template>
  <AppDialog v-model="open" :title="title" persistent @after-leave="error = undefined">
    <v-progress-linear v-if="starting && !error" indeterminate color="primary" />
    <v-alert v-if="aborted" type="warning" :text="abortText(aborted)" />
    <v-form v-if="form" id="config-flow" :key="form.step" @submit.prevent="next">
      <p v-if="form.description" class="mt-0 text-secondary">{{ form.description }}</p>
      <template v-for="(field, index) in form.fields" :key="field.key">
        <div v-if="field.type === 'boolean'" class="switch">
          <v-switch
            v-model="values[field.key]"
            :label="field.label"
            :hint="field.description"
            :persistent-hint="field.description !== undefined"
            :error-messages="errorsOf(field.key)"
            :readonly="busy"
            color="primary"
            hide-details="auto"
          />
        </div>
        <LabeledField v-else v-slot="{ id }" :label="field.label">
          <v-select
            v-if="field.type === 'choice'"
            :id="id"
            v-model="values[field.key]"
            :items="field.options"
            item-title="label"
            :clearable="field.required === false"
            :hint="field.description"
            :persistent-hint="field.description !== undefined"
            :error-messages="errorsOf(field.key)"
            :readonly="busy"
          />
          <v-text-field
            v-else
            :id="id"
            v-model="values[field.key]"
            :type="field.type"
            :step="field.type === 'number' ? 'any' : undefined"
            :suffix="field.type === 'number' ? field.unit : undefined"
            :maxlength="field.type === 'number' ? undefined : field.maxLength"
            :hint="field.description"
            :persistent-hint="field.description !== undefined"
            :error-messages="errorsOf(field.key)"
            :readonly="busy"
            :autofocus="index === 0"
            :autocomplete="field.type === 'password' ? 'new-password' : 'off'"
          />
        </LabeledField>
      </template>
    </v-form>
    <v-alert v-for="problem in formErrors" :key="problem.code" type="error" :text="messageOf(problem)" />
    <v-alert v-if="error" type="error" :text="error" />
    <template #actions>
      <v-btn @click="open = false">{{ form ? t('common.cancel') : t('common.close') }}</v-btn>
      <v-btn v-if="form" type="submit" form="config-flow" color="primary" :loading="busy">
        {{ t('common.continue') }}
      </v-btn>
    </template>
  </AppDialog>
</template>

<style scoped>
.switch {
  margin-bottom: 12px;
}
</style>
