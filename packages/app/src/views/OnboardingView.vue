<script setup lang="ts">
import { reactive, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import LanguageChoice from '../components/LanguageChoice.vue';
import LabeledField from '../components/LabeledField.vue';
import SignedOutLayout from '../components/SignedOutLayout.vue';
import { useAction } from '../composables/action.ts';
import { useRules } from '../composables/rules.ts';
import { useSessionStore } from '../stores/session.ts';

const { t } = useI18n();
const router = useRouter();
const session = useSessionStore();
const rules = useRules();
const { busy, error, run } = useAction();

const step = ref<'language' | 'administrator'>('language');
const form = reactive({ username: '', password: '', confirmation: '' });
const valid = ref(false);

async function submit(): Promise<void> {
  if (!valid.value) return;
  const done = await run(() =>
    session.completeOnboarding({ username: form.username, password: form.password }),
  );
  if (done) await router.replace({ name: 'setup' });
}
</script>

<template>
  <SignedOutLayout v-if="step === 'language'" :title="t('preferences.language')" :step="1" hide-language>
    <LanguageChoice />
    <v-btn color="primary" block @click="step = 'administrator'">{{ t('common.continue') }}</v-btn>
  </SignedOutLayout>
  <SignedOutLayout v-else :title="t('onboarding.title')" :step="2">
    <v-form v-model="valid" @submit.prevent="submit">
      <LabeledField v-slot="{ id }" :label="t('fields.username')">
        <v-text-field
          :id="id"
          v-model="form.username"
          :rules="[rules.username]"
          maxlength="32"
          autocomplete="username"
          autocapitalize="none"
          autofocus
        />
      </LabeledField>
      <LabeledField v-slot="{ id }" :label="t('fields.password')">
        <v-text-field
          :id="id"
          v-model="form.password"
          :rules="[rules.newPassword]"
          type="password"
          autocomplete="new-password"
        />
      </LabeledField>
      <LabeledField v-slot="{ id }" :label="t('fields.confirmPassword')">
        <v-text-field
          :id="id"
          v-model="form.confirmation"
          :rules="[rules.sameAs(() => form.password)]"
          type="password"
          autocomplete="new-password"
        />
      </LabeledField>
      <v-alert v-if="error" type="error" class="mb-4" :text="error" />
      <v-btn type="submit" color="primary" block :loading="busy">{{ t('onboarding.submit') }}</v-btn>
    </v-form>
  </SignedOutLayout>
</template>
