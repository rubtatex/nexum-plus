<script setup lang="ts">
import { reactive, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import LabeledField from '../components/LabeledField.vue';
import SignedOutLayout from '../components/SignedOutLayout.vue';
import { useAction, useErrorText } from '../composables/action.ts';
import { useRules } from '../composables/rules.ts';
import { pageAfterLogin } from '../router/index.ts';
import { useSessionStore } from '../stores/session.ts';

const { t } = useI18n();
const router = useRouter();
const session = useSessionStore();
const rules = useRules();
const { busy, error, run } = useAction();
const errorText = useErrorText();

const form = reactive({ username: '', password: '' });
const valid = ref(false);

async function submit(): Promise<void> {
  if (!valid.value) return;
  const destination = pageAfterLogin();
  if (await run(() => session.signIn(form))) await router.replace(destination);
}
</script>

<template>
  <SignedOutLayout :title="t('login.title')">
    <v-alert
      v-if="session.endedBy && !error"
      type="warning"
      class="mb-4"
      :text="errorText({ code: session.endedBy, message: '', refusal: undefined })"
    />
    <v-form v-model="valid" @submit.prevent="submit">
      <LabeledField v-slot="{ id }" :label="t('fields.username')">
        <v-text-field
          :id="id"
          v-model="form.username"
          :rules="[rules.required]"
          maxlength="64"
          autocomplete="username"
          autocapitalize="none"
          autofocus
        />
      </LabeledField>
      <LabeledField v-slot="{ id }" :label="t('fields.password')">
        <v-text-field
          :id="id"
          v-model="form.password"
          :rules="[rules.required]"
          type="password"
          autocomplete="current-password"
        />
      </LabeledField>
      <v-alert v-if="error" type="error" class="mb-4" :text="error" />
      <v-btn type="submit" color="primary" block :loading="busy">{{ t('login.submit') }}</v-btn>
    </v-form>
  </SignedOutLayout>
</template>
