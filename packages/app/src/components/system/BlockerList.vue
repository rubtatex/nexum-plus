<script setup lang="ts">
import type { Blocker } from '@nexumplus/core/api-types';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import { useSessionStore } from '../../stores/session.ts';

/** What has to end before the server may restart, each leading to its page. Nothing forces it. */
defineProps<{ blockers: readonly Blocker[] }>();

const { t } = useI18n();
const session = useSessionStore();
const why = ({ kind, reasons }: Blocker) =>
  kind === 'automation' ? t('update.running') : reasons.map((reason) => t(`update.reasons.${reason}`)).join(', ');
</script>

<template>
  <section v-if="blockers.length > 0" class="blockers" role="status">
    <strong class="with-icon text-warning"><v-icon :icon="icons.warning" size="14" />{{ t('update.blockers') }}</strong>
    <ul>
      <li v-for="blocker in blockers" :key="`${blocker.kind} ${blocker.id}`">
        <v-icon :icon="blocker.kind === 'automation' ? icons.automations : icons.devices" size="16" />
        <router-link v-if="session.can('devices.view')" :to="{ name: blocker.kind, params: { id: blocker.id } }" class="name">{{ blocker.name }}</router-link>
        <span v-else class="name">{{ blocker.name }}</span>
        <span class="muted why">{{ why(blocker) }}</span>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.blockers {
  padding: 12px 14px;
  border-radius: 10px;
  background: rgb(var(--v-theme-raised));
}

ul {
  max-height: 30dvh;
  margin: 0;
  overflow-y: auto;
  padding: 0;
  list-style: none;
}

li {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
}

.name {
  display: flex;
  align-items: center;
  min-width: 0;
  min-height: 44px;
  color: inherit;
  font-weight: 700;
  overflow-wrap: anywhere;
}

.why {
  margin-left: auto;
  text-align: end;
}
</style>
