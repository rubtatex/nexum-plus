import type { Permission } from '@nexumplus/core/api-types';
import { watch } from 'vue';
import { createRouter, createWebHistory, type RouteLocation, type RouteLocationRaw } from 'vue-router';
import { usePageStore } from '../stores/page.ts';
import { useSessionStore } from '../stores/session.ts';

/** Who a page is for. Only a convenience: the server decides what is really allowed. */
export type ViewAccess = 'signed-out' | 'signed-in' | Permission;

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/onboarding',
      name: 'onboarding',
      component: () => import('../views/OnboardingView.vue'),
      meta: { access: 'signed-out' },
    },
    {
      path: '/login',
      name: 'login',
      component: () => import('../views/LoginView.vue'),
      meta: { access: 'signed-out' },
    },
    {
      path: '/setup',
      name: 'setup',
      component: () => import('../views/SetupView.vue'),
      meta: { access: 'system.manage' },
    },
    {
      path: '/',
      component: () => import('../views/ShellView.vue'),
      meta: { access: 'signed-in' },
      children: [
        { path: '', name: 'home', component: () => import('../views/HomeView.vue'), meta: { access: 'signed-in' } },
        {
          path: 'dashboards/:dashboard',
          name: 'dashboard',
          component: () => import('../views/HomeView.vue'),
          props: true,
          meta: { access: 'devices.view', section: 'home' },
        },
        {
          path: 'devices',
          name: 'devices',
          component: () => import('../views/DevicesView.vue'),
          meta: { access: 'devices.view' },
        },
        {
          path: 'devices/:id',
          name: 'device',
          component: () => import('../views/DeviceView.vue'),
          props: true,
          meta: { access: 'devices.view', section: 'devices' },
        },
        {
          path: 'automations',
          name: 'automations',
          component: () => import('../views/AutomationsView.vue'),
          meta: { access: 'devices.view' },
        },
        {
          path: 'automations/:id',
          name: 'automation',
          component: () => import('../views/AutomationView.vue'),
          props: true,
          meta: { access: 'devices.view', section: 'automations' },
        },
        {
          path: 'automations/:id/edit',
          name: 'automation-edit',
          component: () => import('../views/AutomationEditView.vue'),
          props: true,
          meta: { access: 'automations.manage', section: 'automations', parent: 'automation' },
        },
        {
          // Not under `automations`: an automation may be called "new".
          path: 'new-automation',
          name: 'automation-new',
          component: () => import('../views/AutomationEditView.vue'),
          props: ({ query }) => ({ kind: query.kind === 'script' ? 'script' : 'rules', copyOf: typeof query.from === 'string' ? query.from : undefined }),
          meta: { access: 'automations.manage', section: 'automations' },
        },
        {
          path: 'log',
          name: 'log',
          component: () => import('../views/LogView.vue'),
          meta: { access: 'history.view' },
        },
        {
          path: 'integrations',
          name: 'integrations',
          component: () => import('../views/IntegrationsView.vue'),
          meta: { access: 'integrations.manage' },
        },
        {
          path: 'settings/system',
          name: 'system',
          component: () => import('../views/settings/SystemView.vue'),
          meta: { access: 'system.view' },
        },
        {
          path: 'settings/users',
          name: 'users',
          component: () => import('../views/settings/UsersView.vue'),
          meta: { access: 'users.manage' },
        },
        {
          path: 'settings/account',
          name: 'account',
          component: () => import('../views/settings/AccountView.vue'),
          meta: { access: 'signed-in' },
        },
      ],
    },
    { path: '/:rest(.*)*', redirect: { name: 'home' } },
  ],
});

export function canOpen(access: ViewAccess): boolean {
  const session = useSessionStore();
  if (access === 'signed-out') return session.status !== 'signed-in';
  if (access === 'signed-in') return session.status === 'signed-in';
  return session.can(access);
}

router.beforeEach(async (to): Promise<true | RouteLocationRaw> => {
  const session = useSessionStore();
  if (session.status === 'loading') await session.refresh();

  switch (session.status) {
    case 'onboarding':
      return to.name === 'onboarding' || { name: 'onboarding' };
    case 'signed-out':
      if (to.name === 'login') return true;
      return { name: 'login', query: to.fullPath === '/' ? {} : { next: to.fullPath } };
    case 'signed-in':
      // The administrator was just created: the setup goes on, or leads home when there is nothing left.
      if (to.name === 'onboarding' && canOpen('system.manage')) return { name: 'setup' };
      // Whoever leads away from here, the form or `followSession`, goes to the page first asked for.
      if (to.name === 'login') return pageAfterLogin(to);
      return canOpen(to.meta.access) || { name: 'home' };
    default:
      // App.vue covers the page while the server does not answer.
      return true;
  }
});

/** Goes to another page through the server when this one is of a former version. */
export function followVersion(): void {
  const page = usePageStore();
  // Whoever had something to lose was asked by then.
  router.beforeResolve((to, from) => {
    if (!page.isOutdated || to.path === from.path) return true;
    page.open(to.fullPath);
    return false;
  });
  router.onError((_error, to) => void page.noteMissingFile(to.fullPath));
  // Of Vite, for any file loaded on demand.
  addEventListener('vite:preloadError', () => void page.noteMissingFile());
}

/** Leaves the current page when the session or its rights no longer allow it. */
export function followSession(): void {
  const session = useSessionStore();
  watch(
    () => [session.status, session.permissions],
    async () => {
      await router.isReady();
      const { path, query, meta } = router.currentRoute.value;
      if (session.status === 'unreachable' || canOpen(meta.access)) return;
      await router.replace({ path, query, force: true });
    },
  );
}

/** Where to go after signing in: the page first asked for, if it belongs to this interface. */
export function pageAfterLogin({ query }: Pick<RouteLocation, 'query'> = router.currentRoute.value): RouteLocationRaw {
  const { next } = query;
  return typeof next === 'string' && /^\/(?![/\\])/.test(next) ? next : { name: 'home' };
}
