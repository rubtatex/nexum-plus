<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import SoundSetup from '../components/audio/SoundSetup.vue';
import GeneralStopButton from '../components/GeneralStopButton.vue';
import DiscoveryList from '../components/integrations/DiscoveryList.vue';
import FlowDialog from '../components/integrations/FlowDialog.vue';
import SignedOutLayout from '../components/SignedOutLayout.vue';
import StopNotice from '../components/StopNotice.vue';
import { useAction } from '../composables/action.ts';
import { useRules } from '../composables/rules.ts';
import { useDevicesStore } from '../stores/devices.ts';
import { useIntegrationsStore } from '../stores/integrations.ts';
import { useSessionStore } from '../stores/session.ts';
import { useSetupStore } from '../stores/setup.ts';

/** What follows the creation of the administrator. It starts again at the first step left pending. */
const { t } = useI18n();
const router = useRouter();
const rules = useRules();
const { api } = useSessionStore();
const setup = useSetupStore();
const devices = useDevicesStore();
const integrations = useIntegrationsStore();
const { busy, error, run } = useAction();

const isReady = ref(false);
const name = ref('');
const valid = ref(false);

async function begin(): Promise<void> {
  await run(async () => {
    await setup.load();
    if (!setup.isUnfinished) {
      await router.replace({ name: 'home' });
      return;
    }
    const [settings] = await Promise.all([api.settings.read(), integrations.load()]);
    name.value = settings.name;
    isReady.value = true;
  });
}
void begin();

const step = computed(() => {
  if (!isReady.value) return undefined;
  if (setup.setup?.sound === 'pending') return 'sound';
  if (setup.setup?.settings === 'pending') return 'name';
  return setup.setup?.integrations === 'pending' ? 'integrations' : 'done';
});

async function saveName(): Promise<void> {
  if (!valid.value) return;
  await run(async () => {
    await api.settings.update({ name: name.value.trim() });
    await setup.update({ settings: 'done' });
  });
}

const adding = ref<{ integration: { id: string; name: string }; discovered: string }>();
const isAdding = ref(false);
function add(id: string, discovered: string): void {
  adding.value = { integration: { id, name: integrations.nameOf(id) }, discovered };
  isAdding.value = true;
}

/** Something recommended is left aside. */
const pending = ref(0);
const finish = (state: 'done' | 'skipped') => run(() => setup.update({ integrations: state }));
</script>

<template>
  <SignedOutLayout v-if="step === 'sound'" :title="t('audio.title')" :step="3">
    <template v-if="devices.summaries?.size" #above>
      <div class="d-flex justify-end"><GeneralStopButton /></div>
      <StopNotice />
    </template>
    <SoundSetup />
    <v-alert v-if="error" type="error" class="mt-4" :text="error" />
    <v-btn color="primary" block class="mt-6" :loading="busy" @click="run(() => setup.update({ sound: 'done' }))">{{ t('common.continue') }}</v-btn>
  </SignedOutLayout>

  <SignedOutLayout v-else-if="step === 'name'" :title="t('setup.name')" :step="4">
    <v-form v-model="valid" @submit.prevent="saveName">
      <v-text-field
        v-model="name"
        :rules="[rules.required]"
        :aria-label="t('setup.name')"
        maxlength="64"
        autocomplete="off"
        autofocus
      />
      <v-alert v-if="error" type="error" class="mb-4" :text="error" />
      <div class="buttons">
        <v-btn :disabled="busy" @click="run(() => setup.update({ settings: 'skipped' }))">{{ t('setup.skip') }}</v-btn>
        <v-btn type="submit" color="primary" :loading="busy">{{ t('common.continue') }}</v-btn>
      </div>
    </v-form>
  </SignedOutLayout>

  <SignedOutLayout v-else-if="step === 'integrations'" :title="t('setup.integrations')" :step="5" wide>
    <template v-if="devices.summaries?.size" #above>
      <div class="d-flex justify-end"><GeneralStopButton /></div>
      <StopNotice />
    </template>
    <DiscoveryList hide-ignored class="found" @add="add" @pending="(count) => (pending = count)" />
    <v-alert v-if="error" type="error" class="mb-4" :text="error" />
    <div class="buttons">
      <v-btn v-if="pending > 0" :loading="busy" @click="finish('skipped')">{{ t('setup.skip') }}</v-btn>
      <v-btn v-else color="primary" :loading="busy" @click="finish('done')">{{ t('common.continue') }}</v-btn>
    </div>
    <FlowDialog v-model="isAdding" :integration="adding?.integration" :discovered="adding?.discovered" />
  </SignedOutLayout>

  <SignedOutLayout v-else-if="step === 'done'" :title="t('setup.done')">
    <template v-if="devices.summaries?.size" #above>
      <div class="d-flex justify-end"><GeneralStopButton /></div>
      <StopNotice />
    </template>
    <v-btn color="primary" block :to="{ name: 'home' }">{{ t('setup.open') }}</v-btn>
  </SignedOutLayout>

  <v-main v-else-if="error">
    <v-empty-state min-height="100dvh" :title="error">
      <template #actions>
        <v-btn color="primary" :loading="busy" @click="begin">{{ t('common.retry') }}</v-btn>
      </template>
    </v-empty-state>
  </v-main>
</template>

<style scoped>
.found {
  margin-bottom: 20px;
}

/* On a card, rows need the shade above it. */
.found :deep(.row-card) {
  background: rgb(var(--v-theme-raised));
}

.found :deep(.row-card .tile) {
  background: rgb(var(--v-theme-surface));
}

.found :deep(.row-card .v-btn:not(.bg-primary)) {
  background: rgb(var(--v-theme-surface-variant)) !important;
}

.buttons {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
