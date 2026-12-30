<script setup lang="ts">
import type { ManagedUser, Role } from '@nexumplus/core/api-types';
import { computed, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAction } from '../../composables/action.ts';
import { useGrant } from '../../composables/grant.ts';
import { useRoleName } from '../../composables/role-name.ts';
import { useRules } from '../../composables/rules.ts';
import { useSessionStore } from '../../stores/session.ts';
import AccessFields from '../access/AccessFields.vue';
import AppDialog from '../AppDialog.vue';
import LabeledField from '../LabeledField.vue';

/** An account: a new one, or the given one. Only shown when it holds more than the caller. */
const props = defineProps<{ user: ManagedUser | undefined; roles: readonly Role[] }>();
const emit = defineEmits<{ saved: [] }>();
const open = defineModel<boolean>({ required: true });

const { t } = useI18n();
const session = useSessionStore();
const rules = useRules();
const roleName = useRoleName();
const action = useAction();
const { busy, error, code, run } = action;
const { form: grant, start, changes, field } = useGrant(action);

const form = reactive({ username: '', displayName: '', password: '', role: '' });
const valid = ref(false);
const isReadonly = computed(() => props.user?.manageable === false);
/** Changing your own rights by mistake would lock you out of the page. */
const isFixed = computed(() => isReadonly.value || props.user?.id === session.user?.id);

const roleItems = computed(() =>
  props.roles
    .filter(({ id, grantable }) => grantable || id === props.user?.role)
    .map(({ id, name }) => ({ value: id, title: roleName(id, name) })),
);

watch(open, (isOpen) => {
  if (!isOpen) return;
  const { user, roles } = props;
  const given = roles.filter(({ grantable }) => grantable);
  const role = user?.role ?? (given.find(({ id }) => id === 'viewer') ?? given[0])?.id ?? '';
  Object.assign(form, { username: user?.username ?? '', displayName: user?.displayName ?? '', password: '', role });
  start(user);
});
watch(form, () => (error.value = undefined));

const FIELDS: Readonly<Record<string, 'username' | 'role'>> = { username_taken: 'username', unknown_role: 'role' };
const errorOf = (name: 'username' | 'role') => (FIELDS[code.value ?? ''] === name ? error.value : undefined);
const isElsewhere = computed(() => field.value !== undefined || FIELDS[code.value ?? ''] !== undefined);

async function submit(): Promise<void> {
  if (!valid.value || isReadonly.value) return;
  const { user } = props;
  const { username, password, role } = form;
  const displayName = form.displayName.trim();
  const done = await run(async () => {
    if (!user) {
      await session.api.users.create({ username, password, role, ...(displayName && { displayName }), ...changes() });
    } else {
      const body = {
        ...(displayName !== user.displayName && { displayName }),
        ...(role !== user.role && { role }),
        ...changes(),
      };
      if (Object.keys(body).length > 0) await session.api.users.update(user.id, body);
    }
    emit('saved');
  });
  if (done) open.value = false;
}
</script>

<template>
  <AppDialog
    v-model="open"
    :title="user?.displayName ?? t('users.add')"
    :persistent="busy"
    @after-leave="error = undefined"
  >
    <v-form id="user" v-model="valid" @submit.prevent="submit">
      <LabeledField v-if="!user" v-slot="{ id }" :label="t('fields.username')">
        <v-text-field
          :id="id"
          v-model="form.username"
          :rules="[rules.username]"
          :error-messages="errorOf('username')"
          maxlength="32"
          autocomplete="off"
          autocapitalize="none"
          autofocus
        />
      </LabeledField>
      <LabeledField v-slot="{ id }" :label="user ? t('fields.name') : t('fields.displayName')">
        <v-text-field
          :id="id"
          v-model="form.displayName"
          :rules="user ? [rules.required] : []"
          :disabled="isReadonly"
          maxlength="64"
          autocomplete="off"
        />
      </LabeledField>
      <LabeledField v-if="!user" v-slot="{ id }" :label="t('fields.password')">
        <v-text-field
          :id="id"
          v-model="form.password"
          :rules="[rules.newPassword]"
          type="password"
          autocomplete="new-password"
        />
      </LabeledField>
      <LabeledField v-slot="{ id }" :label="t('fields.role')">
        <v-select
          :id="id"
          v-model="form.role"
          :items="roleItems"
          :rules="[rules.required]"
          :error-messages="errorOf('role')"
          :disabled="isFixed"
          hide-details="auto"
        />
      </LabeledField>
      <h3 class="section">{{ t('access.title') }}</h3>
      <AccessFields v-model="grant" :readonly="isFixed" :error="error" :field="field" />
    </v-form>
    <v-alert v-if="error && !isElsewhere" type="error" :text="error" />
    <template v-if="isReadonly" #actions>
      <v-btn @click="open = false">{{ t('common.close') }}</v-btn>
    </template>
    <template v-else #actions>
      <v-btn :disabled="busy" @click="open = false">{{ t('common.cancel') }}</v-btn>
      <v-btn type="submit" form="user" color="primary" :loading="busy">
        {{ user ? t('common.save') : t('common.create') }}
      </v-btn>
    </template>
  </AppDialog>
</template>

<style scoped>
.section {
  margin: 20px 0 10px;
  font-size: 17px;
  font-weight: 700;
}
</style>
