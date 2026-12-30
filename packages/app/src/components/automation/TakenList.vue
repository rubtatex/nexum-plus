<script setup lang="ts">
import type { Held } from '../../automations/timeline.ts';
import { useI18n } from 'vue-i18n';
import { useAction } from '../../composables/action.ts';
import { useRuleText } from '../../composables/rule-text.ts';
import { useSessionStore } from '../../stores/session.ts';

/** The commands an automation no longer writes to, with a way to give each back to it. */
const props = defineProps<{ id: string; taken: readonly Held[]; mayGive: boolean }>();

const { t } = useI18n();
const { api } = useSessionStore();
const say = useRuleText();
const { busy, error, run } = useAction();

function giveBack(target: string): void {
  const [device, capability] = target.split('.') as [string, string];
  void run(async () => void (await api.automations.giveBack(props.id, { device, capability })));
}
</script>

<template>
  <ul class="list">
    <li v-for="{ target, name } in taken" :key="target" class="held">
      <div class="text">
        <strong>{{ say.target(target) }}</strong>
        <div class="muted">{{ t('automations.takenBy', { name }) }}</div>
      </div>
      <v-btn
        v-if="mayGive"
        :disabled="busy"
        :aria-label="t('automations.giveBackOf', { name: say.target(target) })"
        color="surface-variant"
        @click="giveBack(target)"
      >
        {{ t('automations.giveBack') }}
      </v-btn>
    </li>
  </ul>
  <v-alert v-if="error" type="error" :text="error" />
</template>

<style scoped>
.list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.held {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  min-height: 64px;
  padding: 10px 14px;
  border-radius: 10px;
  background: rgb(var(--v-theme-raised));
}

.text {
  flex: 1 1 140px;
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
