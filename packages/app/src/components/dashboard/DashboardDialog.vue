<script setup lang="ts">
import { DASHBOARD_LIMITS } from '@nexumplus/core/api-limits';
import type { Dashboard, DashboardRole } from '@nexumplus/core/api-types';
import { computed, reactive, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAction } from '../../composables/action.ts';
import { useDashboardName } from '../../composables/dashboard-name.ts';
import { useRoleName } from '../../composables/role-name.ts';
import { useRules } from '../../composables/rules.ts';
import { audienceOf, toRoles, type Audience, type DashboardInfo } from '../../dashboards/selection.ts';
import { useDashboardsStore } from '../../stores/dashboards.ts';
import { useSessionStore } from '../../stores/session.ts';
import AppDialog from '../AppDialog.vue';
import CheckItem from '../CheckItem.vue';
import IconField from '../IconField.vue';
import LabeledField from '../LabeledField.vue';

/** The name, the icon and the audience of a dashboard: the given one, a copy of it, or a new one. */
const props = defineProps<{ mode: 'settings' | 'copy' | 'new'; dashboard: DashboardInfo | undefined }>();
const emit = defineEmits<{ created: [dashboard: Dashboard] }>();
const open = defineModel<boolean>({ required: true });

const { t } = useI18n();
const { api } = useSessionStore();
const dashboards = useDashboardsStore();
const rules = useRules();
const roleName = useRoleName();
const nameOf = useDashboardName();
const { busy, error, run } = useAction();
const reading = useAction();

const form = reactive<{ name: string; icon: string | null; audience: Audience; roles: string[] }>({
  name: '',
  icon: null,
  audience: 'everyone',
  roles: [],
});
const valid = ref(false);
const roles = shallowRef<DashboardRole[]>([]);

const isNew = computed(() => props.mode !== 'settings');
/** Home has no name of its own yet: it may stay so. */
const isUnnamed = computed(() => props.mode === 'settings' && props.dashboard?.name === null);
const title = computed(() => {
  if (props.mode === 'new') return t('dashboards.new');
  return props.mode === 'copy' ? t('roleList.copy') : t('dashboards.settings');
});
const audiences = computed(() =>
  (['everyone', 'roles', 'editors'] as const).map((value) => ({ value, title: t(`dashboards.audiences.${value}`) })),
);

watch(
  open,
  (isOpen) => {
    if (!isOpen) return;
    const source = props.mode === 'new' ? undefined : props.dashboard;
    form.name =
      props.mode === 'copy'
        ? t('roleList.copyOf', { name: nameOf(source) }).slice(0, DASHBOARD_LIMITS.nameLength)
        : (source?.name ?? '');
    form.icon = source?.icon ?? null;
    form.audience = audienceOf(source?.roles ?? null);
    form.roles = [...(source?.roles ?? [])];
    void reading.run(async () => {
      roles.value = await api.dashboards.roles();
    });
  },
  { immediate: true },
);
watch(form, () => (error.value = undefined));

function choose(role: string, isChosen: boolean): void {
  const others = form.roles.filter((other) => other !== role);
  form.roles = isChosen ? [...others, role] : others;
}

const isAudienceEmpty = ref(false);
watch([() => form.audience, () => form.roles], () => (isAudienceEmpty.value = false));

async function submit(): Promise<void> {
  // One deleted since is no choice any more.
  const chosen = form.roles.filter((id) => roles.value.some((role) => role.id === id));
  isAudienceEmpty.value = form.audience === 'roles' && chosen.length === 0;
  if (!valid.value || isAudienceEmpty.value) return;
  const { mode, dashboard } = props;
  const name = form.name.trim();
  const settings = { icon: form.icon, roles: toRoles(form.audience, chosen) };
  let made: Dashboard | undefined;
  const isDone = await run(async () => {
    if (mode === 'settings') {
      dashboards.accept(await api.dashboards.update(dashboard!.id, { ...settings, ...(name !== '' && { name }) }));
    } else {
      made = await dashboards.create({ name, ...settings, ...(mode === 'copy' && { copyOf: dashboard!.id }) });
    }
  });
  if (!isDone) return;
  open.value = false;
  if (made) emit('created', made);
}
</script>

<template>
  <AppDialog v-model="open" :title="title" :persistent="busy" @after-leave="error = undefined">
    <v-form id="dashboard" v-model="valid" @submit.prevent="submit">
      <LabeledField v-slot="{ id }" :label="t('fields.name')">
        <v-text-field
          :id="id"
          v-model="form.name"
          :rules="isUnnamed ? [] : [rules.required]"
          :placeholder="isUnnamed ? nameOf(undefined) : undefined"
          :maxlength="DASHBOARD_LIMITS.nameLength"
          hide-details="auto"
          autocomplete="off"
          autofocus
        />
      </LabeledField>
      <IconField v-model="form.icon" />
      <LabeledField v-slot="{ id }" :label="t('dashboards.audience')">
        <v-select :id="id" v-model="form.audience" :items="audiences" hide-details />
      </LabeledField>
      <div v-if="form.audience === 'roles'" role="group" :aria-label="t('dashboards.audiences.roles')">
        <CheckItem
          v-for="{ id, name } in roles"
          :key="id"
          :model-value="form.roles.includes(id)"
          :label="roleName(id, name)"
          :disabled="busy"
          @update:model-value="(isChosen) => choose(id, isChosen)"
        />
        <p v-if="isAudienceEmpty" role="alert" class="problem">{{ t('rules.required') }}</p>
      </div>
    </v-form>
    <v-alert v-if="error ?? reading.error.value" type="error" :text="error ?? reading.error.value" />
    <template #actions>
      <v-btn :disabled="busy" @click="open = false">{{ t('common.cancel') }}</v-btn>
      <v-btn type="submit" form="dashboard" color="primary" :loading="busy">
        {{ isNew ? t('common.create') : t('common.save') }}
      </v-btn>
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
