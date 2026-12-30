import { computed } from 'vue';
import { useTheme } from 'vuetify';
import { writePreference } from './preferences.ts';

export function useThemeChoice() {
  const theme = useTheme();
  const isDark = computed(() => theme.global.current.value.dark);

  function toggle(): void {
    const next = isDark.value ? 'light' : 'dark';
    void theme.change(next);
    writePreference('theme', next);
  }

  return { isDark, toggle };
}
