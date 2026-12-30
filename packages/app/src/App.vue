<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import RestartScreen from './components/system/RestartScreen.vue';
import { useAction } from './composables/action.ts';
import { useLiveStore } from './stores/live.ts';
import { usePageStore } from './stores/page.ts';
import { useRestartStore } from './stores/restart.ts';
import { useSessionStore } from './stores/session.ts';

const { t } = useI18n();
const router = useRouter();
const session = useSessionStore();
const live = useLiveStore();
const page = usePageStore();
const restart = useRestartStore();
const { busy, run } = useAction();

const retry = () =>
  run(async () => {
    await session.refresh();
    if (session.status !== 'unreachable') {
      await router.replace({ path: router.currentRoute.value.fullPath, force: true });
    }
  });
</script>

<template>
  <v-app>
    <RestartScreen v-if="restart.current" :restart="restart.current" :late="restart.isLate" />
    <v-main v-else-if="session.status === 'unreachable'">
      <v-empty-state min-height="100dvh" :title="t('unreachable.title')">
        <template #actions>
          <v-btn color="primary" :loading="busy" @click="retry">{{ t('common.retry') }}</v-btn>
        </template>
      </v-empty-state>
    </v-main>
    <router-view v-else />

    <v-snackbar :model-value="page.isOutdated && !restart.current && !live.isOffline" :timeout="-1" location="bottom">
      {{ t('update.outdated') }}
      <template #actions><v-btn color="primary" variant="flat" @click="page.reload">{{ t('update.reload') }}</v-btn></template>
    </v-snackbar>
  </v-app>
</template>
