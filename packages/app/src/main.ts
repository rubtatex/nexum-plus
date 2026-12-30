import { createPinia } from 'pinia';
import { createApp } from 'vue';
import App from './App.vue';
import { applyLanguage, i18n, preferredLanguage } from './plugins/i18n.ts';
import { installVuetify } from './plugins/vuetify.ts';
import { followSession, followVersion, router } from './router/index.ts';
import { watchFields } from './update/editing.ts';

await applyLanguage(preferredLanguage());

// eslint-disable-next-line @typescript-eslint/no-unsafe-argument -- ESLint cannot see the type of .vue files
const app = createApp(App).use(createPinia()).use(i18n);
installVuetify(app);
app.use(router);
followSession();
followVersion();
watchFields();
app.mount('#app');
