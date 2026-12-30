<script setup lang="ts">
import type { Permission, Role } from '@nexumplus/core/api-types';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useAction } from '../../composables/action.ts';
import { useRoleName } from '../../composables/role-name.ts';
import { useRules } from '../../composables/rules.ts';
import { useSessionStore } from '../../stores/session.ts';
import PermissionFields from '../access/PermissionFields.vue';
import AppDialog from '../AppDialog.vue';
import LabeledField from '../LabeledField.vue';

/** A role: the given one, or a new one, which may start as a copy. */
const props = defineProps<{ role: Role | undefined; source: Role | undefined }>();
const emit = defineEmits<{ saved: [] }>();
const open = defineModel<boolean>({ required: true });

const { t } = useI18n();
const { api } = useSessionStore();
const rules = useRules();
const roleName = useRoleName();
const { busy, error, code, run } = useAction();

const name = ref('');
const permissions = ref<Permission[]>([]);
const valid = ref(false);
const isReadonly = computed(() => props.role !== undefined && (props.role.provided || !props.role.grantable));
const title = computed(() => (props.role ? roleName(props.role.id, props.role.name) : t('roleList.add')));

watch(open, (isOpen) => {
  if (!isOpen) return;
  const { role, source } = props;
  name.value = role?.name ?? (source ? t('roleList.copyOf', { name: roleName(source.id, source.name) }).slice(0, 64) : '');
  permissions.value = [...((role ?? source)?.permissions ?? [])];
});
watch([name, permissions], () => (error.value = undefined));

const isNameTaken = computed(() => code.value === 'role_name_taken');

async function submit(): Promise<void> {
  if (!valid.value || isReadonly.value) return;
  const { role } = props;
  const body = { name: name.value.trim(), permissions: permissions.value };
  const done = await run(async () => {
    await (role ? api.roles.update(role.id, body) : api.roles.create(body));
    emit('saved');
  });
  if (done) open.value = false;
}
</script>

<template>
  <AppDialog v-model="open" :title="title" :persistent="busy" @after-leave="error = undefined">
    <v-form id="role" v-model="valid" @submit.prevent="submit">
      <LabeledField v-if="!isReadonly" v-slot="{ id }" :label="t('fields.name')">
        <v-text-field
          :id="id"
          v-model="name"
          :rules="[rules.required]"
          :error-messages="isNameTaken ? error : undefined"
          maxlength="64"
          autocomplete="off"
          autofocus
        />
      </LabeledField>
      <PermissionFields v-model="permissions" :readonly="isReadonly" />
    </v-form>
    <v-alert v-if="error && !isNameTaken" type="error" :text="error" />
    <template v-if="isReadonly" #actions>
      <v-btn @click="open = false">{{ t('common.close') }}</v-btn>
    </template>
    <template v-else #actions>
      <v-btn :disabled="busy" @click="open = false">{{ t('common.cancel') }}</v-btn>
      <v-btn type="submit" form="role" color="primary" :loading="busy">
        {{ role ? t('common.save') : t('common.create') }}
      </v-btn>
    </template>
  </AppDialog>
</template>
