<script setup lang="ts">
import type { StopOutcome } from '@nexumplus/core/api-types';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../brand/icons.ts';
import { useAction, useErrorText } from '../composables/action.ts';
import { useFormat } from '../composables/format.ts';
import { useLiveStore } from '../stores/live.ts';
import { useSafetyStore, type KeptLock } from '../stores/safety.ts';
import { useSessionStore } from '../stores/session.ts';

/** Who stopped everything, when, and what became of each device. Nothing while devices may run. */
const { t } = useI18n();
const format = useFormat();
const session = useSessionStore();
const live = useLiveStore();
const safety = useSafetyStore();
const errorText = useErrorText();
const { busy, error, run } = useAction();

const LOOK: Record<StopOutcome, { icon: string; stands?: boolean }> = {
  not_sent: { icon: icons.warning, stands: true },
  unconfirmed: { icon: icons.warning, stands: true },
  pending: { icon: icons.pending },
  confirmed: { icon: icons.confirmed },
};

const origin = computed(() => {
  const { stoppedAt, stoppedBy } = safety;
  return stoppedAt && t('stop.origin', { name: stoppedBy ?? '–', date: format.dateTime(stoppedAt) });
});

const opening = useAction();
/** For its button alone to show it. */
const opened = ref<string>();
function open(lock: KeptLock): void {
  opened.value = lock.id;
  void opening.run(() => safety.open(lock));
}

watch(
  () => safety.active,
  () => (error.value = opening.error.value = undefined),
);
</script>

<template>
  <section v-if="safety.active || safety.stopError" role="status" class="notice">
    <div class="head">
      <div class="head__text">
        <p v-if="safety.stopError" class="ma-0">
          <strong>{{ t('stop.failed') }}</strong> {{ errorText(safety.stopError) }}
        </p>
        <template v-if="safety.active">
          <strong>{{ safety.pending ? t('stop.inProgress') : safety.incomplete ? t('stop.incomplete') : t('stop.active') }}</strong>
          <div class="origin">{{ origin }}</div>
        </template>
      </div>
      <v-btn
        v-if="safety.active && session.can('safety.release')"
        :disabled="safety.pending"
        :loading="busy"
        @click="run(safety.release)"
      >
        {{ t('stop.release') }}
      </v-btn>
    </div>
    <ul v-if="safety.active && safety.outcomes.length > 0" class="outcomes">
      <li
        v-for="{ id, name, outcome } in safety.outcomes"
        :key="id"
        class="outcome"
        :class="{ 'outcome--stands': LOOK[outcome].stands }"
      >
        <v-icon :icon="LOOK[outcome].icon" size="14" />
        <span class="outcome__name">{{ name }}</span>
        <span>{{ t(`stop.outcomes.${outcome}`) }}</span>
      </li>
      <li
        v-for="kept in safety.kept"
        :key="kept.id"
        class="outcome"
        :class="{ 'outcome--stands': !kept.isKnown }"
      >
        <v-icon :icon="kept.isKnown ? icons.lock : icons.warning" size="14" />
        <span class="outcome__name">{{ kept.name }}</span>
        <span>{{ t(kept.isKnown ? 'stop.keptClosed' : 'stop.keptUnknown', { name: kept.lock }) }}</span>
        <v-btn
          v-if="kept.mayOpen && kept.openValue !== null"
          :disabled="safety.pending || live.isOffline || (opening.busy.value && opened !== kept.id)"
          :loading="opening.busy.value && opened === kept.id"
          :aria-label="t('stop.openLock', { name: kept.lock, device: kept.name })"
          min-height="44"
          @click="open(kept)"
        >
          {{ t('stop.opens') }}
        </v-btn>
      </li>
    </ul>
    <v-alert v-if="error" type="error" :text="error" />
    <v-alert v-if="opening.error.value" type="error" :text="opening.error.value" />
  </section>
</template>

<style scoped>
.notice {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid rgb(var(--v-theme-danger));
  border-radius: 12px;
  background: rgb(var(--v-theme-stopped));
  color: rgb(var(--v-theme-on-stopped));
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.head__text {
  flex: 1 1 220px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.origin {
  font-size: 13px;
  opacity: 0.8;
}

.outcomes {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 18px;
  max-height: 30dvh;
  margin: 0;
  overflow-y: auto;
  padding: 0;
  font-size: 13px;
  list-style: none;
}

.outcome {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.outcome__name {
  font-weight: 700;
  overflow-wrap: anywhere;
}

/* A device that may still be running takes a whole line. */
.outcome--stands {
  flex-basis: 100%;
  color: rgb(var(--v-theme-warning));
  font-size: 15px;
  font-weight: 700;
}
</style>
