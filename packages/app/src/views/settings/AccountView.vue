<script setup lang="ts">
import type { AccessToken } from '@nexumplus/core/api-types';
import { nextTick, reactive, ref, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { VForm } from 'vuetify/components';
import { icons } from '../../brand/icons.ts';
import TokenDialog from '../../components/access/TokenDialog.vue';
import TokenText from '../../components/access/TokenText.vue';
import BrowserSound from '../../components/audio/BrowserSound.vue';
import ConfirmDialog from '../../components/ConfirmDialog.vue';
import LabeledField from '../../components/LabeledField.vue';
import MoreMenu from '../../components/MoreMenu.vue';
import { useAction } from '../../composables/action.ts';
import { useRules } from '../../composables/rules.ts';
import { useSessionStore } from '../../stores/session.ts';

const { t } = useI18n();
const rules = useRules();
const session = useSessionStore();

const passwordForm = useTemplateRef<VForm>('passwordForm');
const password = reactive({ current: '', next: '', confirmation: '' });
const passwordValid = ref(false);
const passwordChanged = ref(false);
const change = useAction();

async function changePassword(): Promise<void> {
  if (!passwordValid.value) return;
  passwordChanged.value = false;
  const done = await change.run(() =>
    session.api.auth.changePassword({ currentPassword: password.current, newPassword: password.next }),
  );
  if (!done) return;
  Object.assign(password, { current: '', next: '', confirmation: '' });
  await nextTick();
  passwordForm.value?.resetValidation();
  passwordChanged.value = true;
}

const tokens = ref<AccessToken[]>([]);
const reading = useAction();
const load = () =>
  reading.run(async () => {
    tokens.value = await session.api.tokens.list();
  });
// A token never gives more than its owner holds.
watch(() => [session.permissions, session.restrictions, session.expiresAt], load, { immediate: true });

const editing = ref(false);
const revoking = ref(false);
const target = ref<AccessToken>();

function edit(token?: AccessToken): void {
  target.value = token;
  editing.value = true;
}

function askToRevoke(token: AccessToken): void {
  target.value = token;
  revoking.value = true;
}

async function revokeTarget(): Promise<void> {
  const id = target.value?.id;
  if (!id) return;
  await session.api.tokens.revoke(id);
  tokens.value = tokens.value.filter((token) => token.id !== id);
}
</script>

<template>
  <v-card class="card mb-4">
    <h2 class="card-title">{{ t('account.passwordTitle') }}</h2>
    <v-form ref="passwordForm" v-model="passwordValid" class="fields" @submit.prevent="changePassword">
      <!-- Lets password managers know which account this is. -->
      <input type="text" :value="session.user?.username" autocomplete="username" hidden />
      <LabeledField v-slot="{ id }" :label="t('fields.currentPassword')">
        <v-text-field
          :id="id"
          v-model="password.current"
          :rules="[rules.required]"
          type="password"
          autocomplete="current-password"
        />
      </LabeledField>
      <LabeledField v-slot="{ id }" :label="t('fields.newPassword')">
        <v-text-field
          :id="id"
          v-model="password.next"
          :rules="[rules.newPassword]"
          type="password"
          autocomplete="new-password"
        />
      </LabeledField>
      <LabeledField v-slot="{ id }" :label="t('fields.confirmPassword')">
        <v-text-field
          :id="id"
          v-model="password.confirmation"
          :rules="[rules.sameAs(() => password.next)]"
          type="password"
          autocomplete="new-password"
        />
      </LabeledField>
      <v-alert v-if="change.error.value" type="error" class="mb-4" :text="change.error.value" />
      <v-alert v-if="passwordChanged" type="success" class="mb-4" :text="t('account.passwordChanged')" />
      <v-btn type="submit" color="primary" :loading="change.busy.value">{{ t('account.changePassword') }}</v-btn>
    </v-form>
  </v-card>

  <BrowserSound class="mb-4" />

  <v-card class="card">
    <div class="d-flex align-center justify-space-between flex-wrap ga-3">
      <h2 class="card-title">{{ t('account.tokensTitle') }}</h2>
      <v-btn :prepend-icon="icons.add" @click="edit()">{{ t('account.addToken') }}</v-btn>
    </div>
    <v-alert v-if="reading.error.value" type="error" :text="reading.error.value" />
    <p v-else-if="tokens.length === 0" class="muted ma-0">{{ t('account.noTokens') }}</p>
    <div v-for="token in tokens" v-else :key="token.id" class="token">
      <TokenText :token="token" />
      <v-btn color="surface-variant" :aria-label="t('account.editToken', { name: token.name })" @click="edit(token)">
        {{ t('common.edit') }}
      </v-btn>
      <MoreMenu :label="t('users.actions', { name: token.name })">
        <v-list-item :prepend-icon="icons.delete" :title="t('account.revoke')" @click="askToRevoke(token)" />
      </MoreMenu>
    </div>
  </v-card>

  <TokenDialog v-model="editing" :token="target" @saved="load" />
  <ConfirmDialog
    v-model="revoking"
    :title="t('account.revokeTitle', { name: target?.name ?? '' })"
    :confirm-label="t('account.revoke')"
    :action="revokeTarget"
  />
</template>

<style scoped>
.card {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 18px;
}

.fields {
  max-width: 440px;
}

.token {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border-radius: 10px;
  background: rgb(var(--v-theme-raised));
}
</style>
