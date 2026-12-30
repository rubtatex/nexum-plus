<script setup lang="ts">
import { AUTOMATION_LIMITS } from '@nexumplus/core/api-limits';
import type { AutomationDetails, AutomationRole, UpdateAutomationRequest } from '@nexumplus/core/api-types';
import { computed, reactive, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { startersOf, type Starters } from '../../automations/list.ts';
import { useAction } from '../../composables/action.ts';
import { useRoleName } from '../../composables/role-name.ts';
import { useRules } from '../../composables/rules.ts';
import { useAutomationsStore } from '../../stores/automations.ts';
import { useSessionStore } from '../../stores/session.ts';
import AppDialog from '../AppDialog.vue';
import CheckItem from '../CheckItem.vue';
import IconField from '../IconField.vue';
import LabeledField from '../LabeledField.vue';

/** The name and the icon of an automation, whether it is enabled, and who may start it. Its owner stays the same. */
const props = defineProps<{ id: string }>();
const open = defineModel<boolean>({ required: true });

const { t } = useI18n();
const { api } = useSessionStore();
const automations = useAutomationsStore();
const rules = useRules();
const roleName = useRoleName();
const { busy, error, run } = useAction();
const reading = useAction();

const before = shallowRef<AutomationDetails>();
const roles = shallowRef<AutomationRole[]>([]);
const form = reactive<{ name: string; icon: string | null; enabled: boolean; starters: Starters; roles: string[] }>({
  name: '',
  icon: null,
  enabled: true,
  starters: 'everyone',
  roles: [],
});
const valid = ref(false);

watch(
  open,
  (isOpen) => {
    if (!isOpen) return;
    before.value = undefined;
    // Read now: nothing says when the roles of an automation change.
    void reading.run(async () => {
      const [automation, known] = await Promise.all([api.automations.read(props.id), api.automations.roles()]);
      const { name, icon, enabled, starters } = automation;
      Object.assign(form, { name, icon, enabled, starters: startersOf(starters), roles: [...(starters ?? [])] });
      roles.value = known;
      before.value = automation;
    });
  },
  { immediate: true },
);
watch(form, () => (error.value = undefined));

const choices = computed(() => (['everyone', 'roles', 'nobody'] as const).map((value) => ({ value, title: t(`automations.starterChoices.${value}`) })));
function choose(role: string, isChosen: boolean): void {
  const others = form.roles.filter((other) => other !== role);
  form.roles = isChosen ? [...others, role] : others;
}
const isEmpty = ref(false);
watch([() => form.starters, () => form.roles], () => (isEmpty.value = false));

async function submit(): Promise<void> {
  const now = before.value;
  const chosen = form.roles.filter((id) => roles.value.some((role) => role.id === id));
  isEmpty.value = form.starters === 'roles' && chosen.length === 0;
  if (!valid.value || isEmpty.value || !now) return;
  const starters = form.starters === 'everyone' ? null : form.starters === 'roles' ? chosen : [];
  // Only what changed: some of it takes more rights.
  const changes: UpdateAutomationRequest = {
    ...(form.name.trim() !== now.name && { name: form.name.trim() }),
    ...(form.icon !== now.icon && { icon: form.icon }),
    ...(form.enabled !== now.enabled && { enabled: form.enabled }),
    ...(JSON.stringify(starters) !== JSON.stringify(now.starters) && { starters }),
  };
  const isDone =
    Object.keys(changes).length === 0 || (await run(async () => automations.accept(await api.automations.update(props.id, changes))));
  if (isDone) open.value = false;
}
</script>

<template>
  <AppDialog v-model="open" :title="t('automations.settings')" :persistent="busy" @after-leave="error = undefined">
    <v-form id="automation" v-model="valid" :disabled="!before" @submit.prevent="submit">
      <LabeledField v-slot="{ id: field }" :label="t('fields.name')">
        <v-text-field
          :id="field"
          v-model="form.name"
          :rules="[rules.required]"
          :maxlength="AUTOMATION_LIMITS.nameLength"
          hide-details="auto"
          autocomplete="off"
        />
      </LabeledField>
      <IconField v-model="form.icon" :disabled="!before" />
      <CheckItem v-model="form.enabled" :label="t('automations.enabled')" :disabled="!before || busy" />
      <LabeledField v-slot="{ id: field }" :label="t('automations.starters')">
        <v-select :id="field" v-model="form.starters" :items="choices" hide-details />
      </LabeledField>
      <div v-if="form.starters === 'roles'" role="group" :aria-label="t('automations.starterChoices.roles')">
        <CheckItem
          v-for="{ id: role, name } in roles"
          :key="role"
          :model-value="form.roles.includes(role)"
          :label="roleName(role, name)"
          :disabled="busy"
          @update:model-value="(isChosen) => choose(role, isChosen)"
        />
        <p v-if="isEmpty" role="alert" class="problem">{{ t('rules.required') }}</p>
      </div>
    </v-form>
    <v-alert v-if="error ?? reading.error.value" type="error" :text="error ?? reading.error.value" />
    <template #actions>
      <v-btn :disabled="busy" @click="open = false">{{ t('common.cancel') }}</v-btn>
      <v-btn type="submit" form="automation" color="primary" :loading="busy" :disabled="!before">{{ t('common.save') }}</v-btn>
    </template>
  </AppDialog>
</template>

<style scoped>
.problem {
  margin: 0;
  color: rgb(var(--v-theme-error));
  font-size: 13px;
}
</style>
