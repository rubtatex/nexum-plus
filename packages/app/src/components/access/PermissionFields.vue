<script setup lang="ts">
import type { Permission } from '@nexumplus/core/api-types';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { groupPermissions } from '../../access/permissions.ts';
import { useSessionStore } from '../../stores/session.ts';
import CheckItem from '../CheckItem.vue';

/** Permissions by subject. Those the caller does not hold cannot be ticked: they cannot give them. */
const props = defineProps<{ available?: readonly Permission[]; readonly?: boolean }>();
const chosen = defineModel<Permission[]>({ required: true });

const { t } = useI18n();
const session = useSessionStore();
const groups = computed(() => groupPermissions(props.available));

function choose(permission: Permission, isChosen: boolean): void {
  const others = chosen.value.filter((other) => other !== permission);
  chosen.value = isChosen ? [...others, permission] : others;
}
</script>

<template>
  <div class="groups">
    <fieldset v-for="{ subject, permissions } in groups" :key="subject" class="group">
      <legend class="muted">{{ t(`roleList.subjects.${subject}`) }}</legend>
      <CheckItem
        v-for="permission in permissions"
        :key="permission"
        :model-value="chosen.includes(permission)"
        :label="t(`permissions.${permission}`)"
        :disabled="readonly || !session.can(permission)"
        @update:model-value="(isChosen) => choose(permission, isChosen)"
      />
    </fieldset>
  </div>
</template>

<style scoped>
.groups {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.group {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

legend {
  padding: 0;
}
</style>
