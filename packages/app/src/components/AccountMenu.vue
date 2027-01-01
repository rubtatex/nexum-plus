<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { icons } from '../brand/icons.ts';
import { useThemeChoice } from '../composables/theme.ts';
import { useSoundStore } from '../stores/sound.ts';
import CountMark from './CountMark.vue';
import LanguageItems from './LanguageItems.vue';

/** Opens from the slot, which receives the activator props. `entries` are the pages with no other place. */
defineProps<{ entries?: readonly { name: string; icon: string; count: number }[] }>();
const emit = defineEmits<{ signOut: [] }>();

const { t } = useI18n();
const { isDark, toggle } = useThemeChoice();
const sound = useSoundStore();
</script>

<template>
  <v-menu location="top" offset="8" min-width="220">
    <template #activator="{ props }"><slot :props="props" /></template>
    <v-list>
      <template v-if="entries?.length">
        <v-list-item
          v-for="{ name, icon, count } in entries"
          :key="name"
          :to="{ name }"
          :prepend-icon="icon"
          :title="t(`nav.${name}`)"
        >
          <template v-if="count > 0" #append><CountMark :count="count" :label="t('store.updates', count)" class="ms-3" /></template>
        </v-list-item>
        <v-divider class="my-2" />
      </template>
      <v-list-item :to="{ name: 'account' }" :prepend-icon="icons.account" :title="t('nav.account')" />
      <!-- Stays open, to show what became of it. The switch only shows: the whole line is the control. -->
      <v-list-item
        :prepend-icon="sound.isOn ? icons.audio : icons.silent"
        :title="t('audio.sound')"
        :subtitle="sound.name"
        role="menuitemcheckbox"
        :aria-checked="sound.isOn"
        @click.stop="sound.set(!sound.isOn)"
      >
        <template #append><v-switch :model-value="sound.isOn" color="primary" class="ms-3 flex-grow-0" hide-details inert /></template>
      </v-list-item>
      <v-list-item
        :prepend-icon="isDark ? icons.toLight : icons.toDark"
        :title="isDark ? t('preferences.useLight') : t('preferences.useDark')"
        @click="toggle"
      />
      <v-list-item :prepend-icon="icons.signOut" :title="t('login.signOut')" @click="emit('signOut')" />
      <v-divider class="my-2" />
      <v-list-subheader>{{ t('preferences.language') }}</v-list-subheader>
      <LanguageItems />
    </v-list>
  </v-menu>
</template>
