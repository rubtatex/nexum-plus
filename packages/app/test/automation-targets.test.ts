import type { Capability } from '@nexumplus/core/api-types';
import { getActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, type App } from 'vue';
import type { AutomationEditor } from '../src/automations/editor.ts';
import ActionFields from '../src/components/automation/rules/ActionFields.vue';
import { provideRuleEditor } from '../src/composables/rule-editor.ts';
import { i18n } from '../src/plugins/i18n.ts';
import { installVuetify } from '../src/plugins/vuetify.ts';
import { installFakes, removeFakes, signIn } from './live-setup.ts';

type Accept = (capability: Capability) => boolean;
const offered = vi.hoisted((): { accept?: unknown } => ({}));
vi.mock('../src/components/automation/rules/TargetField.vue', () => ({
  default: {
    props: ['path', 'from', 'accept'],
    setup: (props: { accept: unknown }) => {
      offered.accept = props.accept;
      return () => null;
    },
  },
}));

let app: App | undefined;
beforeEach(installFakes);
afterEach(() => {
  app?.unmount();
  removeFakes();
});

const LEVEL: Capability = { key: 'level', name: 'Level', kind: 'level', role: 'other', sensitivity: 'low', safeValue: null, min: 0, max: 100, step: 1 };
const REARM: Capability = { key: 'rearm', name: 'Re-arm', kind: 'action', role: 'other', sensitivity: 'none', safeValue: null };

describe('an action being written', () => {
  it.each([
    ['set', LEVEL],
    ['act', REARM],
    ['play', LEVEL],
    ['end_pattern', LEVEL],
  ] as const)('is not offered what only a person may do (%s)', (kind, capability) => {
    signIn('devices.view', 'automations.manage');
    const editor = { content: { actions: [{ [kind]: '' }] }, busy: false, problems: [], setContent: () => undefined } as unknown as AutomationEditor;
    app = createApp(
      defineComponent(() => {
        provideRuleEditor({ editor, onMove: () => undefined });
        return () => h(ActionFields, { path: '/actions/0', kind });
      }),
    );
    app.use(getActivePinia()!).use(i18n);
    installVuetify(app);
    app.mount(document.createElement('div'));
    const accept = offered.accept as Accept;
    expect(accept(capability)).toBe(true);
    expect(accept({ ...capability, isPersonOnly: true })).toBe(false);
  });
});
