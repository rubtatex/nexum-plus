<script setup lang="ts">
import type { ManagedUser, Role } from '@nexumplus/core/api-types';
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { icons } from '../../brand/icons.ts';
import ConfirmDialog from '../../components/ConfirmDialog.vue';
import MoreMenu from '../../components/MoreMenu.vue';
import RoleDialog from '../../components/users/RoleDialog.vue';
import UserDialog from '../../components/users/UserDialog.vue';
import UserTokensDialog from '../../components/users/UserTokensDialog.vue';
import { useAction } from '../../composables/action.ts';
import { useGrantText } from '../../composables/grant-text.ts';
import { useRoleName } from '../../composables/role-name.ts';
import { useSessionStore } from '../../stores/session.ts';

const { t } = useI18n();
const roleName = useRoleName();
const grantText = useGrantText();
const session = useSessionStore();
const { busy, error, run } = useAction();
const reading = useAction();

const users = ref<ManagedUser[]>([]);
const roles = ref<Role[]>([]);

/** Both: one says how many accounts have a role, and the other depends on what roles hold. */
async function load(): Promise<void> {
  [users.value, roles.value] = await Promise.all([session.api.users.list(), session.api.roles.list()]);
}
const refresh = () => void reading.run(load);
// What can be changed here depends on what the caller holds.
watch(
  () => [session.permissions, session.restrictions, session.expiresAt],
  () => {
    if (session.can('users.manage')) refresh();
  },
  { immediate: true },
);

const nameOfRole = (id: string) => roleName(id, roles.value.find((role) => role.id === id)?.name);
const isSelf = (user: ManagedUser): boolean => user.id === session.user?.id;

const user = ref<ManagedUser>();
const isEditingUser = ref(false);
const isShowingTokens = ref(false);
const isDeletingUser = ref(false);

function editUser(target?: ManagedUser): void {
  user.value = target;
  isEditingUser.value = true;
}
function showTokens(target: ManagedUser): void {
  user.value = target;
  isShowingTokens.value = true;
}
function askToDeleteUser(target: ManagedUser): void {
  user.value = target;
  isDeletingUser.value = true;
}
const setDisabled = ({ id }: ManagedUser, disabled: boolean) =>
  run(async () => {
    await session.api.users.update(id, { disabled });
    await load();
  });
async function deleteUser(): Promise<void> {
  if (user.value) await session.api.users.delete(user.value.id);
  await load();
}

const role = ref<Role>();
const source = ref<Role>();
const isEditingRole = ref(false);
const isDeletingRole = ref(false);

function editRole(target: Role | undefined, copied?: Role): void {
  role.value = target;
  source.value = copied;
  isEditingRole.value = true;
}
function askToDeleteRole(target: Role): void {
  role.value = target;
  isDeletingRole.value = true;
}
async function deleteRole(): Promise<void> {
  if (role.value) await session.api.roles.delete(role.value.id);
  await load();
}
</script>

<template>
  <div class="page">
    <v-alert v-if="error ?? reading.error.value" type="error" :text="error ?? reading.error.value" />

    <section>
      <div class="title">
        <h2 class="card-title">{{ t('users.accounts') }}</h2>
        <v-btn color="primary" :prepend-icon="icons.add" :disabled="roles.length === 0" @click="editUser()">
          {{ t('users.add') }}
        </v-btn>
      </div>
      <ul class="list">
        <li v-for="item in users" :key="item.id" class="row-card">
          <div class="row__text">
            <div class="font-weight-bold">
              {{ item.displayName }}
              <v-chip v-if="isSelf(item)" size="x-small" color="secondary" class="ml-1">{{ t('users.you') }}</v-chip>
            </div>
            <div class="muted metas">
              <span v-if="item.username !== item.displayName">{{ item.username }}</span>
              <span>{{ nameOfRole(item.role) }}</span>
              <span v-for="part in grantText.restrictions(item.restrictions)" :key="part">{{ part }}</span>
              <span v-if="item.disabled" class="text-warning font-weight-bold">{{ t('users.disabled') }}</span>
              <span v-if="item.expired" class="text-warning font-weight-bold">{{ t('access.expired') }}</span>
              <span v-else-if="item.expiresAt">{{ grantText.expiry(item.expiresAt) }}</span>
            </div>
          </div>
          <v-btn :aria-label="item.manageable ? t('users.edit', { name: item.displayName }) : undefined" @click="editUser(item)">
            {{ item.manageable ? t('common.edit') : t('users.view') }}
          </v-btn>
          <MoreMenu v-if="!isSelf(item)" :label="t('users.actions', { name: item.displayName })" :disabled="busy">
            <v-list-item :prepend-icon="icons.token" :title="t('users.tokens')" @click="showTokens(item)" />
            <template v-if="item.manageable">
              <v-list-item
                :prepend-icon="item.disabled ? icons.confirmed : icons.refused"
                :title="item.disabled ? t('users.enable') : t('users.disable')"
                @click="setDisabled(item, !item.disabled)"
              />
              <v-list-item :prepend-icon="icons.delete" :title="t('common.delete')" @click="askToDeleteUser(item)" />
            </template>
          </MoreMenu>
        </li>
      </ul>
    </section>

    <section>
      <div class="title">
        <h2 class="card-title">{{ t('roleList.title') }}</h2>
        <v-btn :prepend-icon="icons.add" @click="editRole(undefined)">{{ t('roleList.add') }}</v-btn>
      </div>
      <ul class="list">
        <li v-for="item in roles" :key="item.id" class="row-card">
          <div class="row__text">
            <div class="font-weight-bold">
              {{ nameOfRole(item.id) }}
              <v-chip v-if="item.provided" size="x-small" color="secondary" class="ml-1">
                {{ t('roleList.provided') }}
              </v-chip>
            </div>
            <div class="muted metas">
              <span>{{ t('roleList.accounts', item.users) }}</span>
              <span>{{ t('access.permissionCount', item.permissions.length) }}</span>
            </div>
          </div>
          <v-btn
            :aria-label="item.provided || !item.grantable ? undefined : t('users.edit', { name: nameOfRole(item.id) })"
            @click="editRole(item)"
          >
            {{ item.provided || !item.grantable ? t('users.view') : t('common.edit') }}
          </v-btn>
          <MoreMenu :label="t('roleList.actions', { name: nameOfRole(item.id) })" :disabled="!item.grantable">
            <v-list-item :prepend-icon="icons.copy" :title="t('roleList.copy')" @click="editRole(undefined, item)" />
            <v-list-item
              v-if="!item.provided"
              :prepend-icon="icons.delete"
              :title="t('common.delete')"
              :disabled="item.users > 0"
              @click="askToDeleteRole(item)"
            />
          </MoreMenu>
        </li>
      </ul>
    </section>

    <UserDialog v-model="isEditingUser" :user="user" :roles="roles" @saved="refresh" />
    <UserTokensDialog v-model="isShowingTokens" :user="user" />
    <ConfirmDialog
      v-model="isDeletingUser"
      :title="t('users.deleteTitle', { name: user?.displayName ?? '' })"
      :confirm-label="t('common.delete')"
      :action="deleteUser"
    />
    <RoleDialog v-model="isEditingRole" :role="role" :source="source" @saved="refresh" />
    <ConfirmDialog
      v-model="isDeletingRole"
      :title="t('roleList.deleteTitle', { name: role?.name ?? '' })"
      :confirm-label="t('common.delete')"
      :action="deleteRole"
    />
  </div>
</template>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  gap: 30px;
}

section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.row__text {
  flex: 1 1 130px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.metas {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
}
</style>
