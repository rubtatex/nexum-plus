import { computed } from 'vue';
import { icons } from '../brand/icons.ts';
import { canOpen } from '../router/index.ts';
import { SETTINGS_PAGES } from '../router/settings-pages.ts';
import { useCatalogStore } from '../stores/catalog.ts';
import { useUpdateStore } from '../stores/update.ts';

/** The settings pages the account may open, with how many updates wait on each, and on all of them. */
export function useSettingsPages() {
  const catalog = useCatalogStore();
  const update = useUpdateStore();

  const pages = computed(() => {
    const counts = { integrations: catalog.updates, audio: 0, users: 0, system: update.count };
    return SETTINGS_PAGES.filter(({ access }) => canOpen(access)).map(({ name }) => ({ name, icon: icons[name], count: counts[name] }));
  });
  const count = computed(() => pages.value.reduce((sum, page) => sum + page.count, 0));
  return { pages, count };
}
