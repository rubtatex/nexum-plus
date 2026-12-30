<script setup lang="ts">
import type { AccessToken, ManagedUser } from '@nexumplus/core/api-types';
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAction } from '../../composables/action.ts';
import { useSessionStore } from '../../stores/session.ts';
import TokenText from '../access/TokenText.vue';
import AppDialog from '../AppDialog.vue';
import ConfirmDialog from '../ConfirmDialog.vue';

/** The access tokens of someone else, to revoke them. */
const props = defineProps<{ user: ManagedUser | undefined }>();
const open = defineModel<boolean>({ required: true });

const { t } = useI18n();
const { api } = useSessionStore();
const { busy, error, run } = useAction();

const tokens = ref<AccessToken[]>([]);
watch(open, (isOpen) => {
  const { user } = props;
  if (!isOpen || !user) return;
  tokens.value = [];
  void run(async () => {
    tokens.value = await api.users.tokens(user.id);
  });
});

const target = ref<AccessToken>();
const revoking = ref(false);
function askToRevoke(token: AccessToken): void {
  target.value = token;
  revoking.value = true;
}
async function revokeTarget(): Promise<void> {
  if (!props.user || !target.value) return;
  const { id } = target.value;
  await api.users.revokeToken(props.user.id, id);
  tokens.value = tokens.value.filter((token) => token.id !== id);
}
</script>

<template>
  <AppDialog v-model="open" :title="user?.displayName ?? ''" @after-leave="error = undefined">
    <h3 class="muted ma-0 font-weight-regular">{{ t('users.tokens') }}</h3>
    <v-progress-linear v-if="busy" indeterminate color="primary" />
    <v-alert v-else-if="error" type="error" :text="error" />
    <p v-else-if="tokens.length === 0" class="ma-0">{{ t('account.noTokens') }}</p>
    <div v-for="token in tokens" :key="token.id" class="token">
      <TokenText :token="token" />
      <v-btn v-if="user?.manageable" color="surface-variant" @click="askToRevoke(token)">
        {{ t('account.revoke') }}
      </v-btn>
    </div>
    <template #actions>
      <v-btn @click="open = false">{{ t('common.close') }}</v-btn>
    </template>
    <ConfirmDialog
      v-model="revoking"
      :title="t('account.revokeTitle', { name: target?.name ?? '' })"
      :confirm-label="t('account.revoke')"
      :action="revokeTarget"
    />
  </AppDialog>
</template>

<style scoped>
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
