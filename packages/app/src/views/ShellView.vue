<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';
import { useDisplay } from 'vuetify';
import { icons } from '../brand/icons.ts';
import BrandWordmark from '../brand/BrandWordmark.vue';
import AccountMenu from '../components/AccountMenu.vue';
import SoundNotice from '../components/audio/SoundNotice.vue';
import CountMark from '../components/CountMark.vue';
import PageStop from '../components/PageStop.vue';
import StopNotice from '../components/StopNotice.vue';
import OutcomeNotice from '../components/system/OutcomeNotice.vue';
import { useAction } from '../composables/action.ts';
import { useDashboardName } from '../composables/dashboard-name.ts';
import { useRoleName } from '../composables/role-name.ts';
import { useSettingsPages } from '../composables/settings-pages.ts';
import { canOpen, type ViewAccess } from '../router/index.ts';
import { useAutomationsStore } from '../stores/automations.ts';
import { useBlueprintsStore } from '../stores/blueprints.ts';
import { useDashboardsStore } from '../stores/dashboards.ts';
import { useDevicesStore } from '../stores/devices.ts';
import { useLiveStore } from '../stores/live.ts';
import { useSessionStore } from '../stores/session.ts';

const { t } = useI18n();
const { mobile } = useDisplay();
const route = useRoute();
const session = useSessionStore();
const live = useLiveStore();
const devices = useDevicesStore();
const automations = useAutomationsStore();
const blueprints = useBlueprintsStore();
const dashboards = useDashboardsStore();
const settings = useSettingsPages();
const roleName = useRoleName();
const { error, run } = useAction();

interface Entry {
  name: 'home' | 'devices' | 'automations' | 'log';
  icon: string;
  access: ViewAccess;
}

/** By importance: a phone shows the first ones, and the others under "More". */
const ENTRIES: readonly Entry[] = [
  { name: 'home', icon: icons.home, access: 'signed-in' },
  { name: 'devices', icon: icons.devices, access: 'devices.view' },
  { name: 'automations', icon: icons.automations, access: 'devices.view' },
  { name: 'log', icon: icons.log, access: 'history.view' },
];
const entries = computed(() => ENTRIES.filter(({ access }) => canOpen(access)));
const PHONE_ENTRIES = 3;
const phoneEntries = computed(() => entries.value.slice(0, PHONE_ENTRIES));
const moreEntries = computed(() => [
  ...entries.value.slice(PHONE_ENTRIES).map(({ name, icon }) => ({ name, icon, count: 0 })),
  ...(settings.pages.value.length > 0 ? [{ name: 'settings', icon: icons.settingsPage, count: settings.count.value }] : []),
]);

const isCurrent = (name: string) => route.name === name || route.meta.section === name;
const onAccountPage = computed(() => isCurrent('account'));
const isUnderMore = computed(() => onAccountPage.value || moreEntries.value.some(({ name }) => isCurrent(name)));

const dashboardName = useDashboardName();
const onDashboard = computed(() => isCurrent('home'));
const title = computed(() => {
  if (onDashboard.value) return dashboardName(dashboards.infoOf(dashboards.shown ?? ''));
  if (route.name === 'device') return devices.summaries?.get(String(route.params.id))?.name ?? t('nav.devices');
  if (route.name === 'automation' || route.name === 'automation-edit') {
    return automations.infoOf(String(route.params.id))?.name ?? t('nav.automation');
  }
  if (route.name === 'blueprint' || route.name === 'blueprint-edit') return blueprints.infoOf(String(route.params.id))?.name ?? t('nav.blueprint');
  return route.name ? t(`nav.${String(route.name)}`) : '';
});

/** Where the arrow next to the title leads. */
const above = computed(() => {
  const { section, parent } = route.meta;
  if (parent) return { name: parent, params: route.params };
  return section ? { name: section } : undefined;
});

const signOut = () => void run(session.signOut);
</script>

<template>
  <v-app-bar v-if="mobile" flat height="64" color="surface">
    <div class="phone-bar">
      <BrandWordmark :size="22" />
      <PageStop />
    </div>
  </v-app-bar>

  <v-navigation-drawer v-else permanent width="220" color="surface" border="0">
    <div class="sidebar">
      <BrandWordmark :size="27" class="sidebar__brand" />
      <nav :aria-label="t('nav.main')">
        <router-link
          v-for="{ name, icon } in entries"
          :key="name"
          :to="{ name }"
          class="entry"
          :class="{ 'entry--current': isCurrent(name) }"
        >
          <v-icon :icon="icon" size="16" />{{ t(`nav.${name}`) }}
        </router-link>
        <router-link
          v-if="settings.pages.value.length > 0"
          :to="{ name: 'settings' }"
          class="entry entry--last"
          :class="{ 'entry--current': isCurrent('settings') }"
        >
          <v-icon :icon="icons.settingsPage" size="16" />{{ t('nav.settings') }}
          <CountMark :count="settings.count.value" :label="t('store.updates', settings.count.value)" class="ms-auto" />
        </router-link>
      </nav>
      <AccountMenu v-slot="{ props }" @sign-out="signOut">
        <button v-bind="props" type="button" class="account" :class="{ 'account--current': onAccountPage }">
          <v-icon :icon="icons.account" size="16" />
          <span class="account__text">
            <span class="account__name">{{ session.user?.displayName }}</span>
            <span class="muted">{{ session.role && roleName(session.role.id, session.role.name) }}</span>
          </span>
        </button>
      </AccountMenu>
    </div>
  </v-navigation-drawer>

  <v-main>
    <header class="header">
      <div class="header__title">
        <v-btn
          v-if="route.meta.section && !onDashboard"
          :icon="icons.back"
          :to="above"
          :aria-label="t(`nav.${above?.name}`)"
          :active="false"
          size="44"
        />
        <h1 class="page-title">{{ title }}</h1>
        <!-- For the page to put its options next to its name. -->
        <div id="page-options" class="header__options" />
      </div>
      <PageStop v-if="!mobile" />
    </header>
    <div class="content">
      <v-alert v-if="error" type="error" class="mb-4" :text="error" />
      <StopNotice class="mb-4 stopped" />
      <!-- That page has it in its place. -->
      <OutcomeNotice v-if="route.name !== 'system'" class="mb-4" />
      <router-view />
    </div>
  </v-main>

  <v-bottom-navigation v-if="mobile" tag="div" height="66" bg-color="surface" elevation="0">
    <nav class="tabs" :aria-label="t('nav.main')">
      <router-link
        v-for="{ name, icon } in phoneEntries"
        :key="name"
        :to="{ name }"
        class="tab"
        :class="{ 'tab--current': isCurrent(name) }"
      >
        <v-icon :icon="icon" size="18" />{{ t(`nav.${name}`) }}
      </router-link>
      <AccountMenu v-slot="{ props }" :entries="moreEntries" @sign-out="signOut">
        <button v-bind="props" type="button" class="tab" :class="{ 'tab--current': isUnderMore }">
          <v-icon :icon="icons.more" size="18" />{{ t('nav.more') }}
          <CountMark :count="settings.count.value" :label="t('store.updates', settings.count.value)" class="tab__count" />
        </button>
      </AccountMenu>
    </nav>
  </v-bottom-navigation>

  <v-snackbar :model-value="live.isOffline" :timeout="-1" location="bottom">{{ t('connection.lost') }}</v-snackbar>
  <SoundNotice />
</template>

<style scoped>
.phone-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding-inline: 16px;
}

.sidebar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  height: 100%;
  padding: 26px 14px 18px;
}

.sidebar__brand {
  margin-bottom: 18px;
  padding-inline: 12px;
}

.sidebar nav {
  display: flex;
  flex: 1 0 auto;
  flex-direction: column;
  gap: 4px;
}

.entry,
.tab {
  color: rgb(var(--v-theme-secondary));
  text-decoration: none;
}

.entry {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 44px;
  padding: 0 12px;
  border-radius: 10px;
  font-weight: 500;
}

/* Apart from the others, above the account. */
.entry--last {
  margin-top: auto;
}

.entry:hover {
  background: rgb(var(--v-theme-raised));
}

.entry--current,
.entry--current:hover {
  background: rgb(var(--v-theme-selected));
  color: rgb(var(--v-theme-accent));
  font-weight: 700;
}

.account {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border: 0;
  border-radius: 10px;
  background: rgb(var(--v-theme-raised));
  color: rgb(var(--v-theme-on-raised));
  text-align: start;
}

.account:hover {
  background: rgb(var(--v-theme-surface-variant));
}

.account--current {
  background: rgb(var(--v-theme-selected));
}

.account__text {
  display: grid;
  min-width: 0;
}

.account__name {
  overflow: hidden;
  font-weight: 600;
  line-height: 1.2;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Stays in view, so that the general stop is always one click away. */
.header {
  position: sticky;
  z-index: 2;
  top: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 28px 32px 12px;
  background: rgb(var(--v-theme-background));
}

.header__title {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  overflow-wrap: anywhere;
}

/* Its button is round, with room of its own around the dots. */
.header__options {
  flex: none;
  margin-left: -6px;
}

.content {
  max-width: 1000px;
  padding: 12px 32px 32px;
}

/* In view too, right under the header of 88px, or under the bar of a phone. */
.stopped {
  position: sticky;
  z-index: 2;
  top: 92px;
}

.tabs {
  display: grid;
  grid-auto-columns: minmax(0, 1fr);
  grid-auto-flow: column;
  width: 100%;
  padding: 6px 4px 8px;
}

.tab {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 52px;
  border: 0;
  border-radius: 10px;
  background: none;
  font-size: 12px;
}

/* Beside the icon, so that the name stays where it is. */
.tab__count {
  position: absolute;
  top: 2px;
  left: calc(50% + 10px);
}

.tab--current {
  color: rgb(var(--v-theme-accent));
  font-weight: 700;
}

@media (width < 840px) {
  .header {
    position: static;
    padding: 20px 16px 8px;
  }

  .content {
    padding: 4px 16px 24px;
  }

  .stopped {
    top: calc(var(--v-layout-top) + 8px);
  }
}
</style>
