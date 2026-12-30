import 'vuetify/styles/core';
import 'vuetify/styles/utilities';
import '../brand/theme.css';
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome';
import type { App } from 'vue';
import { useI18n } from 'vue-i18n';
import { createVuetify } from 'vuetify';
import { fa } from 'vuetify/iconsets/fa-svg';
import { createVueI18nAdapter } from 'vuetify/locale/adapters/vue-i18n';
import { brand } from '../brand/brand.ts';
import { aliases } from '../brand/icons.ts';
import { readPreference } from '../composables/preferences.ts';
import { i18n } from './i18n.ts';

const variables = { 'high-emphasis-opacity': 1, 'medium-emphasis-opacity': 0.75 };

const vuetify = createVuetify({
  icons: { defaultSet: 'fa', aliases, sets: { fa } },
  locale: { adapter: createVueI18nAdapter({ i18n, useI18n }) },
  // Below this width the sidebar gives way to the phone bars. Also in `theme.css`.
  display: { mobileBreakpoint: 'md' },
  theme: {
    defaultTheme: readPreference('theme') === 'light' ? 'light' : 'dark',
    themes: {
      dark: { dark: true, colors: brand.colors.dark, variables },
      light: { dark: false, colors: brand.colors.light, variables },
    },
  },
  defaults: {
    VBtn: { variant: 'flat', color: 'raised' },
    VCard: { flat: true },
    VAlert: { variant: 'tonal', density: 'compact' },
    VTextField: { variant: 'outlined', density: 'comfortable', bgColor: 'background' },
    VSelect: { variant: 'outlined', density: 'comfortable', bgColor: 'background' },
    VMenu: { VList: { bgColor: 'raised' }, VSheet: { color: 'raised' } },
  },
});

export function installVuetify(app: App): void {
  // Vuetify's Font Awesome set looks the component up by this name.
  app.component('FontAwesomeIcon', FontAwesomeIcon).use(vuetify);
}
