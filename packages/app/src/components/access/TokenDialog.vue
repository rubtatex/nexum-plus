<script setup lang="ts">
import type { AccessToken, Permission } from '@nexumplus/core/api-types';
import { computed, ref, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { TOKEN_PERMISSIONS } from '../../access/permissions.ts';
import { icons } from '../../brand/icons.ts';
import { useAction } from '../../composables/action.ts';
import { useGrant } from '../../composables/grant.ts';
import { useRules } from '../../composables/rules.ts';
import { useSessionStore } from '../../stores/session.ts';
import AppDialog from '../AppDialog.vue';
import LabeledField from '../LabeledField.vue';
import AccessFields from './AccessFields.vue';
import PermissionFields from './PermissionFields.vue';

/** An access token of the caller: the given one, or a new one whose secret is then shown, once. */
const props = defineProps<{ token: AccessToken | undefined }>();
const emit = defineEmits<{ saved: [] }>();
const open = defineModel<boolean>({ required: true });

const { t } = useI18n();
const session = useSessionStore();
const { api } = session;
const rules = useRules();
const action = useAction();
const { busy, error, run } = action;
const { form: grant, start, changes, field } = useGrant(action);

const name = ref('');
const permissions = ref<Permission[]>([]);
const valid = ref(false);
const secret = ref('');
const copied = ref(false);
/** Browsers only offer it over HTTPS or on localhost; elsewhere the field is selected by a click. */
const canCopy = window.isSecureContext;

/** What it gives now, rather than what was once chosen: anything beyond what its owner holds is refused. */
const before = computed(
  () => props.token?.effective.permissions ?? TOKEN_PERMISSIONS.filter((permission) => session.can(permission)),
);

watch(open, (isOpen) => {
  if (!isOpen) return;
  // It may be opened again before it has finished closing.
  reset();
  name.value = props.token?.name ?? '';
  permissions.value = [...before.value];
  start(props.token?.effective);
});
watch([name, permissions], () => (error.value = undefined));

const rights = useTemplateRef<HTMLDetailsElement>('rights');
/** What is wrong may be folded. */
function unfold(): void {
  if (rights.value) rights.value.open = true;
}

async function submit(): Promise<void> {
  if (!valid.value) {
    if (name.value.trim() !== '') unfold();
    return;
  }
  const { token } = props;
  const isSame =
    permissions.value.length === before.value.length &&
    permissions.value.every((permission) => before.value.includes(permission));
  const rest = { ...(!isSame && { permissions: permissions.value }), ...changes() };
  const done = await run(async () => {
    if (token) {
      const body = { ...(name.value.trim() !== token.name && { name: name.value.trim() }), ...rest };
      if (Object.keys(body).length > 0) await api.tokens.update(token.id, body);
    } else {
      secret.value = (await api.tokens.create({ name: name.value.trim(), ...rest })).token;
    }
    emit('saved');
  });
  if (!done) unfold();
  else if (token) open.value = false;
}

async function copy(): Promise<void> {
  await navigator.clipboard.writeText(secret.value);
  copied.value = true;
}

function reset(): void {
  secret.value = '';
  copied.value = false;
  error.value = undefined;
}
</script>

<template>
  <AppDialog
    v-model="open"
    :title="secret ? name : (token?.name ?? t('account.addToken'))"
    :persistent="busy || secret !== ''"
    @after-leave="reset"
  >
    <template v-if="secret">
      <v-text-field
        :model-value="secret"
        :aria-label="t('account.tokensTitle')"
        readonly
        hide-details
        @focus="($event.target as HTMLInputElement).select()"
      />
      <v-alert type="warning" :text="t('account.tokenCreated')" />
    </template>
    <v-form v-else id="token" v-model="valid" @submit.prevent="submit">
      <LabeledField v-slot="{ id }" :label="t('fields.tokenName')">
        <v-text-field
          :id="id"
          v-model="name"
          :rules="[rules.required]"
          maxlength="64"
          autocomplete="off"
          :autofocus="!token"
        />
      </LabeledField>
      <details ref="rights" :open="token !== undefined">
        <summary class="summary">
          <v-icon :icon="icons.unfold" size="14" class="summary__icon" />{{ t('access.title') }}
        </summary>
        <PermissionFields v-model="permissions" :available="TOKEN_PERMISSIONS" class="mb-4" />
        <AccessFields v-model="grant" :error="error" :field="field" />
      </details>
      <v-alert v-if="error && !field" type="error" class="mt-4" :text="error" />
    </v-form>
    <template v-if="secret" #actions>
      <v-btn v-if="canCopy" @click="copy">{{ copied ? t('common.copied') : t('common.copy') }}</v-btn>
      <v-btn color="primary" @click="open = false">{{ t('common.close') }}</v-btn>
    </template>
    <template v-else #actions>
      <v-btn :disabled="busy" @click="open = false">{{ t('common.cancel') }}</v-btn>
      <v-btn type="submit" form="token" color="primary" :loading="busy">
        {{ token ? t('common.save') : t('common.create') }}
      </v-btn>
    </template>
  </AppDialog>
</template>

<style scoped>
.summary {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  font-size: 17px;
  font-weight: 700;
  cursor: pointer;
  list-style: none;
}

.summary::-webkit-details-marker {
  display: none;
}

details:not([open]) .summary__icon {
  transform: rotate(-90deg);
}
</style>
