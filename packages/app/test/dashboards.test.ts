import type { Dashboard, TopicState } from '@nexumplus/core/api-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';
import { ApiError } from '../src/api/client.ts';
import { useLayoutEditor } from '../src/dashboards/editor.ts';
import { setSectionTitle } from '../src/dashboards/layout.ts';
import { audienceOf, needsSelector, readDashboards, selectDashboard, toRoles } from '../src/dashboards/selection.ts';
import { useDashboardsStore, useLayout } from '../src/stores/dashboards.ts';
import { FakeSocket } from './fake-socket.ts';
import { flushPromises } from './flush.ts';
import { installFakes, removeFakes, signIn } from './live-setup.ts';

const row = (id: string, order: number, revision = 'r1', changes: TopicState = {}): TopicState => ({
  [`${id}.name`]: id.toUpperCase(),
  [`${id}.icon`]: null,
  [`${id}.order`]: order,
  [`${id}.roles`]: null,
  [`${id}.automatic`]: false,
  [`${id}.revision`]: revision,
  ...changes,
});

const layout = (id: string, revision = 'r1', changes: Partial<Dashboard> = {}): Dashboard => ({
  id,
  name: id.toUpperCase(),
  icon: null,
  roles: null,
  automatic: false,
  revision,
  sections: [{ title: 'One', cards: [{ type: 'device', size: 'normal', device: 'box', missing: null }] }],
  ...changes,
});

describe('choosing the dashboard to show', () => {
  const of = (...visible: string[]) => ({ asked: undefined, shown: undefined, opens: 'home', isVisible: (id: string) => visible.includes(id) });

  it('has a selector for a choice only', () => {
    expect([[], ['a'], ['a', 'b']].map(needsSelector)).toEqual([false, false, true]);
  });

  it('opens on the one of the account, and keeps it on screen when another is chosen meanwhile', () => {
    expect(selectDashboard(of('home', 'night'))).toEqual({ id: 'home', isGone: false });
    expect(selectDashboard({ ...of('home', 'night'), shown: 'home', opens: 'night' }).id).toBe('home');
    expect(selectDashboard({ ...of('night'), shown: 'home', opens: 'night' }).id).toBe('night');
  });

  it('follows the address, and leaves one that is no longer there', () => {
    expect(selectDashboard({ ...of('home', 'night'), asked: 'night' })).toEqual({ id: 'night', isGone: false });
    expect(selectDashboard({ ...of('home'), asked: 'night', shown: 'night' })).toEqual({ id: 'home', isGone: true });
    expect(selectDashboard({ ...of(), opens: null })).toEqual({ id: undefined, isGone: false });
  });

  it('reads the topic in order, with who sees each', () => {
    const list = readDashboards({ opens: 'b', ...row('a', 1), ...row('b', 0, 'r1', { 'b.roles': 'user guest' }), ...row('c', 2, 'r1', { 'c.roles': '' }) });
    expect(list.map(({ id }) => id)).toEqual(['b', 'a', 'c']);
    expect(list.map(({ roles }) => roles)).toEqual([['user', 'guest'], null, []]);
    expect(list.map(({ roles }) => audienceOf(roles))).toEqual(['roles', 'everyone', 'editors']);
    expect(toRoles('roles', ['user'])).toEqual(['user']);
    expect([toRoles('everyone', ['user']), toRoles('editors', ['user'])]).toEqual([null, []]);
  });
});

describe('with the server', () => {
  beforeEach(installFakes);
  afterEach(removeFakes);

  const patch = (changes: TopicState, removed: string[] = []) =>
    FakeSocket.last.receive({ type: 'patch', topic: 'dashboards', changes, removed });

  function start(state: TopicState = { opens: 'home', ...row('home', 0), ...row('night', 1) }) {
    const session = signIn('devices.view', 'dashboards.edit');
    const read = vi.spyOn(session.api.dashboards, 'read').mockImplementation((id) => Promise.resolve(layout(id)));
    const store = useDashboardsStore();
    FakeSocket.last.open();
    FakeSocket.last.receive({ type: 'snapshot', topic: 'dashboards', state });
    return { session, store, read };
  }

  describe('the topic', () => {
    it('is followed: renamed, reordered, added', () => {
      const { store } = start();
      expect(FakeSocket.last.sent).toContainEqual(expect.objectContaining({ type: 'subscribe', topic: 'dashboards' }));
      expect(store.shown).toBe('home');
      patch({ 'home.order': 1, 'night.order': 0, 'night.name': 'Late', ...row('new', 2) });
      expect(store.list?.map(({ id, name }) => `${id} ${name}`)).toEqual(['night Late', 'home HOME', 'new NEW']);
      expect(store.shown).toBe('home');
    });

    it('takes the reader back to the one the account opens on when theirs is hidden or deleted', () => {
      const { store } = start();
      store.show('night');
      expect(store.shown).toBe('night');
      patch({}, Object.keys(row('night', 1)));
      expect(store.shown).toBe('home');
      expect(store.isGone).toBe(true);
      store.show(undefined);
      expect(store.isGone).toBe(false);
      expect(needsSelector(store.list!)).toBe(false);
    });

    it('is not asked for without the right to see devices', () => {
      signIn('system.view');
      useDashboardsStore();
      FakeSocket.last.open();
      expect(FakeSocket.last.sent).toEqual([]);
    });

    it('has the layout read again when its revision changes, and only then', async () => {
      const { store, read } = start();
      const scope = effectScope();
      const { dashboard } = scope.run(() => useLayout(() => store.shown))!;
      await flushPromises();
      expect(read).toHaveBeenCalledOnce();
      patch({ 'home.name': 'Other', 'night.revision': 'r2' });
      await flushPromises();
      expect(read).toHaveBeenCalledOnce();
      read.mockResolvedValue(layout('home', 'r2', { sections: [] }));
      patch({ 'home.revision': 'r2' });
      await flushPromises();
      expect(read).toHaveBeenCalledTimes(2);
      expect(dashboard.value?.sections).toEqual([]);
      scope.stop();
    });
  });

  describe('editing', () => {
    function edit(dashboard = layout('home')) {
      const started = start();
      const setLayout = vi
        .spyOn(started.session.api.dashboards, 'setLayout')
        .mockImplementation((id, { sections }) => Promise.resolve(layout(id, 'r2', { sections: (sections ?? []) as Dashboard['sections'] })));
      const scope = effectScope();
      const editor = scope.run(useLayoutEditor)!;
      editor.start(dashboard);
      const rename = (title: string) => editor.change(setSectionTitle(editor.draft, editor.draft[0]!.key, title));
      return { ...started, setLayout, editor, rename, scope };
    }

    it('sends the whole layout with the revision it began from, then ends', async () => {
      const { editor, rename, setLayout, store } = edit();
      rename('Two');
      expect(editor.isChanged).toBe(true);
      await editor.save();
      expect(setLayout).toHaveBeenCalledExactlyOnceWith('home', {
        revision: 'r1',
        sections: [{ title: 'Two', cards: [{ type: 'device', size: 'normal', device: 'box' }] }],
      });
      expect(editor.isActive).toBe(false);
      expect(store.read.get('home')?.revision).toBe('r2');
    });

    it('sends nothing without a change, so that an automatic dashboard stays automatic', async () => {
      const { editor, setLayout } = edit(layout('home', 'r1', { automatic: true }));
      await editor.save();
      expect(setLayout).not.toHaveBeenCalled();
      expect(editor.isActive).toBe(false);
    });

    it('goes on when only what is missing changed', async () => {
      const { editor, rename, read, setLayout } = edit();
      rename('Two');
      const gone = [{ title: 'One', cards: [{ type: 'device' as const, size: 'normal' as const, device: 'box', missing: 'integration' as const }] }];
      read.mockResolvedValue(layout('home', 'r2', { sections: gone }));
      patch({ 'home.revision': 'r2' });
      await flushPromises();
      expect(editor.theirs).toBeUndefined();
      expect(editor.draft[0]).toMatchObject({ title: 'Two', cards: [{ card: { missing: 'integration' } }] });
      await editor.save();
      expect(setLayout.mock.calls[0]?.[1].revision).toBe('r2');
    });

    it('follows the other version while nothing was changed here', async () => {
      const { editor, read } = edit();
      read.mockResolvedValue(layout('home', 'r2', { sections: [{ title: 'Theirs', cards: [] }] }));
      patch({ 'home.revision': 'r2' });
      await flushPromises();
      expect(editor.draft[0]?.title).toBe('Theirs');
      expect(editor.isChanged).toBe(false);
    });

    it('keeps the work when someone else changed the layout, and waits for a choice', async () => {
      const { editor, rename, read, setLayout } = edit();
      rename('Mine');
      const theirs = layout('home', 'r2', { sections: [{ title: 'Theirs', cards: [] }] });
      read.mockResolvedValue(theirs);
      patch({ 'home.revision': 'r2' });
      await flushPromises();
      expect(editor.theirs).toEqual(theirs);
      expect(editor.draft[0]?.title).toBe('Mine');
      await editor.save();
      expect(setLayout).not.toHaveBeenCalled();
      editor.keepMine();
      await editor.save();
      expect(setLayout).toHaveBeenCalledExactlyOnceWith('home', expect.objectContaining({ revision: 'r2' }));
    });

    it('finds out from a refused saving too, and can take the other version', async () => {
      const { editor, rename, read, setLayout } = edit();
      rename('Mine');
      setLayout.mockRejectedValueOnce(new ApiError(409, 'layout_changed', 'Changed'));
      read.mockResolvedValue(layout('home', 'r2', { sections: [{ title: 'Theirs', cards: [] }] }));
      await editor.save();
      expect(editor.error).toBeUndefined();
      expect(editor.isActive).toBe(true);
      editor.takeTheirs();
      expect(editor.draft[0]?.title).toBe('Theirs');
      expect(editor.isChanged).toBe(false);
    });

    it('shows an error where it belongs, until the next change', async () => {
      const { editor, rename, setLayout } = edit();
      rename('Two');
      setLayout.mockRejectedValueOnce(new ApiError(400, 'unknown_device', 'No', { path: '/sections/0/cards/0/device' }));
      await editor.save();
      expect(editor.error?.code).toBe('unknown_device');
      expect(editor.place).toEqual({ section: editor.draft[0]!.key, card: editor.draft[0]!.cards[0]!.key });
      rename('Three');
      expect(editor.error).toBeUndefined();
      expect(editor.place).toBeUndefined();
    });

    it('keeps the draft on screen when the dashboard is deleted', async () => {
      const { editor, rename, store } = edit();
      rename('Mine');
      patch({ opens: 'night' }, Object.keys(row('home', 0)));
      await flushPromises();
      expect(editor.isGone).toBe(true);
      expect(store.shown).toBe('home');
      expect(editor.draft[0]?.title).toBe('Mine');
      editor.end();
      expect(store.shown).toBe('night');
    });

    it('ends with the right to edit', async () => {
      const { editor, session } = edit();
      session.permissions = new Set(['devices.view']);
      await flushPromises();
      expect(editor.isActive).toBe(false);
    });
  });
});
