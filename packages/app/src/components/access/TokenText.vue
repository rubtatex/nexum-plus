<script setup lang="ts">
import type { AccessToken } from '@nexumplus/core/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useFormat } from '../../composables/format.ts';
import { useGrantText } from '../../composables/grant-text.ts';

/** The kind of an access token, what it gives at the moment, until when, and when it was last used. */
const props = defineProps<{ token: AccessToken }>();

const { t } = useI18n();
const format = useFormat();
const grantText = useGrantText();

const effective = computed(() => props.token.effective);
/** Also when its owner has, whose expiry then counts. */
const isExpired = computed(() => {
  const { expiresAt } = effective.value;
  return props.token.expired || (expiresAt !== null && Date.parse(expiresAt) <= Date.now());
});
const permissions = computed(() => {
  const list = effective.value.permissions;
  return list.length > 0 && list.length < 3
    ? list.map((permission) => t(`permissions.${permission}`))
    : [t('access.permissionCount', list.length)];
});
</script>

<template>
  <div class="text">
    <div class="font-weight-bold">{{ token.name }}</div>
    <div class="muted metas">
      <span>{{ t(`account.tokenKinds.${token.kind}`) }}</span>
      <span v-for="part in [...permissions, ...grantText.restrictions(effective.restrictions)]" :key="part">{{ part }}</span>
    </div>
    <div class="muted metas">
      <span v-if="isExpired" class="text-warning font-weight-bold">{{ t('access.expired') }}</span>
      <span v-else-if="effective.expiresAt">{{ grantText.expiry(effective.expiresAt) }}</span>
      <span>
        {{
          token.lastUsedAt
            ? t('account.lastUsed', { date: format.dateTime(token.lastUsedAt) })
            : t('account.neverUsed')
        }}
      </span>
    </div>
  </div>
</template>

<style scoped>
.text {
  flex: 1 1 130px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.metas {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
}
</style>
