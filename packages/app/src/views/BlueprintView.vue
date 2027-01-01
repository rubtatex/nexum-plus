<script setup lang="ts">
import type { BlueprintDetails } from '@nexumplus/core/api-types';
import { computed, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { icons } from '../brand/icons.ts';
import BlueprintChangesDialog from '../components/blueprints/BlueprintChangesDialog.vue';
import BlueprintFacts from '../components/blueprints/BlueprintFacts.vue';
import BlueprintProblems from '../components/blueprints/BlueprintProblems.vue';
import BlueprintText from '../components/blueprints/BlueprintText.vue';
import CardFrame from '../components/cards/CardFrame.vue';
import CheckItem from '../components/CheckItem.vue';
import ConfirmDialog from '../components/ConfirmDialog.vue';
import MoreMenu from '../components/MoreMenu.vue';
import { useAction } from '../composables/action.ts';
import { useFormat } from '../composables/format.ts';
import { useAutomations } from '../stores/automations.ts';
import { useBlueprints } from '../stores/blueprints.ts';
import { useSessionStore } from '../stores/session.ts';

const props = defineProps<{ id: string }>();

const { t } = useI18n();
const router = useRouter();
const { api } = useSessionStore();
const format = useFormat();
const blueprints = useBlueprints();
const automations = useAutomations();
const { error, run } = useAction();

const blueprint = shallowRef<BlueprintDetails>();
async function load(): Promise<void> {
  const { id } = props;
  await run(async () => {
    const found = await api.blueprints.read(id);
    if (id === props.id) blueprint.value = found;
  });
}
watch(
  () => props.id,
  () => {
    blueprint.value = undefined;
    void load();
  },
  { immediate: true },
);

const users = computed(() => blueprint.value?.automations ?? []);
const isComparing = ref(false);
const wasComparing = ref(false);
function compare(): void {
  wasComparing.value = isComparing.value = true;
}

const isDeleting = ref(false);
const isDetaching = ref(false);
async function askDelete(): Promise<void> {
  isDetaching.value = false;
  // Who uses it may have changed since.
  await load();
  isDeleting.value = blueprint.value !== undefined && error.value === undefined;
}
async function remove(): Promise<void> {
  await api.blueprints.delete(props.id, isDetaching.value);
  void blueprints.load();
  await router.push({ name: 'blueprints' });
}
</script>

<template>
  <Teleport to="#page-options" defer>
    <MoreMenu v-if="blueprint" :label="t('automations.actions', { name: blueprint.name })" plain>
      <v-list-item v-if="blueprint.source" :prepend-icon="icons.reload" :title="t('blueprints.check')" @click="compare" />
      <v-list-item v-else :prepend-icon="icons.edit" :title="t('common.edit')" :to="{ name: 'blueprint-edit', params: { id } }" />
      <v-list-item :prepend-icon="icons.delete" :title="t('common.delete')" @click="askDelete" />
    </MoreMenu>
  </Teleport>

  <div v-if="blueprint" class="page">
    <CardFrame :label="blueprint.name">
      <BlueprintFacts :blueprint="blueprint" :source="blueprint.source" />
      <p class="muted ma-0">{{ t('blueprints.savedBy', { name: blueprint.savedBy.name, date: format.dateTime(blueprint.savedAt) }) }}</p>
      <BlueprintProblems :problems="blueprint.problems" />
      <div class="buttons">
        <v-btn
          v-if="blueprint.kind === 'automation' && blueprint.valid"
          color="primary"
          :prepend-icon="icons.add"
          :to="{ name: 'automation-new', query: { blueprint: id } }"
        >
          {{ t('automations.new') }}
        </v-btn>
        <v-btn v-if="blueprint.source" :prepend-icon="icons.reload" @click="compare">{{ t('blueprints.check') }}</v-btn>
      </div>
    </CardFrame>
    <CardFrame v-if="users.length > 0" :title="t('blueprints.used', users.length)">
      <ul class="users">
        <li v-for="user in users" :key="user.id">
          <router-link :to="{ name: 'automation', params: { id: user.id } }" class="link">{{ user.name }}</router-link>
        </li>
      </ul>
    </CardFrame>
    <CardFrame :title="t('blueprints.text')">
      <BlueprintText :text="blueprint.text" :file-name="`${blueprint.id}.yaml`" />
    </CardFrame>

    <BlueprintChangesDialog v-if="wasComparing" v-model="isComparing" :blueprint="blueprint" @saved="(saved) => (blueprint = saved)" />
    <ConfirmDialog
      v-model="isDeleting"
      :title="t('automations.deleteTitle', { name: blueprint.name })"
      :confirm-label="t('common.delete')"
      :action="remove"
      :disabled="users.length > 0 && !isDetaching"
    >
      <template v-if="users.length > 0">
        <div>
          <p class="muted ma-0">{{ t('blueprints.used', users.length) }}</p>
          <ul class="users">
            <li v-for="user in users" :key="user.id">
              <strong>{{ user.name }}</strong>
              <div v-if="automations.infoOf(user.id)?.running" class="text-warning font-weight-bold">{{ t('automations.stopsOnSave') }}</div>
            </li>
          </ul>
        </div>
        <CheckItem v-model="isDetaching" :disabled="false" :label="t('blueprints.detachAll')" />
        <p class="muted ma-0">{{ t('automations.afterSave') }}</p>
      </template>
    </ConfirmDialog>
  </div>
  <v-alert v-if="error" type="error" class="my-4" :text="error" />
  <v-btn v-if="error" :prepend-icon="icons.reload" @click="load">{{ t('common.retry') }}</v-btn>
</template>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.users {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-wrap: anywhere;
}

.link {
  color: inherit;
}
</style>
